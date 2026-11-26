import type { Writable } from "svelte/store";
import { derived, get, writable } from "svelte/store";
import type {
  ShadowItem,
  AnimationItem,
  SettingsObject,
  PreviewObject,
} from "./Tabs/types";
import { generateAllMixins } from "./utils/cssUtils";
import type { Result, Root } from "postcss";

// --- Svelte stores (legacy reactive primitives) ---
// These stores use Svelte 4's writable/derived API and are consumed throughout
// the app with the $-prefix shorthand (e.g. $settingsObject).
//
// New state should prefer Svelte 5 runes ($state / $derived) in .svelte.ts files.
// Do NOT add new stores here for UI-preference data — use state.svelte.ts for that.
// See state.svelte.ts for: accentColor, theme, fontsConfig.
//
// Ownership map:
//   settingsObject / savedSettings  — AI plugin config (from Illustrator XMP)
//   styles / savedStyles            — PostCSS AST of the user's CSS
//   stylesString                    — derived CSS string for passing to ExtendScript
//   cache / cacheObj                — per-document snapshot for fast tab switching
//   userAnimations/Shadows/etc.     — user-editable JSON lists loaded from disk

export const settingsObject = writable<SettingsObject>({});

export const savedSettings = writable<SettingsObject>({});

export const savedStyles: Writable<Result<Root> | undefined> = writable();

export const styles: Writable<Result<Root> | undefined> = writable();

export const stylesString = derived(styles, ($styles) => {
  return generateAllMixins($styles) + "\n" + ($styles?.root?.toString() || "");
});

export const updateInProgress: Writable<boolean> = writable(false);

export const ai2svelteInProgress: Writable<boolean> = writable(false);

export const trackedExportFiles: Writable<string[]> = writable([]);

export const trackedExportDocument: Writable<{
  identity: string;
  path: string;
} | null> = writable(null);

export const unusedExportFiles: Writable<string[]> = writable([]);

export const unusedExportDocument: Writable<{
  identity: string;
  path: string;
} | null> = writable(null);

export const userTheme: Writable<string> = writable("dark");

export const currentBackdrop: Writable<number> = writable(2);

export const alertObject: Writable<{
  flag: boolean;
  message: string;
  action?: { label: string; run: () => unknown };
}> = writable({
  flag: false,
  message: "",
});

export const userAnimations: Writable<AnimationItem[]> = writable([]);
export const userShadows: Writable<ShadowItem[]> = writable([]);
export const userSpecimens: Writable<string[]> = writable([]);
export const userShadowsBaked: Writable<ShadowItem[]> = writable([]);

export const unsavedChanges: Writable<{ flag: boolean; message: string }> =
  writable({ flag: true, message: "" });

export const forcePreview: Writable<boolean> = writable(false);

export const triggerWave = writable<HTMLButtonElement | null>(null);

export const lastSaved: Writable<{ time: Date } | "Never"> = writable("Never");

// Snapshot of the last object sent to the Preview tab.
// Used to skip re-renders when settings/styles have not changed.
export const lastPreviewObject: Writable<PreviewObject> = writable({
  settings: {},
  stylesString: "",
});

export const docName: Writable<string> = writable("");

// Commits an async-parsed styles result to the `styles` store, but only if the
// active document hasn't changed while the parse was in flight. Without this,
// a shadow/animation/CSS edit started on document A can land on document B's
// styles if the user switches documents before the parse promise resolves.
export async function commitStyles(pending: Promise<Result<Root> | undefined>) {
  const docAtStart = get(docName);
  const result = await pending;
  if (result === undefined) return;
  if (get(docName) === docAtStart) {
    styles.set(result);
  }
}

// Per-document cache keyed by document name.
// Allows restoring the correct settings/styles when the user switches AI documents.
export const cacheObj: Record<
  string,
  { settingsObject: SettingsObject; styles: Result<Root> | undefined }
> = {};

export const cache = derived([settingsObject, styles], () => {
  const docStore = get(docName);
  if (docStore === "") return cacheObj;
  const so = get(settingsObject);
  // Don't poison the cache with an empty settingsObject. During startup this
  // derived runs after docName is set but before fetchSettings() populates the
  // store; caching {} here would make the next handleCache() restore empty
  // settings and skip the fetch entirely.
  if (Object.keys(so).length === 0) return cacheObj;
  cacheObj[docStore] = {
    settingsObject: so,
    styles: get(styles),
  };
  return cacheObj;
});
