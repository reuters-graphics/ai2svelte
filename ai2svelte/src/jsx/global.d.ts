// eslint-disable-next-line no-var -- global declarations must use var
declare var JSON: {
  stringify(value: unknown): string;
  parse(text: string): object;
};

// types-for-adobe's XMPScript.d.ts omits XMPFile and several real XMPConst/
// XMPMeta members documented in Adobe's XMP Scripting Guide; fill the gaps.
interface XMPConstConstructor {
  UNKNOWN: string;
  OPEN_FOR_READ: string;
  OPEN_FOR_UPDATE: string;
  CLOSE_UPDATE_SAFELY: string;
  ITERATOR_JUST_LEAF_NODES: string;
}

interface XMPIteratorInstance {
  next(): XMPProperty | null;
}

interface XMPMetaInstance {
  iterator(options?: string): XMPIteratorInstance;
}

interface XMPMetaConstructor {
  registerNamespace(namespace: string, prefix: string): string;
}

interface XMPFileInstance {
  getXMP(): XMPMetaInstance;
  putXMP(meta: XMPMetaInstance): void;
  closeFile(closeFlags?: string): void;
}

interface XMPFileConstructor {
  new (path: string, format: string, openFlags: string): XMPFileInstance;
}

declare const XMPFile: XMPFileConstructor;
