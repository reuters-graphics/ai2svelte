import { vi } from "vitest";

// An in-memory stand-in for Illustrator's XMP stack. It mirrors the pieces of
// the real behavior the settings transaction depends on: XMPFile stages
// putXMP and commits on closeFile(CLOSE_UPDATE_SAFELY); doc.XMPString is the
// packet Illustrator writes back on its next native save.
export const NS = "reuters-graphics";
export const OTHER_NS = "http://ns.example.com/other/";

type Props = Record<string, string>;
const key = (ns: string, name: string) => `${ns}|${name}`;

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
    return { value: this.props[key(ns, name)] };
  }
  setProperty(ns: string, name: string, value: string) {
    if (FakeAdobe.current?.faults.setProperty === name)
      throw new Error("setProperty failed");
    this.props[key(ns, name)] = value;
    return true;
  }
  serialize() {
    if (FakeAdobe.current?.faults.serialize)
      throw new Error("serialize failed");
    return JSON.stringify(this.props);
  }
  iterator() {
    const nodes = Object.keys(this.props).map((k) => {
      const [namespace, path] = k.split("|");
      return { namespace, path, value: this.props[k] };
    });
    let i = 0;
    return { next: () => nodes[i++] || null };
  }
}

export type Faults = {
  open?: boolean;
  getXMP?: boolean;
  serialize?: boolean;
  setProperty?: string;
  put?: boolean; // putXMP throws, nothing staged
  closeBeforeCommit?: boolean; // closeFile throws, nothing committed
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
      constructor(_path: string, _fmt: unknown, mode: string) {
        if (adobe.faults.open) throw new Error("open failed");
        if (mode === "read" && adobe.faults.readbackAfterWrite && adobe.wrote)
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
        if (adobe.faults.put) throw new Error("put failed");
        this.staged = meta;
      }
      closeFile(flag?: string) {
        if (!this.staged || flag !== "close") return;
        if (adobe.faults.closeBeforeCommit) throw new Error("close failed");
        adobe.disk = { ...this.staged.props };
        adobe.commits++;
        this.staged = null;
        if (adobe.faults.closeAfterCommit)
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
    vi.stubGlobal("XMPConst", {
      UNKNOWN: "unknown",
      OPEN_FOR_READ: "read",
      OPEN_FOR_UPDATE: "update",
      CLOSE_UPDATE_SAFELY: "close",
      ITERATOR_JUST_LEAF_NODES: "leaf",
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
  return raw === undefined ? undefined : JSON.parse(raw);
};
export const otherOf = (props: Props, name: string) =>
  props[key(OTHER_NS, name)];
export const otherProp = (name: string, value: string) => ({
  [key(OTHER_NS, name)]: value,
});
