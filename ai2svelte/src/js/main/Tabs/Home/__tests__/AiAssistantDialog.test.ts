import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { csi } from "../../../../lib/utils/bolt";
import AiAssistantDialog from "../AiAssistantDialog.svelte";

const exists = vi.fn(() => true);
vi.mock("../../../../lib/cep/node", () => ({
  fs: { existsSync: () => exists() },
}));

const EXT = "/Users/me/Library/Application Support/Adobe/CEP/extensions/x";
const SERVER = `${EXT}/mcp/server.mjs`;

function renderInCep() {
  // the dialog reads the extension folder when it's created, as in CEP
  window.cep = {} as typeof window.cep;
  vi.mocked(csi.getSystemPath).mockReturnValue(EXT);
  // jsdom has no showModal
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  const result = render(AiAssistantDialog);
  flushSync(() => result.component.open());
  return result;
}

afterEach(() => {
  cleanup();
  delete (window as { cep?: unknown }).cep;
  exists.mockReturnValue(true);
});

describe("AiAssistantDialog", () => {
  it("shows a config and command with this install's server path", async () => {
    const { container } = await renderInCep();
    const [config, command] = [...container.querySelectorAll("pre")].map(
      (p) => p.textContent ?? "",
    );
    expect(JSON.parse(config)).toEqual({
      mcpServers: { ai2svelte: { command: "node", args: [SERVER] } },
    });
    expect(command).toBe(`claude mcp add ai2svelte -- node "${SERVER}"`);
  });

  it("copies the config to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    await renderInCep();
    await userEvent.click(
      screen.getByRole("button", { name: "Copy MCP config" }),
    );
    expect(
      JSON.parse(writeText.mock.calls[0][0]).mcpServers.ai2svelte.args,
    ).toEqual([SERVER]);
  });

  it("falls back to execCommand when the async clipboard is refused", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });
    const execCommand = vi.fn(() => true);
    document.execCommand = execCommand;
    await renderInCep();
    await userEvent.click(
      screen.getByRole("button", { name: "Copy Claude Code command" }),
    );
    expect(execCommand).toHaveBeenCalledWith("copy");
  });

  it("does nothing on disk until it's opened", () => {
    window.cep = {} as typeof window.cep;
    vi.mocked(csi.getSystemPath).mockClear();
    exists.mockClear();
    render(AiAssistantDialog);
    expect(csi.getSystemPath).not.toHaveBeenCalled();
    expect(exists).not.toHaveBeenCalled();
  });

  it("says so when this install has no MCP server", async () => {
    exists.mockReturnValue(false);
    const { container } = await renderInCep();
    expect(container.querySelector("pre")).toBeNull();
    expect(container.textContent).toMatch(/doesn't include the MCP server/);
  });
});
