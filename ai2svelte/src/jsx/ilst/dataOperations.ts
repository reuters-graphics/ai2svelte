import { parseStoredJson } from "../../shared/storedJson";

if (ExternalObject.AdobeXMPScript == undefined) {
  ExternalObject.AdobeXMPScript = new ExternalObject("lib:AdobeXMPScript");
}

// Close an XMP file without letting a failed close mask the original error.
function closeQuietly(f: XMPFileInstance | null) {
  if (!f) return;
  try {
    f.closeFile();
  } catch (e) {
    // already closed or never opened
  }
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
      XMPConst!.UNKNOWN,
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

export function storeHiddenDataBundle(
  values: Record<string, unknown>,
  expectedRevision?: string,
  doc = app.activeDocument,
  revisionKeys?: string[],
): HiddenDataTransaction {
  let xmpFile: XMPFileInstance | null = null;
  let originalMemoryPacket = "";
  let memoryChanged = false;
  let diskWriteStarted = false;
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
    const filePath = doc.fullName.fsName;
    xmpFile = new XMPFile(
      filePath,
      XMPConst!.UNKNOWN,
      XMPConst!.OPEN_FOR_UPDATE,
    );
    const diskMeta = xmpFile.getXMP();
    registerHiddenNamespace();
    const keys = objectKeys(values);
    const revisionKeysToCheck = revisionKeys || keys;
    const currentRaw: Array<string | null> = [];
    for (let i = 0; i < revisionKeysToCheck.length; i++)
      currentRaw.push(readRaw(diskMeta, revisionKeysToCheck[i]));
    const currentRevision = JSON.stringify(currentRaw);
    if (
      expectedRevision !== undefined &&
      expectedRevision !== currentRevision
    ) {
      return {
        state: "unchanged",
        revision: currentRevision,
        reason: "Saved settings changed externally. Refresh before retrying.",
      };
    }

    originalMemoryPacket = String(doc.XMPString || "");
    const memoryMeta =
      originalMemoryPacket && XMPMeta
        ? new XMPMeta(originalMemoryPacket)
        : XMPMeta
          ? new XMPMeta(diskMeta.serialize())
          : null;
    if (!memoryMeta) throw new Error("XMPScript metadata is unavailable.");
    for (let i = 0; i < keys.length; i++) {
      const serialized = JSON.stringify(values[keys[i]]);
      if (typeof serialized !== "string")
        throw new Error("Metadata values must be JSON serializable.");
      memoryMeta.setProperty(HIDDEN_NAMESPACE, keys[i], serialized);
      diskMeta.setProperty(HIDDEN_NAMESPACE, keys[i], serialized);
    }
    const preparedMemoryPacket = memoryMeta.serialize();
    doc.XMPString = preparedMemoryPacket;
    memoryChanged = true;
    diskWriteStarted = true;
    xmpFile.putXMP(diskMeta);
    xmpFile.closeFile(XMPConst!.CLOSE_UPDATE_SAFELY);
    xmpFile = null;
    const committed = readValues(diskMeta, revisionKeysToCheck);
    return { state: "committed", revision: committed.revision };
  } catch (e) {
    let restored = false;
    if (memoryChanged && !diskWriteStarted) {
      try {
        doc.XMPString = originalMemoryPacket;
        restored = true;
      } catch (restoreError) {
        restored = false;
      }
    }
    $.writeln("Error storing data: " + errorText(e));
    let writeState: "unknown" | "unchanged" = "unchanged";
    if (diskWriteStarted) writeState = "unknown";
    if (memoryChanged && !restored) writeState = "unknown";
    return {
      state: writeState,
      reason: errorText(e),
    };
  } finally {
    closeQuietly(xmpFile);
  }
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
    xmpFile = new XMPFile(filePath, XMPConst!.UNKNOWN, XMPConst!.OPEN_FOR_READ);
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
