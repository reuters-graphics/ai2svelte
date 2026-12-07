// eslint-disable-next-line no-var -- global declarations must use var
declare var JSON: {
  stringify(value: unknown): string;
  parse(text: string): object;
};

// types-for-adobe's XMPScript.d.ts omits XMPFile and several real XMPConst/
// XMPMeta members documented in Adobe's XMP Scripting Guide; fill the gaps.
interface XMPConstConstructor {
  FILE_UNKNOWN: number;
  OPEN_FOR_READ: number;
  OPEN_FOR_UPDATE: number;
  CLOSE_UPDATE_SAFELY: number;
  ITERATOR_JUST_LEAFNODES: number;
  APPEND_ALL_PROPERTIES: number;
  APPEND_REPLACE_OLD_VALUES: number;
}

interface XMPIteratorInstance {
  next(): XMPProperty | null;
}

interface XMPMetaInstance {
  iterator(
    options?: number,
    schemaNS?: string,
    propName?: string,
  ): XMPIteratorInstance;
}

interface XMPMetaConstructor {
  registerNamespace(namespace: string, prefix: string): string;
}

interface XMPFileInstance {
  getXMP(): XMPMetaInstance;
  putXMP(meta: XMPMetaInstance): void;
  closeFile(closeFlags?: number): void;
}

interface XMPFileConstructor {
  new (path: string, format: number, openFlags: number): XMPFileInstance;
}

declare const XMPFile: XMPFileConstructor;

interface XMPUtilsConstructor {
  appendProperties(
    source: XMPMetaInstance,
    destination: XMPMetaInstance,
    options?: number,
  ): void;
}
declare const XMPUtils: XMPUtilsConstructor | undefined;
