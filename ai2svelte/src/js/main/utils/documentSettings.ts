import { evalTS } from "../../lib/utils/bolt";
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
  updateInProgress,
} from "../stores";
import { fetchSettings } from "./utils";
import { refreshExportCleanup } from "./exportCleanup";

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
        const cacheHit =
          restoreCache &&
          cached &&
          Object.keys(cached.settingsObject).length > 0;
        const nextSettings = cacheHit
          ? cached.settingsObject
          : prepared.settings;
        const nextStyles = cacheHit ? cached.styles : prepared.styles;
        for (const key of Object.keys(cacheObj)) {
          if (!snapshot.openIdentities.includes(key)) delete cacheObj[key];
        }

        // Cache writes remain suspended until the entire document state is ready.
        settingsDocumentIdentity.set(snapshot.identity);
        docName.set(snapshot.name);
        savedSettings.set(prepared.savedSettings);
        savedStyles.set(prepared.savedStyles);
        lastSaved.set(prepared.lastSaved);
        settingsObject.set(nextSettings);
        styles.set(nextStyles);
        await refreshExportCleanup();
        if (current()) {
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
