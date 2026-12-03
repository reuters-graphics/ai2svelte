import { updateSettings, fetchSettings } from "./updateSettings";
import {
  fetchSelectors,
  replaceTextFrames,
  revealStyledText,
} from "./fetchSelectors";
import type { ExpectedTextStyle } from "./fetchSelectors";
import { addSnippet } from "./addSnippet";
import {
  storeHiddenData,
  getHiddenData,
  readHiddenDataBundle,
  storeHiddenDataBundle,
  prepareOriginalMetadataForSave,
} from "./dataOperations";
import {
  documentIdentity as getSavedDocumentIdentity,
  documentSessionIdentity,
  matchesDocumentIdentity,
} from "./documentIdentity";
import { namedError } from "./namedError";
import type { DocumentSettingsSnapshot } from "../../shared/documentSettings";
import {
  DOCUMENT_CHANGED_ERROR,
  SAVE_CONSENT_CANCELLED_ERROR,
  SAVE_CONSENT_REQUIRED_ERROR,
} from "../../shared/documentSettings";
import { EXPORT_MANIFEST_KEY } from "../../shared/exportManifest";
import {
  assertNotTextPreview,
  previewSourceDocument,
  savePreviewTranslations,
} from "./textPreview";
export {
  beginTextPreview,
  endTextPreview,
  getTextPreviewStatus,
} from "./textPreview";
import {
  isSupportedLanguageTagShape,
  TEXT_TRANSLATIONS_KEY,
  parseTextTranslationStore,
} from "../../shared/textTranslations";
import type { TextTranslationStore } from "../../shared/textTranslations";
import { main, exportProgress, finishExport } from "./ai2svelte/ai2svelte";
import {
  getDocPath,
  createFolder,
  createFile,
  getSelectedItems,
} from "./ilstUtils";
// Preview disabled until the UXP migration; see CLAUDE.md "Dormant: Preview".
// import { wrapper } from "./previewWrapper";
// (runPreview also needs deleteFolderRecursive from ./ilstUtils)

export const updateAiSettings = (settingsObj: string, str: string) => {
  if (app) {
    assertNotTextPreview();
    updateSettings(settingsObj, str);
  }
};

export const fetchAiSettings = (settingsObj: string) => {
  if (app) {
    return fetchSettings(settingsObj);
  }
};

export const fetchDocSelectors = (
  showProgress = false,
  includeAllText = false,
) => {
  if (app) {
    const doc = previewSourceDocument() || app.activeDocument;
    const data = fetchSelectors(showProgress, includeAllText, doc);
    data.identity = getSavedDocumentIdentity(doc);
    return data;
  }
};

export const replaceDocText = (
  originalText: string,
  replacementText: string,
  includeAllText = false,
  expectedIdentity?: string,
  expectedSignature?: string,
  expectedStyles?: ExpectedTextStyle[],
) => {
  if (app) {
    assertNotTextPreview();
    assertExpectedDocument(expectedIdentity);
    return replaceTextFrames(
      originalText,
      replacementText,
      includeAllText,
      expectedSignature,
      expectedStyles,
      () => assertExpectedDocument(expectedIdentity),
    );
  }
};

export const revealDocText = (
  originalText: string,
  frameIndex: number,
  includeAllText = false,
  expectedIdentity?: string,
  expectedSignature?: string,
  expectedStyles?: ExpectedTextStyle[],
) => {
  if (app) {
    assertExpectedDocument(expectedIdentity);
    return revealStyledText(
      originalText,
      frameIndex,
      includeAllText,
      expectedSignature,
      expectedStyles,
      () => assertExpectedDocument(expectedIdentity),
    );
  }
};

export const addSnippetLayer = () => {
  if (app) {
    assertNotTextPreview();
    return addSnippet();
  }
};

export const setVariable = (
  key: string,
  value: unknown,
  expectedSettingsIdentity?: string,
) => {
  if (app) {
    assertNotTextPreview();
    assertSettingsDocument(expectedSettingsIdentity);
    return storeHiddenData(key, value);
  }
};

export const getVariable = (key: string) => {
  if (app) {
    return getHiddenData(key);
  }
};

export const getSettingsDocumentIdentity = () => {
  if (!app || !app.documents.length) return "";
  return documentSessionIdentity();
};

// `expectedIdentity` is either the settings owner ("session-N") or the saved
// identity ("path#session-N") the Text tab uses for previews. While a language
// preview is open the active document is its temporary copy, so the answer is
// about the preview's original, which is never saved or prompted for again.
export const getDocumentSaveState = (expectedIdentity: string) => {
  if (!app || !app.documents.length) return undefined;
  const source = previewSourceDocument();
  const doc = source || app.activeDocument;
  if (!matchesDocumentIdentity(doc, expectedIdentity)) {
    throwExportDocumentChanged();
  }
  if (!source) assertNotTextPreview();
  return {
    identity: expectedIdentity,
    sessionIdentity: documentSessionIdentity(doc),
    name: String(doc.name),
    saved: source ? true : !!doc.saved,
    previewActive: !!source,
    fullPath: String(doc.path) ? String(doc.fullName.fsName) : "",
  };
};

function throwExportDocumentChanged() {
  throw namedError(
    DOCUMENT_CHANGED_ERROR,
    "The active Illustrator document changed or its settings are not ready. Refresh settings and run export again.",
  );
}

// The original is only saved with the user's file-specific consent.
function assertOriginalSaveAllowed(doc: Document, allowOriginalSave: boolean) {
  if (!doc.saved && !allowOriginalSave) {
    throw namedError(
      SAVE_CONSENT_REQUIRED_ERROR,
      "“" +
        doc.name +
        "” has unsaved changes and Save original was not authorized. Nothing was saved or exported.",
    );
  }
}

function assertSettingsDocument(expectedIdentity?: string) {
  if (
    expectedIdentity !== undefined &&
    (!expectedIdentity || getSettingsDocumentIdentity() !== expectedIdentity)
  ) {
    throwExportDocumentChanged();
  }
}

export const fetchExportDocument = (expectedSettingsIdentity: string) => {
  assertNotTextPreview();
  assertSettingsDocument(expectedSettingsIdentity);
  return fetchTextTranslationDocument();
};

export const fetchDocumentSettings = (): DocumentSettingsSnapshot | null => {
  if (!app || !app.documents.length) return null;
  const doc = app.activeDocument;
  const openIdentities: string[] = [];
  for (let i = 0; i < app.documents.length; i++) {
    openIdentities.push(documentSessionIdentity(app.documents[i]));
  }
  const saved = !!String(doc.path);
  // Capture one document and read all its metadata within the same host call.
  const keys = ["ai-settings", "css-settings", "version", "lastSaved"];
  const data = saved
    ? readHiddenDataBundle(keys, doc)
    : {
        values: {
          "ai-settings": {},
          "css-settings": {},
          version: {},
          lastSaved: {},
        },
        revision: JSON.stringify([null, null, null, null]),
      };
  return {
    identity: documentSessionIdentity(doc),
    name: doc.name,
    openIdentities,
    settings: data.values["ai-settings"],
    css: data.values["css-settings"],
    version: data.values.version,
    lastSaved: data.values.lastSaved,
    revision: data.revision,
  };
};

export const setSettingsTransaction = (
  values: Record<string, unknown>,
  expectedSettingsIdentity?: string,
  expectedRevision?: string,
  expectedSavedPath?: string,
) => {
  if (!app || !app.documents.length) {
    return {
      state: "unchanged",
      reason: "Open an Illustrator document before saving settings.",
    };
  }
  assertNotTextPreview();
  assertSettingsDocument(expectedSettingsIdentity);
  const doc = app.activeDocument;
  const savedPath = String(doc.path) ? String(doc.fullName.fsName) : "";
  if (expectedSavedPath !== undefined && savedPath !== expectedSavedPath) {
    throwExportDocumentChanged();
  }
  const allowed: Record<string, boolean> = {
    "ai-settings": true,
    "css-settings": true,
    version: true,
    lastSaved: true,
    [EXPORT_MANIFEST_KEY]: true,
  };
  const keys: string[] = [];
  for (const key in values) {
    if (Object.prototype.hasOwnProperty.call(values, key)) keys.push(key);
  }
  for (let i = 0; i < keys.length; i++) {
    if (!allowed[keys[i]]) {
      return {
        state: "unchanged",
        reason: "Unsupported settings metadata key.",
      };
    }
  }
  const revisionKeys = ["ai-settings", "css-settings", "version", "lastSaved"];
  return storeHiddenDataBundle(values, expectedRevision, doc, revisionKeys);
};

function assertExpectedDocument(expectedIdentity?: string) {
  if (expectedIdentity && getSavedDocumentIdentity() !== expectedIdentity) {
    throw new Error(
      "The active Illustrator document changed. Refresh the Text tab before continuing.",
    );
  }
}

export const fetchTextTranslationDocument = () => {
  if (!app) return undefined;
  const doc = previewSourceDocument() || app.activeDocument;
  const identity = getSavedDocumentIdentity(doc);
  return {
    identity,
    path: identity ? String(doc.fullName.fsName) : "",
    saved: !!identity,
    data: identity ? getHiddenData(TEXT_TRANSLATIONS_KEY, true, doc) : {},
  };
};

export const getExportManifest = (expectedIdentity: string) => {
  if (!app) return undefined;
  assertNotTextPreview();
  assertExpectedDocument(expectedIdentity);
  return getHiddenData(EXPORT_MANIFEST_KEY, true);
};

export const fetchExportManifestDocument = () => {
  if (!app || !app.documents.length) return undefined;
  assertNotTextPreview();
  const doc = app.activeDocument;
  const identity = getSavedDocumentIdentity(doc);
  if (!identity) return undefined;
  return {
    identity,
    path: String(doc.fullName.fsName),
    manifest: getHiddenData(EXPORT_MANIFEST_KEY, true, doc),
  };
};

export const setExportManifest = (expectedIdentity: string, value: unknown) => {
  if (!app) return false;
  assertNotTextPreview();
  assertExpectedDocument(expectedIdentity);
  return storeHiddenData(EXPORT_MANIFEST_KEY, value);
};

export const getActiveDocumentIdentity = () => {
  if (!app) return "";
  return getSavedDocumentIdentity();
};

export const saveTextTranslations = (
  expectedIdentity: string,
  value: TextTranslationStore,
) => {
  if (!app) return { ok: false, reason: "Illustrator is unavailable." };
  if (previewSourceDocument()) {
    return savePreviewTranslations(expectedIdentity, value);
  }
  assertNotTextPreview();
  try {
    const parsed = parseTextTranslationStore(value);
    for (let i = 0; i < parsed.languages.length; i++) {
      if (!isSupportedLanguageTagShape(parsed.languages[i])) {
        throw new Error("A document language tag is malformed.");
      }
    }
  } catch (error) {
    return {
      ok: false,
      reason: String(error),
    };
  }
  const identity = getSavedDocumentIdentity();
  if (!identity) {
    return {
      ok: false,
      reason: "Save this Illustrator document before saving translations.",
    };
  }
  if (identity !== expectedIdentity) {
    return {
      ok: false,
      reason:
        "The active Illustrator document changed. Refresh Text and retry.",
    };
  }
  return { ok: storeHiddenData(TEXT_TRANSLATIONS_KEY, value), identity };
};

export const prepareOriginalForSave = (
  expectedSettingsIdentity?: string,
  expectedRevision?: string,
) => {
  if (app) {
    assertNotTextPreview();
    assertSettingsDocument(expectedSettingsIdentity);
    if (String(app.activeDocument.path)) {
      return prepareOriginalMetadataForSave(
        app.activeDocument,
        expectedRevision,
      );
    }
  }
};

export const runAi2Svelte = (
  settings: Record<string, unknown>,
  expectedIdentity?: string,
  expectedSettingsIdentity?: string,
  allowOriginalSave = false,
  expectedRevision?: string,
) => {
  if (app) {
    assertNotTextPreview();
    assertSettingsDocument(expectedSettingsIdentity);
    if (expectedIdentity && getSavedDocumentIdentity() !== expectedIdentity) {
      throwExportDocumentChanged();
    }
    // the engine saves an unsaved original itself after a successful export
    assertOriginalSaveAllowed(app.activeDocument, allowOriginalSave);
    prepareOriginalMetadataForSave(app.activeDocument, expectedRevision);
    return main(settings);
  }
};

// Image post-processing progress for a runAi2Svelte({ deferCompletion: true })
// export, then its progress bar close and completion alert.
export const updateExportProgress = (
  done: number,
  total: number,
  title: string,
) => {
  if (app) exportProgress(done, total, title);
};

export const finishAi2Svelte = (summary: {
  converted?: number;
  dropped?: number;
  failed?: number;
  keptAsPng?: number;
}) => {
  if (app) finishExport(summary);
};

// Runs before each export (panel debug log). Saves unsaved edits first --
// ai2svelte already saves after a successful export, this just moves it
// earlier so a failed export still leaves an exact copy -- then copies the
// file to pathPrefix + doc name. Same save options as main()'s save.
export const saveAndSnapshotDocument = (
  pathPrefix: string,
  expectedSettingsIdentity?: string,
  allowOriginalSave = false,
  expectedRevision?: string,
) => {
  if (app) {
    assertNotTextPreview();
    assertSettingsDocument(expectedSettingsIdentity);
    const doc = app.activeDocument;
    const hadUnsavedEdits = !doc.saved;
    assertOriginalSaveAllowed(doc, allowOriginalSave);
    prepareOriginalMetadataForSave(doc, expectedRevision);
    if (hadUnsavedEdits) {
      let failure = "";
      try {
        doc.save();
      } catch (error) {
        failure = String(error);
      }
      if (failure || app.activeDocument !== doc || !doc.saved) {
        throw namedError(
          SAVE_CONSENT_CANCELLED_ERROR,
          "Original save was canceled or failed" +
            (failure ? " (" + failure + ")" : "") +
            ". Export was not started.",
        );
      }
    }
    const dest = pathPrefix + doc.name;
    const copied = doc.fullName.copy(dest);
    // names only, for the debug log's export summary
    const artboards: string[] = [];
    for (let i = 0; i < doc.artboards.length; i++)
      artboards.push(doc.artboards[i].name);
    const layers: string[] = [];
    for (let i = 0; i < doc.layers.length; i++) layers.push(doc.layers[i].name);
    return {
      path: copied ? dest : "",
      saved: doc.saved, // false only if the save above didn't happen
      hadUnsavedEdits: hadUnsavedEdits,
      name: doc.name,
      source: doc.fullName.fsName,
      artboards: artboards,
      layers: layers,
    };
  }
};

// export const runPreview = (settings: any, path: string) => {
//   if (app) {
//     // rename existing preview folder to preview_old and delete it
//     // rename to avoid clashes with the creation of new preview folder
//     deleteFolderRecursive(path);
//
//     // create new preview folder
//     createFolder(path);
//     makeFile(path + "previewWrapper.js", wrapper);
//
//     settings.settings.isPreview = "true";
//     settings.settings.html_output_path = path;
//     settings.settings.image_output_path = path;
//     settings.settings.image_source_path = "";
//     // container queries are not supported in Chrmoe 74, so disable for preview
//     settings.settings.include_resizer_css = false;
//     settings.settings.project_name = "Preview";
//     settings.settings.show_completion_dialog_box = false;
//
//     main(settings);
//     return 1;
//   } else {
//     return 0;
//   }
// };

export const getFilePath = () => {
  if (app) {
    return getDocPath();
  }
};

export const makeFolder = (path: string) => {
  if (app) {
    return createFolder(path);
  }
};

export const makeFile = (path: string, content: string) => {
  if (app) {
    createFile(path, content);
    return path;
  }
};

export const fetchSelectedItems = () => {
  if (app) {
    return getSelectedItems();
  }
};

// Contents of the text frames currently selected (whole frames or text
// being edited), so the Text tab can highlight their cards.
export const fetchSelectedText = () => {
  if (!app || app.documents.length === 0) return [];
  const texts: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const selection = app.activeDocument.selection as any;
  if (!selection) return texts;
  try {
    if (selection.typename === "TextRange") {
      const frames = selection.story.textFrames;
      for (let i = 0; i < frames.length; i++)
        texts.push(String(frames[i].contents));
    } else {
      for (let i = 0; i < selection.length; i++) {
        if (selection[i].typename === "TextFrame")
          texts.push(String(selection[i].contents));
      }
    }
  } catch (e) {
    // selections without text frames are ignored
  }
  return texts;
};

export const exportAsTemplate = (expectedSettingsIdentity?: string) => {
  if (app) {
    assertSettingsDocument(expectedSettingsIdentity);
    return app.executeMenuCommand("saveastemplate");
  }
};

export const getDocumentName = () => {
  if (app) {
    return app.activeDocument.name;
  } else {
    return "";
  }
};

export const getActiveDocumentsNames = () => {
  if (app) {
    const appDocs = app.documents;
    const docNames = [];
    for (let i = 0; i < appDocs.length; i++) {
      docNames.push(appDocs[i].name);
    }
    return docNames;
  } else {
    return "";
  }
};
