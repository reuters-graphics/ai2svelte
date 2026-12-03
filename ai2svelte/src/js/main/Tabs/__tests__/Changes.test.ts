import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import postcss from "postcss";
import Changes from "../Changes.svelte";
import {
  savedSettings,
  settingsObject,
  savedStyles,
  styles,
  updateInProgress,
  settingsDocumentIdentity,
  documentSettingsRevision,
} from "../../stores";
import { evalTS } from "../../../__mocks__/bolt";

describe("Changes summary", () => {
  beforeEach(async () => {
    updateInProgress.set(false);
    settingsDocumentIdentity.set("session-a");
    documentSettingsRevision.set("revision-a");
    vi.clearAllMocks();
    savedSettings.set({});
    settingsObject.set({});
    savedStyles.set(await postcss().process("", { from: undefined }));
    styles.set(await postcss().process("", { from: undefined }));
  });

  it("distinguishes modified settings from added and removed keys", () => {
    savedSettings.set({ changed: 1, removed: true });
    settingsObject.set({ changed: 2, added: true, another: "new" });
    const { container } = render(Changes);
    expect(screen.getByRole("status")).toHaveTextContent(
      "2 additions, 1 modification, 1 deletion",
    );
    expect(
      container.querySelector(".diff-checker .status-modified"),
    ).toHaveTextContent("changed: 1 → 2");
    expect(
      container.querySelector(".diff-checker .status-added"),
    ).toHaveTextContent("added: true");
    expect(
      container.querySelector(".diff-checker .status-removed"),
    ).toHaveTextContent("removed: true");
  });

  it("ignores key order and treats null values as absent", async () => {
    savedSettings.set({ zero: 0, disabled: false, missing: null });
    settingsObject.set({ disabled: false, zero: 0 });
    render(Changes);
    expect(screen.getByRole("status")).toHaveTextContent("No unsaved changes.");
    settingsObject.set({ disabled: true, zero: null, missing: "now present" });
    expect(
      await screen.findByText("disabled: false → true"),
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "1 addition, 1 modification, 1 deletion",
    );
    savedSettings.set({ disabled: true, zero: null, missing: "now present" });
    expect(await screen.findByText("No unsaved changes.")).toBeInTheDocument();
  });

  it("hides empty comparisons and shows content when switching comparisons", async () => {
    savedSettings.set({ output: "one-file" });
    settingsObject.set({ output: "one-file" });
    const { container } = render(Changes);
    expect(container.querySelector(".diff-checker")).toHaveTextContent(
      "output: one-file",
    );
    await userEvent.click(screen.getByRole("radio", { name: "Styles" }));
    expect(container.querySelector(".diff-checker")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("No unsaved changes.");
    styles.set(await postcss().process(" \n ", { from: undefined }));
    await userEvent.click(screen.getByRole("radio", { name: "Settings" }));
    await userEvent.click(screen.getByRole("radio", { name: "Styles" }));
    expect(container.querySelector(".diff-checker")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "Settings" }));
    expect(container.querySelector(".diff-checker")).toBeInTheDocument();
  });

  it("updates the summary for the selected comparison and when changes are saved", async () => {
    savedSettings.set({ output: "one-file" });
    settingsObject.set({ output: "one-file" });
    styles.set(
      await postcss().process(".new {\n  color: red;\n}\n", {
        from: undefined,
      }),
    );
    render(Changes);
    expect(screen.getByRole("status")).toHaveTextContent("No unsaved changes.");
    await userEvent.click(screen.getByRole("radio", { name: "Styles" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "3 additions, 0 deletions",
    );
    savedStyles.set(
      await postcss().process(".new {\n  color: red;\n}\n", {
        from: undefined,
      }),
    );
    expect(await screen.findByText("No unsaved changes.")).toBeInTheDocument();
  });

  it("uses singular labels and distinguishes loading from an unchanged comparison", async () => {
    savedSettings.set({ output: "one-file" });
    settingsObject.set({ output: "files" });
    const { container } = render(Changes);
    expect(screen.getByRole("status")).toHaveTextContent(
      "0 additions, 1 modification, 0 deletions",
    );
    updateInProgress.set(true);
    expect(await screen.findByText("Loading changes...")).toBeInTheDocument();
    expect(container.querySelector(".diff-checker")).not.toBeInTheDocument();
  });

  it("keeps Styles modifications as line-based additions and deletions", async () => {
    savedStyles.set(
      await postcss().process(".example {\n  color: red;\n}\n", {
        from: undefined,
      }),
    );
    styles.set(
      await postcss().process(".example {\n  color: blue;\n}\n", {
        from: undefined,
      }),
    );
    const { container } = render(Changes);
    await userEvent.click(screen.getByRole("radio", { name: "Styles" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "1 addition, 1 deletion",
    );
    expect(container.querySelector(".status-modified")).not.toBeInTheDocument();
  });

  it("does not mutate on reset cancellation and writes only settings/version atomically", async () => {
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(false));
    vi.mocked(evalTS).mockResolvedValue("session-a" as never);
    render(Changes);
    await userEvent.click(
      screen.getByRole("button", { name: "Reset file metadata" }),
    );
    expect(evalTS).toHaveBeenCalledTimes(1);
    expect(evalTS).not.toHaveBeenCalledWith(
      "setSettingsTransaction",
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    vi.unstubAllGlobals();
  });

  it("confirms before a same-document atomic reset and refreshes after commit", async () => {
    const calls: string[] = [];
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
    vi.mocked(evalTS).mockImplementation(
      async (name: string, ...args: unknown[]) => {
        calls.push(name);
        if (name === "getSettingsDocumentIdentity") return "session-a";
        if (name === "setSettingsTransaction") {
          expect(args[0]).toEqual(
            expect.objectContaining({
              "ai-settings": {},
              version: expect.any(Object),
            }),
          );
          expect(args[0]).not.toHaveProperty("css-settings");
          return { state: "committed" };
        }
        return true;
      },
    );
    const refreshSettings = vi.fn();
    render(Changes, { refreshSettings });
    await userEvent.click(
      screen.getByRole("button", { name: "Reset file metadata" }),
    );
    await vi.waitFor(() =>
      expect(calls).toEqual([
        "getSettingsDocumentIdentity",
        "getSettingsDocumentIdentity",
        "setSettingsTransaction",
      ]),
    );
    expect(evalTS).toHaveBeenCalledWith(
      "setSettingsTransaction",
      expect.any(Object),
      "session-a",
      "revision-a",
    );
    expect(refreshSettings).toHaveBeenCalledWith(false);
    vi.unstubAllGlobals();
  });

  it("does not announce success when the guarded reset fails", async () => {
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
    vi.mocked(evalTS).mockImplementation(async (name: string) => {
      if (name === "getSettingsDocumentIdentity") return "session-a";
      if (name === "setSettingsTransaction")
        return { state: "unchanged", reason: "external revision changed" };
      return true;
    });
    const refreshSettings = vi.fn();
    render(Changes, { refreshSettings });
    await userEvent.click(
      screen.getByRole("button", { name: "Reset file metadata" }),
    );
    expect(
      await screen.findByText(/external revision changed/),
    ).toBeInTheDocument();
    expect(refreshSettings).toHaveBeenCalledWith(true);
    vi.unstubAllGlobals();
  });

  it("blocks reset while settings are loading or unowned", async () => {
    updateInProgress.set(true);
    render(Changes);
    expect(
      screen.getByRole("button", { name: "Reset file metadata" }),
    ).toBeDisabled();
    await userEvent.click(
      screen.getByRole("button", { name: "Reset file metadata" }),
    );
    expect(evalTS).not.toHaveBeenCalled();
  });
});
