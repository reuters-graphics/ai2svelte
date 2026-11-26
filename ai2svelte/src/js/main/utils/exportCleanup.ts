import { get } from "svelte/store";
import { fs } from "../../lib/cep/node";
import { evalTS } from "../../lib/utils/bolt";
import {
  trackedExportDocument,
  trackedExportFiles,
  unusedExportDocument,
  unusedExportFiles,
} from "../stores";
import { parseExportManifest, resolveOutputPaths } from "./exportManifest";

let refreshId = 0;

export async function refreshExportCleanup() {
  const request = ++refreshId;
  trackedExportDocument.set(null);
  trackedExportFiles.set([]);
  try {
    const document = await evalTS("fetchExportManifestDocument");
    if (request !== refreshId) return;
    if (
      !document ||
      document.identity !== (await evalTS("getActiveDocumentIdentity"))
    ) {
      if (request === refreshId) {
        unusedExportDocument.set(null);
        unusedExportFiles.set([]);
      }
      return;
    }
    if (request !== refreshId) return;
    const manifest = parseExportManifest(document.manifest);
    if (!manifest) throw new Error("The document cleanup manifest is invalid.");
    if (get(unusedExportDocument)?.identity !== document.identity) {
      unusedExportDocument.set(null);
      unusedExportFiles.set([]);
    }
    trackedExportDocument.set({
      identity: document.identity,
      path: document.path,
    });
    trackedExportFiles.set(
      resolveOutputPaths(manifest.files, document.path).filter((file) =>
        fs.existsSync(file),
      ),
    );
  } catch (error) {
    if (request !== refreshId) return;
    unusedExportDocument.set(null);
    unusedExportFiles.set([]);
    console.error(
      "[ai2svelte] couldn't load tracked export cleanup history:",
      error,
    );
  }
}
