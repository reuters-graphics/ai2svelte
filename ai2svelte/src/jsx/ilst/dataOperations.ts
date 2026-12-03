import { parseStoredJson } from "../../shared/storedJson";
import {
  DOCUMENT_CHANGED_ERROR,
  SAVE_CONSENT_CANCELLED_ERROR,
} from "../../shared/documentSettings";
import { namedError } from "./namedError";

if (ExternalObject.AdobeXMPScript == undefined) {
  ExternalObject.AdobeXMPScript = new ExternalObject("lib:AdobeXMPScript");
}

// Only for read handles and update handles that have never staged a put.
// Plain close writes pending metadata too; it is NOT a discard operation.
function closeQuietly(f: XMPFileInstance | null) {
  if (!f) return;
  try {
    f.closeFile();
  } catch (e) {
    // already closed or never opened
  }
}

// Do not release an unresolved update handle to a native destructor that
// could implicitly close it without crash-safe flags. Retain it across module
// reloads; callers receive unknown state and must resolve the host I/O fault.
const unresolvedFiles: XMPFileInstance[] = [];
function retainUnclosedFile(file: XMPFileInstance) {
  if (typeof $ !== "undefined" && $.global) {
    const key = "__ai2svelteUnclosedXmpFiles";
    if (!$.global[key]) $.global[key] = [];
    ($.global[key] as XMPFileInstance[]).push(file);
  } else unresolvedFiles.push(file);
}

function errorText(error: unknown): string {
  const description =
    error && typeof error === "object"
      ? (error as { description?: string }).description
      : undefined;
  return String(description || error);
}

const HIDDEN_NAMESPACE = "reuters-graphics";
const HIDDEN_PREFIX = "ai2svelte-companion";

function objectKeys(value: Record<string, unknown>): string[] {
  const keys: string[] = [];
  for (const key in value) {
    if (Object.prototype.hasOwnProperty.call(value, key)) keys.push(key);
  }
  return keys;
}

function registerHiddenNamespace() {
  if (!XMPMeta!.getNamespacePrefix(HIDDEN_NAMESPACE)) {
    XMPMeta!.registerNamespace(HIDDEN_NAMESPACE, HIDDEN_PREFIX);
  }
}

function readRaw(meta: XMPMetaInstance, key: string): string | null {
  return meta.doesPropertyExist(HIDDEN_NAMESPACE, key)
    ? meta.getProperty(HIDDEN_NAMESPACE, key).value
    : null;
}

function readValues(meta: XMPMetaInstance, keys: string[]) {
  const values: Record<string, unknown> = {};
  const rawValues: Array<string | null> = [];
  for (let i = 0; i < keys.length; i++) {
    const raw = readRaw(meta, keys[i]);
    rawValues.push(raw);
    values[keys[i]] = raw === null ? {} : JSON.parse(raw);
  }
  return { values: values, revision: JSON.stringify(rawValues) };
}

export function readHiddenDataBundle(keys: string[], doc = app.activeDocument) {
  let xmpFile: XMPFileInstance | null = null;
  try {
    if (ExternalObject.AdobeXMPScript === undefined) {
      ExternalObject.AdobeXMPScript = new ExternalObject("lib:AdobeXMPScript");
    }
    if (!String(doc.path)) {
      const empty: Record<string, unknown> = {};
      for (let i = 0; i < keys.length; i++) empty[keys[i]] = {};
      const emptyRaw: Array<string | null> = [];
      for (let i = 0; i < keys.length; i++) emptyRaw.push(null);
      return { values: empty, revision: JSON.stringify(emptyRaw) };
    }
    xmpFile = new XMPFile(
      doc.fullName.fsName,
      XMPConst!.FILE_UNKNOWN,
      XMPConst!.OPEN_FOR_READ,
    );
    registerHiddenNamespace();
    return readValues(xmpFile.getXMP(), keys);
  } finally {
    closeQuietly(xmpFile);
  }
}

export type HiddenDataTransaction = {
  state: "unchanged" | "committed" | "unknown";
  revision?: string;
  reason?: string;
};

function rawForKeys(meta: XMPMetaInstance, keys: string[]) {
  const raw: Array<string | null> = [];
  for (let i = 0; i < keys.length; i++) raw.push(readRaw(meta, keys[i]));
  return raw;
}

function sameRaw(a: Array<string | null>, b: Array<string | null>) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Append complete properties (including internal properties, arrays, structs
// and qualifiers). Existing memory properties win, including pending unrelated
// properties in our namespace. Only the transaction's saved keys are
// authoritative from disk, before the attempted values are applied.
export function mergeDiskProperties(
  disk: XMPMetaInstance,
  memory: XMPMetaInstance,
  savedKeys: string[] = [],
) {
  XMPUtils!.appendProperties(disk, memory, XMPConst!.APPEND_ALL_PROPERTIES);
  for (let i = 0; i < savedKeys.length; i++) {
    const raw = readRaw(disk, savedKeys[i]);
    if (raw === null) memory.deleteProperty(HIDDEN_NAMESPACE, savedKeys[i]);
    else memory.setProperty(HIDDEN_NAMESPACE, savedKeys[i], raw);
  }
}

// Native Illustrator saves write XMPString wholesale. Artwork-save consent
// must not overwrite newer saved settings with the open-time memory packet.
// This only reads disk and prepares memory; it never puts XMP or UI drafts.
export function prepareOriginalMetadataForSave(
  doc: Document,
  expectedRevision?: string,
) {
  let file: XMPFileInstance | null = null;
  const keys = ["ai-settings", "css-settings", "version", "lastSaved"];
  try {
    file = new XMPFile(
      doc.fullName.fsName,
      XMPConst!.FILE_UNKNOWN,
      XMPConst!.OPEN_FOR_READ,
    );
    registerHiddenNamespace();
    const disk = file.getXMP();
    const revision = JSON.stringify(rawForKeys(disk, keys));
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      throw namedError(
        DOCUMENT_CHANGED_ERROR,
        "Saved settings changed before the original save. Nothing was saved; refresh settings before retrying.",
      );
    }
    const original = String(doc.XMPString || "");
    const memory = new XMPMeta!(original || disk.serialize());
    mergeDiskProperties(
      disk,
      memory,
      keys.concat(["ai2svelte-export-manifest", "text-translations"]),
    );
    const packet = memory.serialize();
    try {
      doc.XMPString = packet;
      if (String(doc.XMPString) !== packet)
        throw new Error(
          "The original's metadata mirror could not be verified.",
        );
    } catch (error) {
      // No native save follows a failed preparation.
      try {
        doc.XMPString = original;
      } catch (restoreError) {
        throw new Error(
          "Metadata preparation and memory recovery failed. Inspect the original before saving.",
        );
      }
      throw error;
    }
    return revision;
  } catch (error) {
    if ((error as { name?: string }).name === DOCUMENT_CHANGED_ERROR)
      throw error;
    throw namedError(
      SAVE_CONSENT_CANCELLED_ERROR,
      "Could not preserve saved metadata before the original save: " +
        errorText(error) +
        ". No native save was performed.",
    );
  } finally {
    closeQuietly(file);
  }
}

function memoryRaw(doc: Document, keys: string[]) {
  const packet = String(doc.XMPString || "");
  if (!packet) return null;
  return rawForKeys(new XMPMeta!(packet), keys);
}

// Puts the document's in-memory packet back and proves the hidden keys match.
function restoreMemory(
  doc: Document,
  packet: string,
  keys: string[],
  expected: Array<string | null>,
) {
  function matchesPacket() {
    return (
      new XMPMeta!(String(doc.XMPString || "")).serialize() ===
      new XMPMeta!(packet).serialize()
    );
  }
  try {
    try {
      doc.XMPString = packet;
    } catch (assignError) {
      // memory that never changed needs no restoring
      const untouched = memoryRaw(doc, keys);
      return !!untouched && sameRaw(untouched, expected) && matchesPacket();
    }
    const current = memoryRaw(doc, keys);
    return !!current && sameRaw(current, expected) && matchesPacket();
  } catch (error) {
    return false;
  }
}

export function storeHiddenDataBundle(
  values: Record<string, unknown>,
  expectedRevision?: string,
  doc = app.activeDocument,
  revisionKeys?: string[],
): HiddenDataTransaction {
  let xmpFile: XMPFileInstance | null = null;
  const keys = objectKeys(values);
  const revisionKeysToCheck = revisionKeys || keys;
  const verifyKeys = revisionKeysToCheck.slice(0);
  for (let i = 0; i < keys.length; i++) {
    let known = false;
    for (let j = 0; j < verifyKeys.length; j++) {
      if (verifyKeys[j] === keys[i]) known = true;
    }
    if (!known) verifyKeys.push(keys[i]);
  }
  let originalPacket = "";
  let originalDiskPacket = "";
  let rollbackPacket = "";
  let originalMemoryRaw: Array<string | null> = [];
  let preparedPacket = "";
  let diskBefore: Array<string | null> = [];
  let diskAfter: Array<string | null> = [];
  let diskMeta: XMPMetaInstance | null = null;
  try {
    if (ExternalObject.AdobeXMPScript === undefined) {
      ExternalObject.AdobeXMPScript = new ExternalObject("lib:AdobeXMPScript");
    }
    if (!String(doc.path)) {
      return {
        state: "unchanged",
        reason: "Save the Illustrator document before saving metadata.",
      };
    }
    xmpFile = new XMPFile(
      doc.fullName.fsName,
      XMPConst!.FILE_UNKNOWN,
      XMPConst!.OPEN_FOR_UPDATE,
    );
    diskMeta = xmpFile.getXMP();
    registerHiddenNamespace();
    diskBefore = rawForKeys(diskMeta, verifyKeys);
    const currentRevision = JSON.stringify(
      rawForKeys(diskMeta, revisionKeysToCheck),
    );
    if (
      expectedRevision !== undefined &&
      expectedRevision !== currentRevision
    ) {
      closeQuietly(xmpFile);
      return {
        state: "unchanged",
        revision: currentRevision,
        reason: "Saved settings changed externally. Refresh before retrying.",
      };
    }
    // Everything fallible is prepared before the first write.
    const diskPacket = diskMeta.serialize();
    originalDiskPacket = diskPacket;
    originalPacket = String(doc.XMPString || "");
    const memoryMeta = new XMPMeta!(originalPacket || diskPacket);
    const authoritativeKeys = [
      "ai-settings",
      "css-settings",
      "version",
      "lastSaved",
    ];
    for (let i = 0; i < verifyKeys.length; i++) {
      let known = false;
      for (let j = 0; j < authoritativeKeys.length; j++) {
        if (authoritativeKeys[j] === verifyKeys[i]) known = true;
      }
      if (!known) authoritativeKeys.push(verifyKeys[i]);
    }
    mergeDiskProperties(diskMeta, memoryMeta, authoritativeKeys);
    // The rollback target keeps the old tuple but also the disk-only metadata,
    // so a failed write can't make the next native save drop it.
    originalMemoryRaw = rawForKeys(memoryMeta, verifyKeys);
    rollbackPacket = memoryMeta.serialize();
    const serialized: Record<string, string> = {};
    for (let i = 0; i < keys.length; i++) {
      const text = JSON.stringify(values[keys[i]]);
      if (typeof text !== "string")
        throw new Error("Metadata values must be JSON serializable.");
      serialized[keys[i]] = text;
    }
    for (let i = 0; i < keys.length; i++) {
      memoryMeta.setProperty(HIDDEN_NAMESPACE, keys[i], serialized[keys[i]]);
      diskMeta.setProperty(HIDDEN_NAMESPACE, keys[i], serialized[keys[i]]);
    }
    diskAfter = rawForKeys(diskMeta, verifyKeys);
    preparedPacket = memoryMeta.serialize();
  } catch (e) {
    closeQuietly(xmpFile);
    $.writeln("Error preparing data: " + errorText(e));
    return { state: "unchanged", reason: errorText(e) };
  }

  const failures: string[] = [];
  let memoryTouched = false;
  try {
    memoryTouched = true;
    doc.XMPString = preparedPacket;
    const assigned = memoryRaw(doc, verifyKeys);
    if (!assigned || !sameRaw(assigned, diskAfter)) {
      throw new Error("The document's in-memory metadata was not updated.");
    }
  } catch (e) {
    closeQuietly(xmpFile);
    xmpFile = null;
    const restored =
      !memoryTouched ||
      restoreMemory(doc, rollbackPacket, verifyKeys, originalMemoryRaw);
    $.writeln("Error mirroring data: " + errorText(e));
    return {
      state: restored ? "unchanged" : "unknown",
      reason:
        errorText(e) +
        (restored
          ? ""
          : " The in-memory metadata could not be verified or restored."),
    };
  }

  try {
    xmpFile!.putXMP(diskMeta!);
    xmpFile!.closeFile(XMPConst!.CLOSE_UPDATE_SAFELY);
    xmpFile = null;
  } catch (e) {
    failures.push(errorText(e));
  }

  // Whatever the write reported, only the file itself says what is on disk.
  let verified: Array<string | null> | null = null;
  let verifiedRevision = "";
  try {
    const check = readHiddenDataBundle(verifyKeys, doc);
    verified = JSON.parse(check.revision) as Array<string | null>;
    verifiedRevision = JSON.stringify(
      verified.slice(0, revisionKeysToCheck.length),
    );
  } catch (e) {
    failures.push("Could not verify the saved metadata: " + errorText(e));
  }
  // A failed put can have staged data, and a failed safe close can have
  // committed it. Never fall back to plain close. If disk proves the attempt
  // committed, finish closing safely; otherwise replace any pending attempt
  // with the original complete disk packet and close that safely.
  let safelyClosed = xmpFile === null;
  if (xmpFile) {
    if (!verified || !sameRaw(verified, diskAfter)) {
      try {
        xmpFile.putXMP(new XMPMeta!(originalDiskPacket));
      } catch (e) {
        failures.push("Could not stage metadata recovery: " + errorText(e));
      }
    }
    try {
      xmpFile.closeFile(XMPConst!.CLOSE_UPDATE_SAFELY);
      safelyClosed = true;
    } catch (e) {
      failures.push(
        "Could not safely close or recover the metadata: " + errorText(e),
      );
    }
    try {
      const check = readHiddenDataBundle(verifyKeys, doc);
      verified = JSON.parse(check.revision) as Array<string | null>;
      verifiedRevision = JSON.stringify(
        verified.slice(0, revisionKeysToCheck.length),
      );
    } catch (e) {
      verified = null;
      failures.push("Could not verify recovery: " + errorText(e));
    }
    if (!safelyClosed) retainUnclosedFile(xmpFile);
  }
  if (safelyClosed && verified && sameRaw(verified, diskAfter)) {
    if (failures.length) $.writeln("Write reported: " + failures.join("; "));
    return { state: "committed", revision: verifiedRevision };
  }
  if (verified && sameRaw(verified, diskBefore)) {
    const restored = restoreMemory(
      doc,
      rollbackPacket,
      verifyKeys,
      originalMemoryRaw,
    );
    return {
      state: restored && safelyClosed ? "unchanged" : "unknown",
      revision: verifiedRevision,
      reason:
        (failures.join("; ") || "The metadata write did not take effect.") +
        (restored
          ? ""
          : " The in-memory metadata could not be restored; do not save the document in Illustrator before reloading settings."),
    };
  }
  if (!restoreMemory(doc, rollbackPacket, verifyKeys, originalMemoryRaw)) {
    failures.push(
      "The in-memory metadata could not be restored; inspect the document before saving it in Illustrator.",
    );
  }
  return {
    state: "unknown",
    reason:
      failures.join("; ") ||
      "The saved metadata no longer matches what was written.",
  };
}

export function storeHiddenData(
  key: string,
  value: unknown,
  doc = app.activeDocument,
) {
  const values: Record<string, unknown> = {};
  values[key] = value;
  return storeHiddenDataBundle(values, undefined, doc).state === "committed";
}

export function getHiddenData(
  key: string,
  strict = false,
  doc = app.activeDocument,
) {
  let raw: string | null = null;
  let xmpFile: XMPFileInstance | null = null;
  try {
    // Load AdobeXMPScript if not already loaded
    if (ExternalObject.AdobeXMPScript === undefined) {
      ExternalObject.AdobeXMPScript = new ExternalObject("lib:AdobeXMPScript");
    }

    const filePath = doc.fullName.fsName; // Full path to the .ai file

    // Open the file for reading
    xmpFile = new XMPFile(
      filePath,
      XMPConst!.FILE_UNKNOWN,
      XMPConst!.OPEN_FOR_READ,
    );
    const xmpMeta = xmpFile.getXMP();

    const namespace = "reuters-graphics";
    const prefix = "ai2svelte-companion";

    // Register namespace if needed
    if (!XMPMeta!.getNamespacePrefix(namespace)) {
      XMPMeta!.registerNamespace(namespace, prefix);
    }

    // Check and retrieve the property
    if (xmpMeta && xmpMeta.doesPropertyExist(namespace, key)) {
      raw = xmpMeta.getProperty(namespace, key).value;
    }
  } catch (e) {
    $.writeln("Error retrieving data: " + errorText(e));
    if (strict) throw e;
    return {};
  } finally {
    closeQuietly(xmpFile);
  }

  return parseStoredJson(raw);
}
