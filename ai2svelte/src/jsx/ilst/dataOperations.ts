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

// Priority when preparing the packet Illustrator will write on its next native
// save: our written keys, then every hidden-namespace property already on disk,
// then the document's pending in-memory properties (other namespaces win over
// disk), and finally disk-only simple properties from other namespaces, which
// would otherwise vanish on that save. Structured/array nodes absent from
// memory are not merged (they stay in the disk write).
function mergeDiskProperties(disk: XMPMetaInstance, memory: XMPMetaInstance) {
  const iterator = disk.iterator(XMPConst!.ITERATOR_JUST_LEAF_NODES);
  let node = iterator.next();
  while (node) {
    const path = String(node.path);
    const simple = path.indexOf("[") < 0 && path.indexOf("/") < 0;
    if (simple) {
      const ours = node.namespace === HIDDEN_NAMESPACE;
      if (ours || !memory.doesPropertyExist(node.namespace, path)) {
        memory.setProperty(node.namespace, path, String(node.value));
      }
    }
    node = iterator.next();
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
  try {
    try {
      doc.XMPString = packet;
    } catch (assignError) {
      // memory that never changed needs no restoring
      const untouched = memoryRaw(doc, keys);
      return !!untouched && sameRaw(untouched, expected);
    }
    const current = memoryRaw(doc, keys);
    return !!current && sameRaw(current, expected);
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
      XMPConst!.UNKNOWN,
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
    originalPacket = String(doc.XMPString || "");
    const memoryMeta = new XMPMeta!(originalPacket || diskPacket);
    mergeDiskProperties(diskMeta, memoryMeta);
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
  closeQuietly(xmpFile);
  xmpFile = null;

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
  if (verified && sameRaw(verified, diskAfter)) {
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
      state: restored ? "unchanged" : "unknown",
      revision: verifiedRevision,
      reason:
        (failures.join("; ") || "The metadata write did not take effect.") +
        (restored
          ? ""
          : " The in-memory metadata could not be restored; do not save the document in Illustrator before reloading settings."),
    };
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
