import { vi } from "vitest";

// An in-memory stand-in for Illustrator's XMP stack. It mirrors the pieces of
// the real behavior the settings transaction depends on: XMPFile stages
// putXMP and commits on either plain or safe close; doc.XMPString is the
// packet Illustrator writes back on its next native save.
export const NS = "reuters-graphics";
export const OTHER_NS = "http://ns.example.com/other/";

type XMPValue = string | { [key: string]: unknown } | unknown[];
type Props = Record<string, XMPValue>;
const key = (ns: string, name: string) => `${ns}|${name}`;
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export const XMP_FLAGS = {
  FILE_UNKNOWN: 538976288,
  OPEN_FOR_READ: 1,
  OPEN_FOR_UPDATE: 2,
  CLOSE_UPDATE_SAFELY: 1,
  ITERATOR_JUST_LEAFNODES: 0x200,
  APPEND_ALL_PROPERTIES: 1,
  APPEND_REPLACE_OLD_VALUES: 2,
};

export class FakeMeta {
  static getNamespacePrefix() {
    return "ai2svelte-companion";
  }
  static registerNamespace(_ns: string, prefix: string) {
    return prefix;
  }
  static serializeFault = false;
  props: Props;
  constructor(packet = "") {
    this.props = packet ? JSON.parse(packet) : {};
  }
  doesPropertyExist(ns: string, name: string) {
    return Object.prototype.hasOwnProperty.call(this.props, key(ns, name));
  }
  getProperty(ns: string, name: string) {
    return { value: this.props[key(ns, name)] as string };
  }
  setProperty(ns: string, name: string, value: string) {
    if (!name) throw new Error("XMP Exception: Empty property name");
    if (FakeAdobe.current?.faults.setProperty === name)
      throw new Error("setProperty failed");
    this.props[key(ns, name)] = value;
    return true;
  }
  deleteProperty(ns: string, name: string) {
    delete this.props[key(ns, name)];
    return true;
  }
  serialize() {
    if (FakeAdobe.current?.faults.serialize)
      throw new Error("serialize failed");
    return JSON.stringify(this.props);
  }
  iterator(options = 0, schemaNS?: string, propName?: string) {
    const nodes: Array<{ namespace: string; path: string; value: unknown }> =
      [];
    const leavesOnly = !!(options & XMP_FLAGS.ITERATOR_JUST_LEAFNODES);
    const namespaces = new Set<string>();
    function walk(namespace: string, path: string, value: unknown) {
      const composite = value !== null && typeof value === "object";
      if (!composite || !leavesOnly)
        nodes.push({ namespace, path, value: composite ? "" : value });
      if (Array.isArray(value)) {
        value.forEach((item, index) =>
          walk(namespace, `${path}[${index + 1}]`, item),
        );
      } else if (composite) {
        for (const field of Object.keys(value)) {
          walk(
            namespace,
            `${path}/${field}`,
            (value as Record<string, unknown>)[field],
          );
        }
      }
    }
    for (const k of Object.keys(this.props)) {
      const [namespace, path] = k.split("|");
      if (schemaNS && schemaNS !== namespace) continue;
      if (propName && propName !== path) continue;
      if (!leavesOnly && !namespaces.has(namespace) && !propName) {
        nodes.push({ namespace, path: "", value: "" });
        namespaces.add(namespace);
      }
      walk(namespace, path, this.props[k]);
    }
    let i = 0;
    return { next: () => nodes[i++] || null };
  }
}

export const FakeUtils = {
  appendProperties(source: FakeMeta, destination: FakeMeta, options = 0) {
    function append(from: XMPValue, to: XMPValue): XMPValue {
      if (options & XMP_FLAGS.APPEND_REPLACE_OLD_VALUES) return copy(from);
      if (Array.isArray(from) && Array.isArray(to)) {
        const result = copy(to);
        for (const value of from) {
          if (
            !result.some(
              (existing) => JSON.stringify(existing) === JSON.stringify(value),
            )
          )
            result.push(copy(value));
        }
        return result;
      }
      if (
        typeof from === "object" &&
        typeof to === "object" &&
        !Array.isArray(from) &&
        !Array.isArray(to)
      ) {
        const result = copy(to) as Record<string, unknown>;
        for (const name of Object.keys(from)) {
          result[name] =
            name in result
              ? append(from[name] as XMPValue, result[name] as XMPValue)
              : copy(from[name]);
        }
        return result;
      }
      return copy(to);
    }
    for (const name of Object.keys(source.props)) {
      // CreatorTool is an internal property in the Adobe XMP namespace.
      if (
        name === "http://ns.adobe.com/xap/1.0/|CreatorTool" &&
        !(options & XMP_FLAGS.APPEND_ALL_PROPERTIES)
      )
        continue;
      destination.props[name] =
        name in destination.props
          ? append(source.props[name], destination.props[name])
          : copy(source.props[name]);
    }
  },
};

export type Faults = {
  open?: boolean;
  getXMP?: boolean;
  serialize?: boolean;
  setProperty?: string;
  put?: boolean; // putXMP throws, nothing staged
  putAfterStage?: boolean; // put stages, then throws
  putRecovery?: boolean; // subsequent put attempts fail
  closeBeforeCommit?: boolean; // closeFile throws, nothing committed
  closeBeforeCommitOnce?: boolean;
  closeAfterCommit?: boolean; // commits, then throws
  readbackAfterWrite?: boolean; // every read open fails once a write happened
  memorySetter?: "throw" | "ignore";
  restoreFails?: boolean; // memory can't be assigned after the first write
};

export class FakeAdobe {
  static current: FakeAdobe | null = null;
  disk: Props = {};
  faults: Faults = {};
  putCount = 0;
  commits = 0;
  wrote = false;
  memoryWrites = 0;
  closeFlags: Array<number | undefined> = [];
  stagedCloseFlags: Array<number | undefined> = [];
  doc: Record<string, unknown>;
  private memory = "";

  constructor(initial: Props, path = "/project/map.ai") {
    this.disk = { ...initial };
    this.memory = JSON.stringify(initial);
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    this.doc = {
      path: path.replace(/\/[^/]*$/, ""),
      name: path.replace(/^.*\//, ""),
      fullName: { fsName: path },
      saved: true,
      get XMPString() {
        return self.memory;
      },
      set XMPString(value: string) {
        self.memoryWrites++;
        if (self.faults.memorySetter === "throw")
          throw new Error("XMPString assignment failed");
        if (self.faults.memorySetter === "ignore") return;
        if (self.faults.restoreFails && self.memoryWrites > 1)
          throw new Error("restore failed");
        self.memory = value;
      },
    };
  }

  // what Illustrator's own save writes: the in-memory packet, wholesale
  nativeSave() {
    this.disk = new FakeMeta(this.memory).props;
  }

  install() {
    FakeAdobe.current = this;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const adobe = this;
    class FakeFile {
      meta: FakeMeta;
      staged: FakeMeta | null = null;
      constructor(_path: string, _fmt: unknown, mode: number) {
        if (typeof _fmt !== "number" || typeof mode !== "number")
          throw new Error(
            "XMPFile requires documented numeric format and open flags",
          );
        if (adobe.faults.open) throw new Error("open failed");
        if (
          mode === XMP_FLAGS.OPEN_FOR_READ &&
          adobe.faults.readbackAfterWrite &&
          adobe.wrote
        )
          throw new Error("read-back failed");
        this.meta = new FakeMeta(JSON.stringify(adobe.disk));
      }
      getXMP() {
        if (adobe.faults.getXMP) throw new Error("getXMP failed");
        return this.meta;
      }
      putXMP(meta: FakeMeta) {
        adobe.putCount++;
        adobe.wrote = true;
        if (
          adobe.faults.put ||
          (adobe.faults.putRecovery && adobe.putCount > 1)
        )
          throw new Error("put failed");
        this.staged = new FakeMeta(meta.serialize());
        if (adobe.faults.putAfterStage)
          throw new Error("put failed after stage");
      }
      closeFile(flag?: number) {
        adobe.closeFlags.push(flag);
        if (!this.staged) return;
        adobe.stagedCloseFlags.push(flag);
        if (
          flag === XMP_FLAGS.CLOSE_UPDATE_SAFELY &&
          (adobe.faults.closeBeforeCommit || adobe.faults.closeBeforeCommitOnce)
        ) {
          adobe.faults.closeBeforeCommitOnce = false;
          throw new Error("close failed");
        }
        adobe.disk = copy(this.staged.props);
        adobe.commits++;
        this.staged = null;
        if (
          flag === XMP_FLAGS.CLOSE_UPDATE_SAFELY &&
          adobe.faults.closeAfterCommit
        )
          throw new Error("close failed after commit");
      }
    }
    vi.stubGlobal(
      "ExternalObject",
      class {
        static AdobeXMPScript: unknown;
      },
    );
    vi.stubGlobal("XMPMeta", FakeMeta);
    vi.stubGlobal("XMPUtils", FakeUtils);
    vi.stubGlobal("XMPConst", {
      ...XMP_FLAGS,
    });
    vi.stubGlobal("XMPFile", FakeFile);
    vi.stubGlobal("$", { writeln: vi.fn(), global: {} });
    vi.stubGlobal("app", { activeDocument: this.doc, documents: [this.doc] });
    return this;
  }
}

export const hidden = (name: string, value: unknown) => ({
  [key(NS, name)]: JSON.stringify(value),
});
export const hiddenOf = (props: Props, name: string) => {
  const raw = props[key(NS, name)];
  return raw === undefined ? undefined : JSON.parse(raw as string);
};
export const otherOf = (props: Props, name: string) =>
  props[key(OTHER_NS, name)];
export const otherProp = (name: string, value: XMPValue) => ({
  [key(OTHER_NS, name)]: value,
});
