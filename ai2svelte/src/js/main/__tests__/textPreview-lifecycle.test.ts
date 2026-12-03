import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import Main from "../main.svelte";
import { csi, evalTS } from "../../__mocks__/bolt";
import { textPreview } from "../utils/textPreview.svelte";
import { fetchSettings, saveSettings, writeFile } from "../utils/utils";
import { get } from "svelte/store";
import {
  cacheObj,
  docName,
  recordStyleDraft,
  settingsDocumentIdentity,
  settingsObject,
  styleDrafts,
  ai2svelteInProgress,
  updateInProgress,
} from "../stores";
import { userPreferences } from "../state.svelte";

vi.mock("../../../public/BoltHostAdapter.js", () => ({
  AIEvent: { ART_SELECTION_CHANGED: "artSelectionChanged" },
  AIEventAdapter: { getInstance: () => ({ addEventListener: vi.fn() }) },
}));
vi.mock("../precheck/precheck.js", () => ({
  precheck: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../utils/utils", async (importOriginal) => {
  const original = await importOriginal<typeof import("../utils/utils")>();
  return {
    ...original,
    fetchSettings: vi.fn(original.fetchSettings),
    saveSettings: vi.fn().mockResolvedValue(true),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    loadUserPreferences: vi.fn(() => {
      userPreferences.loaded = true;
      return true;
    }),
  };
});

const inactive = {
  active: false,
  sourceIdentity: "",
  language: "",
  translated: 0,
  untranslated: 0,
  overflowed: 0,
};
const active = {
  ...inactive,
  active: true,
  sourceIdentity: "/source.ai#session-1",
  language: "fr",
  translated: 1,
};

describe("root preview lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("cep", { fs: {} });
    Object.assign(textPreview, inactive, {
      busy: false,
      blocked: false,
      error: "",
    });
    for (const key of Object.keys(cacheObj)) delete cacheObj[key];
    docName.set("");
    ai2svelteInProgress.set(false);
    settingsObject.set({});
    evalTS.mockImplementation(async (name: string) => {
      if (name === "getTextPreviewStatus")
        return textPreview.active ? active : inactive;
      if (name === "beginTextPreview") return active;
      if (name === "endTextPreview") return inactive;
      if (name === "getDocumentName") return "source.ai";
      if (name === "fetchDocumentSettings")
        return {
          identity: "source",
          name: "source.ai",
          openIdentities: ["source"],
          settings: { image_format: "png" },
          css: {},
          version: {},
          lastSaved: {},
          revision: "revision-source",
        };
      if (name === "getSettingsDocumentIdentity") return "source";
      if (name === "getActiveDocumentsNames") return ["source.ai"];
      if (name === "getActiveDocumentIdentity") return active.sourceIdentity;
      if (name === "getDocumentSaveState")
        return {
          identity: active.sourceIdentity,
          name: "source.ai",
          saved: true,
          fullPath: "/source.ai",
        };
      if (name === "fetchDocSelectors")
        return {
          groups: [
            {
              text: "Source label",
              count: 2,
              signature: "source",
              styleKeys: [],
            },
          ],
          styles: [],
          identity: active.sourceIdentity,
        };
      if (name === "fetchTextTranslationDocument")
        return {
          identity: active.sourceIdentity,
          saved: true,
          data: {
            schemaVersion: 1,
            sourceLanguage: "en",
            languages: ["en", "fr"],
            nextMessageId: 1,
            messages: [],
          },
        };
    });
  });
  afterEach(() => {
    Object.assign(textPreview, inactive, {
      busy: false,
      blocked: false,
      error: "",
    });
    vi.unstubAllGlobals();
  });

  async function enterPreview() {
    const result = render(Main);
    await waitFor(() => expect(fetchSettings).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("tab", { name: "Text" }));
    await userEvent.click(
      await screen.findByRole("combobox", { name: "Preview language" }),
    );
    await userEvent.click(
      document.querySelector<HTMLElement>('[data-value="fr"]')!,
    );
    await screen.findByText(/Temporary preview/);
    return result;
  }

  async function deferredActivation() {
    render(Main);
    await waitFor(() => expect(get(settingsDocumentIdentity)).toBe("source"));
    let native = "source";
    const original = evalTS.getMockImplementation()!;
    evalTS.mockImplementation(async (name: string, ...args: unknown[]) => {
      if (name === "getSettingsDocumentIdentity") return native;
      if (name === "fetchDocumentSettings")
        return {
          identity: native,
          name: `${native}.ai`,
          openIdentities: ["source", "b"],
          settings: { image_format: "png" },
          css: {},
          version: {},
          lastSaved: {},
          revision: `revision-${native}`,
        };
      return original(name, ...args);
    });
    const activate = () => {
      for (const [name, callback] of csi.addEventListener.mock.calls) {
        if (name === "documentAfterActivate") callback();
      }
    };
    return {
      activate,
      setNative: (owner: string) => {
        native = owner;
      },
    };
  }

  it("restores B's dirty draft after an activation deferred during Run busy", async () => {
    const { activate, setNative } = await deferredActivation();
    settingsObject.set({ project_name: "a-draft" });
    cacheObj.b = {
      settingsObject: { project_name: "b-draft" },
      styles: undefined,
      dirty: true,
      baselineRevision: "revision-b",
      baselineSettings: { image_format: "png" },
      baselineStyleText: "",
    };
    ai2svelteInProgress.set(true);
    setNative("b");
    activate();
    expect(get(updateInProgress)).toBe(true);
    expect(get(settingsDocumentIdentity)).toBe("source");
    ai2svelteInProgress.set(false);
    await waitFor(() => expect(get(settingsDocumentIdentity)).toBe("b"));
    expect(get(settingsObject)).toEqual({ project_name: "b-draft" });
    expect(cacheObj.source.settingsObject).toEqual({ project_name: "a-draft" });
    expect(get(updateInProgress)).toBe(false);
  });

  it.each(["cancel", "failure"])(
    "loads B after preview confirmation %s even when preview never became active",
    async (outcome) => {
      const { activate, setNative } = await deferredActivation();
      textPreview.busy = true;
      setNative("b");
      activate();
      expect(get(updateInProgress)).toBe(true);
      textPreview.error = outcome;
      textPreview.busy = false;
      await waitFor(() => expect(get(settingsDocumentIdentity)).toBe("b"));
      expect(get(updateInProgress)).toBe(false);
    },
  );

  it("coalesces internal temporary activations and keeps A's draft when native work ends back at A", async () => {
    const { activate, setNative } = await deferredActivation();
    settingsObject.set({ project_name: "a-draft" });
    ai2svelteInProgress.set(true);
    setNative("internal-temp");
    activate();
    setNative("source");
    activate();
    ai2svelteInProgress.set(false);
    await waitFor(() => expect(get(updateInProgress)).toBe(false));
    expect(get(settingsDocumentIdentity)).toBe("source");
    expect(get(settingsObject)).toEqual({ project_name: "a-draft" });
    expect(cacheObj["internal-temp"]).toBeUndefined();
  });

  it("opens Changes from normal navigation and leaves it available without the old shortcut", async () => {
    render(Main);
    await waitFor(() => expect(fetchSettings).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    expect(
      screen.getByRole("button", { name: "Reset file metadata" }),
    ).toBeInTheDocument();
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "i",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(screen.getByRole("tab", { name: "Changes" })).toHaveAttribute(
      "data-state",
      "active",
    );
  });

  it("does not reload source settings or rows on a preview activation or save on unload", async () => {
    const result = await enterPreview();
    const settingLoads = vi.mocked(fetchSettings).mock.calls.length;
    const scans = evalTS.mock.calls.filter(
      ([name]) => name === "fetchDocSelectors",
    ).length;
    const handlers = csi.addEventListener.mock.calls.filter(
      ([name]) => name === "documentAfterActivate",
    );
    for (const [, handler] of handlers) await handler();
    expect(vi.mocked(fetchSettings).mock.calls).toHaveLength(settingLoads);
    expect(
      evalTS.mock.calls.filter(([name]) => name === "fetchDocSelectors"),
    ).toHaveLength(scans);
    expect(
      screen.getByRole("button", { name: "Edit text: Source label" }),
    ).toBeInTheDocument();
    result.unmount();
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("unmounting the root with unsaved settings and CSS writes no metadata", async () => {
    const result = render(Main);
    await waitFor(() => expect(fetchSettings).toHaveBeenCalled());
    await waitFor(() => expect(get(settingsDocumentIdentity)).toBe("source"));
    settingsObject.set({ image_format: "unsaved-draft" });
    recordStyleDraft("source", ".draft { color: red; }");
    const writesBefore = vi.mocked(writeFile).mock.calls.length;
    result.unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(saveSettings).not.toHaveBeenCalled();
    expect(
      evalTS.mock.calls.filter(([name]) =>
        ["setSettingsTransaction", "setVariable", "resetSettings"].includes(
          String(name),
        ),
      ),
    ).toEqual([]);
    expect(vi.mocked(writeFile)).toHaveBeenCalledTimes(writesBefore);
    expect(styleDrafts.source?.text ?? "").toContain(".draft");
  });

  it("waits for preview cleanup before committing a tab change", async () => {
    await enterPreview();
    const implementation = evalTS.getMockImplementation()!;
    let finish!: (value: typeof inactive) => void;
    evalTS.mockImplementation((name: string, ...args: unknown[]) =>
      name === "endTextPreview"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : implementation(name, ...args),
    );
    await userEvent.click(screen.getByRole("tab", { name: "Home" }));
    expect(screen.getByRole("tab", { name: "Text" })).toHaveAttribute(
      "data-state",
      "active",
    );
    finish(inactive);
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Home" })).toHaveAttribute(
        "data-state",
        "active",
      ),
    );
    expect(textPreview.active).toBe(false);
  });

  it("keeps Text mounted and export blocked if tab-exit cleanup fails", async () => {
    await enterPreview();
    const implementation = evalTS.getMockImplementation()!;
    evalTS.mockImplementation((name: string, ...args: unknown[]) =>
      name === "endTextPreview"
        ? Promise.reject(new Error("Cannot close temporary document"))
        : implementation(name, ...args),
    );
    await userEvent.click(screen.getByRole("tab", { name: "Home" }));
    await screen.findAllByText("Cannot close temporary document");
    expect(screen.getByRole("tab", { name: "Text" })).toHaveAttribute(
      "data-state",
      "active",
    );
    expect(
      screen.getByRole("button", { name: "Run AI2SVELTE" }),
    ).toBeDisabled();
    expect(textPreview.blocked).toBe(true);
  });
});
