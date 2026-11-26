import { EditorView } from "@codemirror/view";
import type { Placement } from "@floating-ui/dom";
import { get } from "svelte/store";
import type { Options } from "svooltip";
import { fs, path } from "../../lib/cep/node";
import { csi, evalTS } from "../../lib/utils/bolt";
import { currentBackdrop } from "../stores";
import config from "../../../../cep.config";
import JSON5 from "json5";
import { userData, userPreferences } from "../state.svelte";
import {
  settingsObject,
  savedSettings,
  styles,
  savedStyles,
  lastSaved,
} from "../stores";
import defaultProfile from "../Tabs/data/default-profile.json";
import postcss from "postcss";
import safeParser from "postcss-safe-parser";
import { parseCSS } from "./cssUtils";
import type { SettingsObject } from "../Tabs/types";

const userDataPath = window.cep ? csi.getSystemPath("userData") : "";

const allowedUserDataFiles = new Set([
  ".flags.json",
  "user-animations.json",
  "user-profiles.json",
  "user-settings.json",
  "user-shadows.json",
  "user-specimens.json",
]);

function resolveUserDataFilePath(fileName: string): string | null {
  if (!allowedUserDataFiles.has(fileName)) {
    console.error(`[ai2svelte] Rejected unexpected file access: ${fileName}`);
    return null;
  }
  return path.join(userDataPath, config.id, fileName);
}

export function constrain(n: number, low: number, high: number) {
  return Math.max(Math.min(n, high), low);
}

// Returns a debounced version of fn that delays execution by `delay` ms.
// Each new call resets the timer, so rapid calls only fire once.
export function debounce<T extends (...args: Parameters<T>) => ReturnType<T>>(
  fn: T,
  delay: number,
): (...args: Parameters<T>) => void {
  let timer: ReturnType<typeof setTimeout>;
  return (...args: Parameters<T>) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

export const tooltipSettings: Options = {
  placement: "top-start" as Placement,
  delay: [300, 0],
  offset: 0,
  target: "#layers",
};

/**
 * Returns the local path to the current backdrop image asset.
 * Falls back to undefined on failure.
 */
export async function fetchNewImageURL(): Promise<string | undefined> {
  const currBackdrop = get(currentBackdrop);
  try {
    if (process.env.NODE_ENV === "production") {
      return `../js/assets/images/backdrops/backdrop_${currBackdrop}.jpg`;
    } else {
      return `../../assets/images/backdrops/backdrop_${currBackdrop}.jpg`;
    }
  } catch (error) {
    console.error("[ai2svelte] fetchNewImageURL error:", error);
    return undefined;
  }
}

export async function saveSettings(
  aiSettings: SettingsObject,
  styleSettings: { styleText?: string },
  version: string,
): Promise<boolean> {
  if (!window.cep) return true;
  const results = await Promise.all(
    [
      evalTS("setVariable", "ai-settings", aiSettings),
      evalTS("setVariable", "css-settings", styleSettings),
      evalTS("setVariable", "version", { version }),
      evalTS("setVariable", "lastSaved", { time: Date.now() }),
    ].map((p) => p.catch(() => false)),
  );
  return results.every((r) => r === true);
}

export const myTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "transparent !important",
      border: "unset !important",
    },
    "&.cm-focused": {
      //   outline: "unset !important",
    },
    ".cm-scroller": {
      fontFamily: "inherit",
      overflow: "auto",
    },
    // "&.cm-focused .cm-cursor": {
    //   borderLeftColor: "var(--color-accent-primary) !important",
    //   borderWidth: "2px !important",
    // },
    ".cm-cursor": {
      display: "block",
      borderLeftColor: "var(--color-accent-primary) !important",
      borderWidth: "2px !important",
    },
    ".cm-cursorLayer": {
      animation: "unset !important",
    },
    ".cm-gutters": {
      backgroundColor: "#ffffff00 !important",
      color: "var(--color-text) !important",
    },
    ".cm-content, .cm-gutter": { minHeight: "200px", height: "100%" },
    ".cm-line": {
      fontSize: "clamp(0.89rem, -0.08vw + 0.91rem, 0.84rem) !important",
      lineHeight: "150% !important",
    },
    ".cm-gutterElement": {
      fontSize: "clamp(0.89rem, -0.08vw + 0.91rem, 0.84rem) !important",
      lineHeight: "150% !important",
      opacity: "0.25 !important",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "transparent !important",
      color: "var(--color-text) !important",
      opacity: "1 !important",
    },
    ".cm-activeLine": {
      backgroundColor: "transparent !important",
      boxShadow: "0 -0.5px 0 0 #80808055, 0 0.5px 0 0 #80808055",
    },
    ".cm-tooltip": {
      color: "var(--color-text) !important",
    },
  },
  { dark: true },
);

export function readFile(fileName: string): unknown {
  const filePath = resolveUserDataFilePath(fileName);
  if (!filePath) {
    return null;
  }
  if (fs.existsSync(filePath)) {
    try {
      return JSON5.parse(fs.readFileSync(filePath, "utf8"));
    } catch (error) {
      console.error("[ai2svelte] Error reading file:", error);
      return null;
    }
  }
  return null;
}

export function writeFile(fileName: string, data: unknown): boolean {
  try {
    const filePath = resolveUserDataFilePath(fileName);
    if (!filePath) {
      return false;
    }
    if (!fs.existsSync(filePath)) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }
    fs.writeFileSync(filePath, JSON.stringify(data));
    return true;
  } catch (error) {
    console.error("[ai2svelte] Error writing file:", error);
    return false;
  }
}

export function loadUserPreferences(): boolean {
  if (!window.cep) return false;
  if (userPreferences.loaded) return true;
  try {
    const filePath = resolveUserDataFilePath("user-settings.json");
    if (!filePath) return false;
    const saved = readFile("user-settings.json") as Partial<
      typeof userData
    > | null;
    if (saved === null) {
      if (fs.existsSync(filePath)) return false;
      if (!writeFile("user-settings.json", userData)) return false;
    } else {
      if (
        typeof saved !== "object" ||
        Array.isArray(saved) ||
        (saved.accentColor !== undefined &&
          typeof saved.accentColor !== "string") ||
        (saved.theme !== undefined && typeof saved.theme !== "string") ||
        (saved.fontsConfig !== undefined &&
          (!saved.fontsConfig ||
            typeof saved.fontsConfig !== "object" ||
            Array.isArray(saved.fontsConfig) ||
            !Object.values(saved.fontsConfig).every(
              (value) => typeof value === "string",
            )))
      ) {
        throw new Error("Saved user preferences are invalid.");
      }
      if (saved.accentColor !== undefined)
        userData.accentColor = saved.accentColor;
      if (saved.theme !== undefined) userData.theme = saved.theme;
      if (saved.fontsConfig !== undefined)
        userData.fontsConfig = saved.fontsConfig;
    }
    userPreferences.loaded = true;
    return true;
  } catch (error) {
    console.error("[ai2svelte] Couldn't load user preferences:", error);
    return false;
  }
}

/**
 * Fetches plugin settings from the Illustrator document,
 * updates the corresponding Svelte stores, and loads user preferences.
 */
export function compareVersions(v1: string, v2: string) {
  const parts1 = v1.split(".").map(Number);
  const parts2 = v2.split(".").map(Number);

  const length = Math.max(parts1.length, parts2.length);

  for (let i = 0; i < length; i++) {
    const num1 = parts1[i] || 0;
    const num2 = parts2[i] || 0;

    if (num1 > num2) return 1; // v1 is newer
    if (num1 < num2) return -1; // v2 is newer
  }

  return 0; // versions are equal
}

// use_lazy_loader did nothing before 1.0.10 but defaulted to true, so settings
// saved by older versions have it on by accident. Drop it there, or re-exporting
// an old graphic would switch lazy loading on.
export async function dropStaleSettings(
  settings: SettingsObject,
): Promise<SettingsObject> {
  if ("png_transparent" in settings) {
    settings = { ...settings };
    if (!("image_transparent" in settings))
      settings.image_transparent = settings.png_transparent;
    delete settings.png_transparent;
  }
  if (!("use_lazy_loader" in settings)) return settings;
  const saved = (await evalTS("getVariable", "version")) as {
    version?: string;
  };
  if (saved?.version && compareVersions(saved.version, "1.0.10") >= 0)
    return settings;
  const rest = { ...settings };
  delete rest.use_lazy_loader;
  return rest;
}

// Type-blind: the settings slider turns "90" (saved by the Code editor) into
// 90 on mount, which isn't a user change. The engine reads both the same.
export function settingsEqual(a: SettingsObject, b: SettingsObject): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => k in b && String(a[k]) === String(b[k]))
  );
}

export async function fetchSettings(): Promise<void> {
  loadUserPreferences();

  const fetchedSettings = await dropStaleSettings(
    (await evalTS("getVariable", "ai-settings")) as SettingsObject,
  );

  if (Object.keys(fetchedSettings).length === 0) {
    const usersProfiles = readFile("user-profiles.json") as Record<
      string,
      SettingsObject
    > | null;

    if (usersProfiles && Object.keys(usersProfiles).includes("default")) {
      settingsObject.set(usersProfiles.default);
    } else {
      settingsObject.set(defaultProfile.default as SettingsObject);
    }
    savedSettings.set({});
    styles.set(await postcss().process("", { parser: safeParser }));
    savedStyles.set(await postcss().process("", { parser: safeParser }));
    lastSaved.set("Never");
  } else {
    savedSettings.set({ ...fetchedSettings });
    settingsObject.set({ ...fetchedSettings });
    const fetchedStyles = (await evalTS("getVariable", "css-settings")) as {
      styleText?: string;
    };
    const stylesAST = await parseCSS(fetchedStyles.styleText || "");
    savedStyles.set(
      await postcss().process(stylesAST.root.clone(), { from: undefined }),
    );
    styles.set(
      await postcss().process(stylesAST.root.clone(), { from: undefined }),
    );
    lastSaved.set((await evalTS("getVariable", "lastSaved")) as { time: Date });
  }
}

/**
 * Fetches only the saved (last-committed) settings from the Illustrator document.
 * Does not update the active settingsObject/styles stores.
 */
export async function fetchSavedSettings(): Promise<void> {
  loadUserPreferences();

  const fetchedSettings = await dropStaleSettings(
    (await evalTS("getVariable", "ai-settings")) as SettingsObject,
  );

  if (Object.keys(fetchedSettings).length === 0) {
    savedSettings.set({});
    savedStyles.set(await postcss().process("", { parser: safeParser }));
    lastSaved.set("Never");
  } else {
    savedSettings.set({ ...fetchedSettings });
    const fetchedStyles = (await evalTS("getVariable", "css-settings")) as {
      styleText?: string;
    };
    const stylesAST = await parseCSS(fetchedStyles.styleText || "");
    savedStyles.set(
      await postcss().process(stylesAST.root.clone(), { from: undefined }),
    );
    lastSaved.set((await evalTS("getVariable", "lastSaved")) as { time: Date });
  }
}
