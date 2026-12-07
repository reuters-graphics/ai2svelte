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
import scss from "postcss-scss";
import { stringToStyles } from "./Tabs/Styles/utils";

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

export const styleDrafts: Record<string, { text: string; revision: number }> =
  {};

// Revisions only ever increase per document, even after a draft is committed
// and deleted, so a slow parse from an older edit can never match a newer one.
const styleRevisionCounters: Record<string, number> = {};

export function isLatestStyleRevision(identity: string, revision: number) {
  return styleRevisionCounters[identity] === revision;
}

// Bumped whenever a draft appears or disappears so the cache re-derives and
// a pending (not yet parsed) edit counts as unsaved work.
export const styleDraftTick = writable(0);

export function recordStyleDraft(identity: string, text: string): number {
  const revision = (styleRevisionCounters[identity] ?? 0) + 1;
  styleRevisionCounters[identity] = revision;
  styleDrafts[identity] = { text, revision };
  styleDraftTick.update((tick) => tick + 1);
  return revision;
}

export function clearStyleDraft(identity: string, revision?: number) {
  const draft = styleDrafts[identity];
  if (!draft || (revision !== undefined && draft.revision !== revision)) return;
  delete styleDrafts[identity];
  styleDraftTick.update((tick) => tick + 1);
}

// The newest CSS this document owns as a fresh AST to mutate: an unparsed
// pending edit wins over the last parsed styles, so a UI toggle made while an
// editor change is still parsing builds on it instead of dropping it.
// Undefined when the pending edit cannot be parsed (nothing safe to build on).
export function latestStyleRoot(
  identity = get(settingsDocumentIdentity),
): Root | undefined {
  const draft = styleDrafts[identity];
  if (draft) {
    try {
      return scss.parse(draft.text) as unknown as Root;
    } catch {
      return undefined;
    }
  }
  return get(styles)?.root?.clone();
}

export function latestStyleText(identity = get(settingsDocumentIdentity)) {
  return styleDrafts[identity]?.text ?? styleText(get(styles));
}

export function settingsMatch(a: SettingsObject, b: SettingsObject): boolean {
  const aKeys = Object.keys(a);
  return (
    aKeys.length === Object.keys(b).length &&
    aKeys.every((key) => key in b && String(a[key]) === String(b[key]))
  );
}

export function styleText(result: Result<Root> | undefined): string {
  return result?.root?.toString() || "";
}

// Snapshot of the last object sent to the Preview tab.
// Used to skip re-renders when settings/styles have not changed.
export const lastPreviewObject: Writable<PreviewObject> = writable({
  settings: {},
  stylesString: "",
});

export const docName: Writable<string> = writable("");
export const settingsDocumentIdentity = writable("");
// Bumped each time a document's settings finish loading, so a handler can
// tell that the document was reloaded (even back to the same identity).
export const documentLoadEpoch = writable(0);
export const documentSettingsRevision = writable("");
export const settingsConflictBlocked = writable(false);
export const documentSettingsBaseline = writable<{
  settings: SettingsObject;
  styleText: string;
}>({ settings: {}, styleText: "" });

// Commits an async-parsed styles result to the `styles` store, but only if the
// active document hasn't changed while the parse was in flight. Without this,
// a shadow/animation/CSS edit started on document A can land on document B's
// styles if the user switches documents before the parse promise resolves.
export async function commitStyles(
  pending: Promise<Result<Root> | undefined>,
  expectedIdentity = get(settingsDocumentIdentity),
  expectedRevision?: number,
) {
  const revision =
    expectedRevision ??
    recordStyleDraft(expectedIdentity, styleText(get(styles)));
  const docAtStart = get(docName);
  const loadingAtStart = get(updateInProgress) || get(settingsConflictBlocked);
  const result = await pending;
  if (result === undefined) return;
  if (
    !loadingAtStart &&
    !get(updateInProgress) &&
    !get(settingsConflictBlocked) &&
    get(docName) === docAtStart &&
    get(settingsDocumentIdentity) === expectedIdentity &&
    styleDrafts[expectedIdentity]?.revision === revision
  ) {
    styles.set(result);
    clearStyleDraft(expectedIdentity, revision);
    return true;
  }
  return false;
}

// Per-document cache keyed by open-document session, including unsaved documents.
// Allows restoring the correct settings/styles when the user switches AI documents.
export const cacheObj: Record<
  string,
  {
    settingsObject: SettingsObject;
    styles: Result<Root> | undefined;
    dirty: boolean;
    revision?: number;
    baselineRevision?: string;
    baselineSettings?: SettingsObject;
    baselineStyleText?: string;
  }
> = {};

export const cache = derived(
  [
    settingsObject,
    savedSettings,
    styles,
    savedStyles,
    updateInProgress,
    documentSettingsRevision,
    documentSettingsBaseline,
    styleDraftTick,
  ],
  () => {
    if (get(updateInProgress)) return cacheObj;
    const docStore = get(settingsDocumentIdentity);
    if (docStore === "") return cacheObj;
    const so = get(settingsObject);
    const currentStyles = get(styles);
    const draft = styleDrafts[docStore];
    const baseline = get(documentSettingsBaseline);
    const dirty =
      !settingsMatch(baseline.settings, so) ||
      styleText(currentStyles) !== baseline.styleText ||
      !!draft;
    cacheObj[docStore] = {
      settingsObject: so,
      styles: currentStyles,
      dirty,
      revision: draft?.revision,
      baselineRevision: get(documentSettingsRevision),
      baselineSettings: baseline.settings,
      baselineStyleText: baseline.styleText,
    };
    return cacheObj;
  },
);

// Parses and commits the owner's pending edit now. True when no unresolved
// draft remains (nothing pending, or it committed to the active document).
export async function flushStyleDraft(
  identity = get(settingsDocumentIdentity),
): Promise<boolean> {
  const draft = styleDrafts[identity];
  if (!draft) return true;
  await commitStyles(stringToStyles(draft.text), identity, draft.revision);
  return !styleDrafts[identity];
}
