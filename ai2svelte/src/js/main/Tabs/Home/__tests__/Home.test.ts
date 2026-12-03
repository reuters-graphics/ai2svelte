import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import postcss from "postcss";
import Home from "../Home.svelte";
import { evalTS } from "../../../../__mocks__/bolt";
import {
  ai2svelteInProgress,
  settingsDocumentIdentity,
  styles,
  updateInProgress,
} from "../../../stores";

vi.mock("../../../utils/updateCheck", () => ({
  checkForUpdate: vi.fn().mockResolvedValue(null),
}));

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("cep", {});
  settingsDocumentIdentity.set("session-1");
  ai2svelteInProgress.set(false);
  updateInProgress.set(false);
  styles.set(await postcss().process("", { from: undefined }));
  evalTS.mockImplementation(async (fn: string) =>
    fn === "setSettingsTransaction" ? { state: "committed" } : true,
  );
});

afterEach(() => vi.unstubAllGlobals());

describe("Home template export document protection", () => {
  it("does not export a template when guarded settings persistence fails", async () => {
    evalTS.mockResolvedValue(false);
    const refreshSettings = vi.fn();
    render(Home, { refreshSettings });
    await userEvent.click(
      screen.getByRole("button", { name: "Export as template" }),
    );

    expect(evalTS.mock.calls.some(([fn]) => fn === "exportAsTemplate")).toBe(
      false,
    );
    expect(refreshSettings).toHaveBeenCalledWith(true);
  });

  it("passes the settings owner to persistence and the template command", async () => {
    render(Home);
    await userEvent.click(
      screen.getByRole("button", { name: "Export as template" }),
    );

    expect(evalTS).toHaveBeenCalledWith(
      "setSettingsTransaction",
      expect.objectContaining({
        "ai-settings": expect.any(Object),
        "css-settings": expect.any(Object),
        version: expect.any(Object),
        lastSaved: expect.any(Object),
      }),
      "session-1",
      "",
      undefined,
    );
    expect(evalTS).toHaveBeenCalledWith("exportAsTemplate", "session-1");
  });

  it("preserves drafts when the document changes before the template command", async () => {
    evalTS.mockImplementation(async (fn: string) => {
      if (fn === "exportAsTemplate")
        throw { name: "DocumentChangedError", message: "Document changed" };
      return true;
    });
    const refreshSettings = vi.fn();
    render(Home, { refreshSettings });
    await userEvent.click(
      screen.getByRole("button", { name: "Export as template" }),
    );

    expect(refreshSettings).toHaveBeenCalledWith(true);
  });
});
