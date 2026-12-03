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
import { get } from "svelte/store";
import { evalTS } from "../../../__mocks__/bolt";
import { confirmAction } from "../../utils/confirmAction";
import { reconcileWrite } from "../../utils/documentSettings";

vi.mock("../../utils/confirmAction", () => ({ confirmAction: vi.fn() }));
vi.mock("../../utils/documentSettings", () => ({ reconcileWrite: vi.fn() }));
vi.mock("../../utils/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/utils")>()),
  fetchSettings: vi.fn(async () => ({ settings: {}, savedSettings: {} })),
}));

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

  describe("reset file metadata", () => {
    const click = () =>
      userEvent.click(
        screen.getByRole("button", { name: "Reset file metadata" }),
      );
    const written = () =>
      vi
        .mocked(evalTS)
        .mock.calls.filter(([name]) => name === "setSettingsTransaction");
    let hostState: { name: string; fullPath: string };

    beforeEach(() => {
      document.body.innerHTML = "";
      hostState = { name: "map.ai", fullPath: "/work/map.ai" };
      vi.mocked(confirmAction).mockReset().mockResolvedValue(true);
      vi.mocked(reconcileWrite).mockReset().mockResolvedValue(true);
      vi.mocked(evalTS).mockImplementation((async (name: string) => {
        if (name === "getDocumentSaveState") return hostState;
        if (name === "setSettingsTransaction")
          return { state: "committed", revision: "revision-b" };
        return true;
      }) as never);
    });

    it("names the file and writes nothing when the user cancels", async () => {
      vi.mocked(confirmAction).mockResolvedValue(false);
      render(Changes);
      await click();
      await vi.waitFor(() => expect(confirmAction).toHaveBeenCalled());
      const options = vi.mocked(confirmAction).mock.calls[0][0];
      expect(options.message).toContain("map.ai");
      expect(options.message).not.toContain("session-a");
      expect(options.confirmLabel).toBe("Reset settings");
      expect(written()).toEqual([]);
    });

    it("resets only ai-settings and version, bound to the confirmed file, and keeps CSS and drafts", async () => {
      const css = await postcss().process(".draft { color: red; }", {
        from: undefined,
      });
      styles.set(css);
      render(Changes);
      await click();
      await vi.waitFor(() => expect(reconcileWrite).toHaveBeenCalled());
      expect(written()).toHaveLength(1);
      const [, values, identity, revision, path] = written()[0] as unknown[];
      expect(Object.keys(values as object).sort()).toEqual([
        "ai-settings",
        "version",
      ]);
      expect([identity, revision, path]).toEqual([
        "session-a",
        "revision-a",
        "/work/map.ai",
      ]);
      expect(get(styles)).toBe(css);
      expect(reconcileWrite).toHaveBeenCalledWith(
        expect.objectContaining({
          identity: "session-a",
          revision: "revision-b",
          replaceCurrent: true,
        }),
      );
      expect(await screen.findByText(/were reset/)).toBeInTheDocument();
    });

    it("ignores a second click while one reset is still reading", async () => {
      let release: (value: unknown) => void = () => undefined;
      vi.mocked(evalTS).mockImplementation((async (name: string) => {
        if (name === "getDocumentSaveState")
          return new Promise((resolve) => (release = resolve));
        return { state: "committed" };
      }) as never);
      render(Changes);
      await click();
      await click();
      expect(
        vi
          .mocked(evalTS)
          .mock.calls.filter(([n]) => n === "getDocumentSaveState"),
      ).toHaveLength(1);
      release(hostState);
      await vi.waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    });

    it("stops before the dialog when the document changed during the host read", async () => {
      vi.mocked(evalTS).mockImplementation((async (name: string) => {
        if (name === "getDocumentSaveState") {
          settingsDocumentIdentity.set("session-b");
          return hostState;
        }
        return { state: "committed" };
      }) as never);
      render(Changes);
      await click();
      await vi.waitFor(() => expect(evalTS).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 20));
      expect(confirmAction).not.toHaveBeenCalled();
      expect(written()).toEqual([]);
    });

    it.each([
      ["document switch", () => settingsDocumentIdentity.set("session-b")],
      ["a new load starting", () => updateInProgress.set(true)],
    ])("writes nothing when %s while the dialog is open", async (_n, act) => {
      vi.mocked(confirmAction).mockImplementation(async () => {
        act();
        return true;
      });
      render(Changes);
      await click();
      await vi.waitFor(() => expect(confirmAction).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 20));
      expect(written()).toEqual([]);
      expect(reconcileWrite).not.toHaveBeenCalled();
    });

    it("reports a failed read, writes nothing, and can be retried", async () => {
      vi.mocked(evalTS).mockRejectedValueOnce(new Error("host unavailable"));
      render(Changes);
      await click();
      expect(await screen.findByText(/host unavailable/)).toBeInTheDocument();
      expect(written()).toEqual([]);
      await click();
      await vi.waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
    });

    it.each([
      [
        "unchanged",
        { state: "unchanged", reason: "external revision changed" },
        true,
      ],
      ["unknown", { state: "unknown", reason: "could not verify" }, false],
    ])(
      "does not announce success for a %s write",
      async (_n, result, refreshes) => {
        vi.mocked(evalTS).mockImplementation((async (name: string) =>
          name === "getDocumentSaveState" ? hostState : result) as never);
        const refreshSettings = vi.fn();
        render(Changes, { refreshSettings });
        await click();
        expect(
          await screen.findByText(new RegExp(result.reason)),
        ).toBeInTheDocument();
        expect(screen.queryByText(/were reset/)).not.toBeInTheDocument();
        expect(reconcileWrite).not.toHaveBeenCalled();
        expect(refreshSettings).toHaveBeenCalledTimes(refreshes ? 1 : 0);
      },
    );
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
