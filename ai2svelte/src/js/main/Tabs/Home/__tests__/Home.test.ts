import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import postcss from "postcss";
import * as Svelte from "svelte";
import Home from "../Home.svelte";
import { evalTS } from "../../../../__mocks__/bolt";
import {
  ai2svelteInProgress,
  settingsDocumentIdentity,
  settingsObject,
  documentSettingsRevision,
  documentLoadEpoch,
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
  settingsObject.set({ output: "one-file" });
  documentSettingsRevision.set("");
  evalTS.mockImplementation(hostAnswers());
});

const hostAnswers =
  () =>
  async (fn: string, ..._rest: unknown[]) => {
    if (fn === "setSettingsTransaction")
      return { state: "committed", revision: "revision-2" };
    if (fn === "getSettingsDocumentIdentity") return "session-1";
    if (fn === "fetchTextTranslationDocument") return { path: "/work/map.ai" };
    return true;
  };

afterEach(() => vi.unstubAllGlobals());

describe("Home template export document protection", () => {
  it.each(["fetchTextTranslationDocument", "getSettingsDocumentIdentity"])(
    "notifies a rejected %s read and writes or exports nothing",
    async (failedRead) => {
      const mount = vi.spyOn(Svelte, "mount");
      evalTS.mockImplementation(async (name: string) => {
        if (name === failedRead) throw new Error("context read failed");
        return hostAnswers()(name);
      });
      render(Home);
      await userEvent.click(
        screen.getByRole("button", { name: "Export as template" }),
      );
      await vi.waitFor(() =>
        expect(mount).toHaveBeenCalledWith(
          expect.any(Function),
          expect.objectContaining({
            props: expect.objectContaining({
              message: expect.stringMatching(
                /Error preparing template.*context read failed/,
              ),
            }),
          }),
        ),
      );
      expect(
        evalTS.mock.calls.some(
          ([name]) =>
            name === "setSettingsTransaction" || name === "exportAsTemplate",
        ),
      ).toBe(false);
    },
  );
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
      "/work/map.ai",
    );
    expect(evalTS).toHaveBeenCalledWith("exportAsTemplate", "session-1");
  });

  it("writes the settings frozen at click time, not whatever is global after the host awaits", async () => {
    let release: (id: string) => void = () => undefined;
    evalTS.mockImplementation(async (fn: string, ...rest: unknown[]) =>
      fn === "getSettingsDocumentIdentity"
        ? new Promise((resolve) => (release = resolve))
        : hostAnswers()(fn, ...rest),
    );
    render(Home);
    await userEvent.click(
      screen.getByRole("button", { name: "Export as template" }),
    );
    await vi.waitFor(() =>
      expect(evalTS).toHaveBeenCalledWith("getSettingsDocumentIdentity"),
    );
    settingsObject.set({ output: "edited-after-click" });
    release("session-1");
    await vi.waitFor(() =>
      expect(evalTS).toHaveBeenCalledWith("exportAsTemplate", "session-1"),
    );
    const write = evalTS.mock.calls.find(
      ([fn]) => fn === "setSettingsTransaction",
    )!;
    expect(write[1]["ai-settings"]).toEqual({ output: "one-file" });
  });

  it("persists nothing when the UI switched to B and native switched back to A before the host answered", async () => {
    let release: (id: string) => void = () => undefined;
    evalTS.mockImplementation(async (fn: string, ...rest: unknown[]) =>
      fn === "getSettingsDocumentIdentity"
        ? new Promise((resolve) => (release = resolve))
        : hostAnswers()(fn, ...rest),
    );
    const refreshSettings = vi.fn();
    render(Home, { refreshSettings });
    await userEvent.click(
      screen.getByRole("button", { name: "Export as template" }),
    );
    await vi.waitFor(() =>
      expect(evalTS).toHaveBeenCalledWith("getSettingsDocumentIdentity"),
    );
    // UI loads B (its draft is now global) and then A again
    settingsDocumentIdentity.set("session-2");
    settingsObject.set({ output: "document-b-draft" });
    documentLoadEpoch.update((n) => n + 1);
    settingsDocumentIdentity.set("session-1");
    documentLoadEpoch.update((n) => n + 1);
    release("session-1");
    await vi.waitFor(() => expect(refreshSettings).toHaveBeenCalledWith(true));
    expect(
      evalTS.mock.calls.some(([fn]) => fn === "setSettingsTransaction"),
    ).toBe(false);
    expect(evalTS.mock.calls.some(([fn]) => fn === "exportAsTemplate")).toBe(
      false,
    );
  });

  it("preserves drafts when the document changes before the template command", async () => {
    evalTS.mockImplementation(async (fn: string, ...rest: unknown[]) => {
      if (fn !== "exportAsTemplate") return hostAnswers()(fn, ...rest);
      throw { name: "DocumentChangedError", message: "Document changed" };
    });
    const refreshSettings = vi.fn();
    render(Home, { refreshSettings });
    await userEvent.click(
      screen.getByRole("button", { name: "Export as template" }),
    );

    expect(refreshSettings).toHaveBeenCalledWith(true);
  });
});
