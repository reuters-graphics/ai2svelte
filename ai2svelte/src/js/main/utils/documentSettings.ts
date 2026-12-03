import { mount, unmount } from "svelte";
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
  documentSettingsRevision,
  settingsConflictBlocked,
  documentSettingsBaseline,
  updateInProgress,
} from "../stores";
import { fetchSettings } from "./utils";
import { parseCSS } from "./cssUtils";
import { refreshExportCleanup } from "./exportCleanup";

function resolveDraftConflict(name: string) {
  return new Promise<"keep" | "saved" | "cancel">((resolve) => {
    const instance = mount(SettingsConflictDialog, {
      target: document.body,
      props: {
        name,
        onChoice: (choice: "keep" | "saved" | "cancel") => {
          resolve(choice);
          if (instance) void unmount(instance);
        },
      },
    });
  });
}

export function createDocumentSettingsLoader() {
  let generation = 0;

  return {
    invalidate() {
      generation++;
    },
    async load(
      beforeLoad?: () => Promise<boolean | void>,
      restoreCache = true,
    ) {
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
          const choice = await resolveDraftConflict(snapshot.name);
          if (!current()) return;
          if (choice === "cancel") {
            alertObject.set({
              flag: true,
              message:
                "Settings refresh canceled. Resolve the saved-settings conflict before exporting.",
            });
            settingsConflictBlocked.set(true);
            updateInProgress.set(false);
            return;
          }
          if (choice === "saved") {
            delete cacheObj[snapshot.identity];
            delete styleDrafts[snapshot.identity];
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
            )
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
import { get } from "svelte/store";
