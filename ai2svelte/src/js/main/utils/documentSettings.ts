import { mount, unmount } from "svelte";
import { get } from "svelte/store";
import { evalTS } from "../../lib/utils/bolt";
import SettingsConflictDialog from "../Components/SettingsConflictDialog.svelte";
import {
  alertObject,
  cacheObj,
  docName,
  lastSaved,
  savedSettings,
  savedStyles,
  settingsDocumentIdentity,
  settingsObject,
  styles,
  styleDrafts,
  clearStyleDraft,
  documentSettingsRevision,
  settingsConflictBlocked,
  documentSettingsBaseline,
  updateInProgress,
  settingsMatch,
  styleText,
  documentLoadEpoch,
} from "../stores";
import { fetchSettings } from "./utils";
import type { SettingsObject } from "../Tabs/types";
import { parseCSS } from "./cssUtils";
import { refreshExportCleanup } from "./exportCleanup";

export type WrittenMetadata = {
  identity: string;
  // revision the successful transaction committed; without it the write
  // cannot be recognized and the caller must reload instead
  revision?: string;
  // what the transaction wrote; a field left out was not written
  settings?: SettingsObject;
  styleText?: string;
  // reset: also replace the working settings, and the saved view of them
  replaceCurrent?: boolean;
  savedSettings?: SettingsObject;
  previousRevision?: string;
  epoch?: number;
  draftAtConfirmation?: SettingsObject;
};

// Records a successful write as the new saved baseline of the document that
// owns it, without reloading whichever document is active now: another
// document's drafts and newer edits to this one stay untouched. Returns false
// when the write cannot be reconciled and a reload is needed.
export async function reconcileWrite(
  written: WrittenMetadata,
): Promise<boolean> {
  if (!written.revision) return false;
  const { identity, revision } = written;
  const settings = written.settings && { ...written.settings };
  let parsed: Awaited<ReturnType<typeof parseCSS>> | undefined;
  if (
    written.styleText !== undefined &&
    identity === get(settingsDocumentIdentity) &&
    styleText(get(styles)) !== written.styleText
  ) {
    parsed = await parseCSS(written.styleText);
  }
  // everything below runs synchronously, after the last await
  if (identity === get(settingsDocumentIdentity) && !get(updateInProgress)) {
    // A newer load/write may have overtaken this acknowledgment. Revisions
    // are opaque CAS tokens, not sortable versions; only advance the baseline
    // we wrote against. An already-loaded own write needs no reconciliation.
    if (
      written.previousRevision !== undefined &&
      get(documentSettingsRevision) !== written.previousRevision
    )
      return true;
    const baseline = get(documentSettingsBaseline);
    documentSettingsRevision.set(revision);
    lastSaved.set({ time: new Date() });
    if (settings) {
      savedSettings.set({ ...(written.savedSettings ?? settings) });
      if (
        written.replaceCurrent &&
        written.draftAtConfirmation &&
        (written.epoch === undefined ||
          written.epoch === get(documentLoadEpoch)) &&
        settingsMatch(get(settingsObject), written.draftAtConfirmation)
      )
        settingsObject.set({ ...settings });
    }
    if (written.styleText !== undefined) {
      savedStyles.set(parsed ?? get(styles));
    }
    documentSettingsBaseline.set({
      settings: settings ?? baseline.settings,
      styleText: written.styleText ?? baseline.styleText,
    });
    return true;
  }
  const entry = cacheObj[identity];
  if (entry) {
    if (
      written.previousRevision !== undefined &&
      entry.baselineRevision !== undefined &&
      entry.baselineRevision !== written.previousRevision
    )
      return true;
    const baselineSettings = settings ?? entry.baselineSettings ?? {};
    const baselineStyleText =
      written.styleText ?? entry.baselineStyleText ?? "";
    if (
      settings &&
      written.replaceCurrent &&
      written.draftAtConfirmation &&
      settingsMatch(entry.settingsObject, written.draftAtConfirmation)
    )
      entry.settingsObject = { ...settings };
    entry.baselineRevision = revision;
    entry.baselineSettings = baselineSettings;
    entry.baselineStyleText = baselineStyleText;
    entry.dirty =
      !!styleDrafts[identity] ||
      !settingsMatch(baselineSettings, entry.settingsObject) ||
      styleText(entry.styles) !== baselineStyleText;
  }
  return true;
}

type ConflictChoice = "keep" | "saved" | "cancel";

// `dismiss` settles the dialog as Cancel (and removes it) when the load that
// opened it is superseded, so no orphan modal outlives its document.
function resolveDraftConflict(
  name: string,
  comparison: {
    savedSettings: SettingsObject;
    draftSettings: SettingsObject;
    savedStyles: string;
    draftStyles: string;
  },
) {
  let dismiss = () => {};
  const choice = new Promise<ConflictChoice>((resolve) => {
    let settled = false;
    const instance = mount(SettingsConflictDialog, {
      target: document.body,
      props: {
        name,
        comparison,
        onChoice: (picked: ConflictChoice) => {
          if (settled) return;
          settled = true;
          resolve(picked);
          queueMicrotask(() => void unmount(instance));
        },
      },
    });
    dismiss = () => {
      if (settled) return;
      settled = true;
      resolve("cancel");
      void unmount(instance);
    };
  });
  return { choice, dismiss: () => dismiss() };
}

export function createDocumentSettingsLoader() {
  let generation = 0;
  let dismissDialog = () => {};

  return {
    invalidate() {
      generation++;
      dismissDialog();
    },
    async load(
      beforeLoad?: () => Promise<boolean | void>,
      restoreCache = true,
    ) {
      dismissDialog();
      const request = ++generation;
      const current = () => request === generation;
      updateInProgress.set(true);
      try {
        if (await beforeLoad?.()) {
          if (current()) updateInProgress.set(false);
          return;
        }
        if (!current()) return;
        const snapshot = await evalTS("fetchDocumentSettings");
        if (!current()) return;
        if (!snapshot) throw new Error("Open an Illustrator document first.");
        const prepared = await fetchSettings(snapshot);
        if (!current()) return;
        const identity = await evalTS("getSettingsDocumentIdentity");
        if (!current()) return;
        if (identity !== snapshot.identity) {
          throw new Error(
            "The active document changed while loading settings. Switch back to reload them.",
          );
        }

        const cached = cacheObj[snapshot.identity];
        let cacheHit = !!(restoreCache && cached?.dirty);
        if (
          cacheHit &&
          cached?.baselineRevision &&
          snapshot.revision &&
          cached.baselineRevision !== snapshot.revision
        ) {
          const conflict = resolveDraftConflict(snapshot.name, {
            savedSettings: { ...prepared.settings },
            draftSettings: { ...(cached?.settingsObject ?? {}) },
            savedStyles: styleText(prepared.styles),
            draftStyles:
              styleDrafts[snapshot.identity]?.text ?? styleText(cached?.styles),
          });
          dismissDialog = conflict.dismiss;
          const choice = await conflict.choice;
          dismissDialog = () => {};
          if (!current()) return;
          if (choice === "cancel") {
            alertObject.set({
              flag: true,
              message:
                "Settings refresh canceled. Document editing and export are paused until the saved-settings conflict is resolved.",
              action: {
                label: "Resolve saved-settings conflict",
                run: () => this.load(beforeLoad, restoreCache),
              },
            });
            settingsConflictBlocked.set(true);
            updateInProgress.set(false);
            return;
          }
          if (choice === "saved") {
            delete cacheObj[snapshot.identity];
            clearStyleDraft(snapshot.identity);
            cacheHit = false;
          } else if (cached) {
            cached.baselineRevision = snapshot.revision;
          }
        }
        const nextSettings = cacheHit
          ? cached.settingsObject
          : prepared.settings;
        const pendingStyle = styleDrafts[snapshot.identity];
        const nextStyles = pendingStyle
          ? await parseCSS(pendingStyle.text)
          : cacheHit
            ? cached.styles
            : prepared.styles;
        if (!current()) return;
        for (const key of Object.keys(cacheObj)) {
          if (!snapshot.openIdentities.includes(key)) delete cacheObj[key];
        }

        // Cache writes remain suspended until the entire document state is ready.
        settingsDocumentIdentity.set(snapshot.identity);
        documentLoadEpoch.update((epoch) => epoch + 1);
        docName.set(snapshot.name);
        savedSettings.set(prepared.savedSettings);
        savedStyles.set(prepared.savedStyles);
        lastSaved.set(prepared.lastSaved);
        documentSettingsRevision.set(snapshot.revision ?? "");
        settingsObject.set(nextSettings);
        styles.set(nextStyles);
        documentSettingsBaseline.set({
          settings: { ...prepared.settings },
          styleText: prepared.styles.root?.toString() || "",
        });
        await refreshExportCleanup();
        if (current()) {
          settingsConflictBlocked.set(false);
          if (
            get(alertObject).message.startsWith(
              "Could not load document settings:",
            ) ||
            get(alertObject).message.startsWith("Settings refresh canceled.")
          ) {
            alertObject.set({ flag: false, message: "" });
          }
          updateInProgress.set(false);
        }
      } catch (error) {
        if (!current()) return;
        const message =
          error && typeof error === "object" && "message" in error
            ? String(error.message)
            : String(error);
        console.error("[ai2svelte] could not load document settings:", error);
        alertObject.set({
          flag: true,
          message: `Could not load document settings: ${message}`,
        });
        // Leave export blocked rather than running with the previous document.
      }
    },
  };
}
