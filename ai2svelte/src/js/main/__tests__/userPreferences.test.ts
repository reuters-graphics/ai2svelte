import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/svelte";
import { tick } from "svelte";
import Main from "../main.svelte";
import TabBar from "../Components/TabBar.svelte";
import { userData, userPreferences } from "../state.svelte";
import { loadUserPreferences } from "../utils/utils";
import { fs } from "../../lib/cep/node";
import { evalTS } from "../../__mocks__/bolt";
import { cacheObj, docName, settingsObject, updateInProgress } from "../stores";
import { get } from "svelte/store";

const disk = vi.hoisted(() => ({
  settings: null as string | null,
  precheck: Promise.resolve(),
}));

vi.mock("../precheck/precheck.js", () => ({
  precheck: vi.fn(() => disk.precheck),
}));
vi.mock("../../lib/cep/node", async () => ({
  path: await import("node:path"),
  fs: {
    existsSync: vi.fn(
      (file: unknown) =>
        String(file).endsWith("/user-settings.json") && disk.settings !== null,
    ),
    readFileSync: vi.fn(() => disk.settings),
    mkdirSync: vi.fn(),
    writeFileSync: vi.fn((file: unknown, data: string) => {
      if (String(file).endsWith("/user-settings.json")) disk.settings = data;
    }),
  },
}));

const defaults = JSON.parse(JSON.stringify(userData)) as typeof userData;
const saved = {
  accentColor: "#22c55e",
  theme: "light",
  fontsConfig: { CustomFont: "Custom Font, sans-serif" },
};

describe("saved user preferences on reload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("cep", { fs: {} });
    Object.assign(userData, defaults);
    userPreferences.loaded = false;
    disk.settings = JSON.stringify(saved);
    disk.precheck = Promise.resolve();
    docName.set("");
    settingsObject.set({});
    for (const key of Object.keys(cacheObj)) delete cacheObj[key];
    evalTS.mockImplementation(async (name: string) => {
      if (name === "getTextPreviewStatus") return { active: false };
      if (name === "getDocumentName") return "map.ai";
      if (name === "fetchDocumentSettings")
        return {
          identity: "map",
          name: "map.ai",
          openIdentities: ["map"],
          settings: {},
          css: {},
          version: {},
          lastSaved: {},
        };
      if (name === "getSettingsDocumentIdentity") return "map";
      if (name === "getActiveDocumentsNames") return ["map.ai"];
      if (name === "getVariable") return {};
      if (name === "fetchExportManifestDocument") return undefined;
      return true;
    });
  });
  afterEach(() => {
    cleanup();
    Object.assign(userData, defaults);
    userPreferences.loaded = false;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("restores accent, theme and fonts before mount effects can overwrite them on either reload", async () => {
    for (let reload = 0; reload < 2; reload++) {
      Object.assign(userData, defaults);
      userPreferences.loaded = false;
      let finish!: () => void;
      disk.precheck = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const panel = render(Main);
      expect(userData).toEqual(saved);
      expect(JSON.parse(disk.settings!)).toEqual(saved);
      expect(
        document.documentElement.style.getPropertyValue(
          "--color-accent-primary",
        ),
      ).toBe(saved.accentColor);
      expect(document.documentElement.getAttribute("data-theme")).toBe(
        saved.theme,
      );
      for (const [file, data] of vi.mocked(fs.writeFileSync).mock.calls) {
        if (String(file).endsWith("/user-settings.json")) {
          expect(JSON.parse(String(data))).toEqual(saved);
        }
      }
      finish();
      await waitFor(() => expect(get(updateInProgress)).toBe(false));
      panel.unmount();
    }
  });

  it("continues saving user changes after preferences have loaded", async () => {
    expect(loadUserPreferences()).toBe(true);
    render(TabBar, { activeLabel: "HOME" });
    userData.accentColor = "#663399";
    userData.theme = "dark";
    await tick();
    expect(JSON.parse(disk.settings!)).toEqual({
      ...saved,
      accentColor: "#663399",
      theme: "dark",
    });
  });

  it("does not reload preferences from disk on document changes", () => {
    loadUserPreferences();
    userData.accentColor = "#663399";
    expect(loadUserPreferences()).toBe(true);
    expect(userData.accentColor).toBe("#663399");
    expect(fs.readFileSync).toHaveBeenCalledTimes(1);
  });

  it("initializes defaults once when no preferences file exists", () => {
    disk.settings = null;
    expect(loadUserPreferences()).toBe(true);
    expect(JSON.parse(disk.settings!)).toEqual(defaults);
    expect(loadUserPreferences()).toBe(true);
    expect(fs.writeFileSync).toHaveBeenCalledTimes(1);
  });

  it("does not overwrite unreadable saved preferences with startup defaults", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fs.readFileSync).mockImplementationOnce(() => {
      throw new Error("Cannot read saved preferences");
    });
    expect(loadUserPreferences()).toBe(false);
    render(TabBar, { activeLabel: "HOME" });
    expect(fs.writeFileSync).not.toHaveBeenCalled();
    expect(JSON.parse(disk.settings!)).toEqual(saved);
    expect(userPreferences.loaded).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
  });
});
