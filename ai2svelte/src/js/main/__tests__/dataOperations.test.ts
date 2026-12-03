import { beforeEach, describe, expect, it, vi } from "vitest";

type Props = Record<string, string>;

class FakeMeta {
  static getNamespacePrefix(_namespace: string) {
    return "ai2svelte-companion";
  }

  static registerNamespace(_namespace: string, prefix: string) {
    return prefix;
  }

  props: Props;

  constructor(packet = "") {
    this.props = packet ? JSON.parse(packet) : {};
  }

  doesPropertyExist(_namespace: string, key: string) {
    return Object.prototype.hasOwnProperty.call(this.props, key);
  }

  getProperty(_namespace: string, key: string) {
    return { value: this.props[key] };
  }

  setProperty(_namespace: string, key: string, value: string) {
    this.props[key] = value;
    return true;
  }

  serialize() {
    return JSON.stringify(this.props);
  }
}

let diskPacket = "";
let failAt: "get" | "put" | "close" | null = null;
let putCount = 0;

class FakeFile {
  meta: FakeMeta;

  constructor() {
    this.meta = new FakeMeta(diskPacket);
    if (failAt === "get") throw new Error("read failed");
  }

  getXMP() {
    if (failAt === "get") throw new Error("read failed");
    return this.meta;
  }

  putXMP(meta: FakeMeta) {
    putCount++;
    if (failAt === "put") throw new Error("write uncertain");
    diskPacket = meta.serialize();
  }

  closeFile() {
    if (failAt === "close") throw new Error("close failed");
  }
}

describe("native XMP settings transactions", () => {
  let doc: { path: string; fullName: { fsName: string }; XMPString: string };
  let operations: typeof import("../../../jsx/ilst/dataOperations");

  beforeEach(async () => {
    vi.resetModules();
    failAt = null;
    putCount = 0;
    diskPacket = JSON.stringify({
      "custom:unrelated": "kept",
      "ai-settings": JSON.stringify({ old: true }),
      "css-settings": JSON.stringify({ styleText: ".old {}" }),
      version: JSON.stringify({ version: "1.0.9" }),
      lastSaved: JSON.stringify({ time: 1 }),
    });
    doc = {
      path: "/project",
      fullName: { fsName: "/project/map.ai" },
      XMPString: diskPacket,
    };
    vi.stubGlobal(
      "ExternalObject",
      class {
        static AdobeXMPScript: unknown;
        constructor(_name: string) {}
      },
    );
    vi.stubGlobal("XMPMeta", FakeMeta);
    vi.stubGlobal("XMPConst", {
      UNKNOWN: "unknown",
      OPEN_FOR_READ: "read",
      OPEN_FOR_UPDATE: "update",
      CLOSE_UPDATE_SAFELY: "close",
    });
    vi.stubGlobal("XMPFile", FakeFile);
    vi.stubGlobal("$", { writeln: vi.fn() });
    vi.stubGlobal("app", { activeDocument: doc, documents: [doc] });
    operations = await import("../../../jsx/ilst/dataOperations");
  });

  it("writes the metadata tuple atomically and preserves unrelated packet fields", () => {
    const keys = ["ai-settings", "css-settings", "version", "lastSaved"];
    const before = operations.readHiddenDataBundle(keys, doc);
    const result = operations.storeHiddenDataBundle(
      {
        "ai-settings": { fresh: true },
        "css-settings": { styleText: ".new {}" },
        version: { version: "1.0.10" },
        lastSaved: { time: 2 },
      },
      before.revision,
      doc,
      keys,
    );

    expect(result.state).toBe("committed");
    expect(putCount).toBe(1);
    expect(JSON.parse(diskPacket)["custom:unrelated"]).toBe("kept");
    expect(doc.XMPString).toBe(diskPacket);
    expect(
      operations.readHiddenDataBundle(keys, doc).values["ai-settings"],
    ).toEqual({ fresh: true });
  });

  it("rejects a stale revision before writing any property", () => {
    const result = operations.storeHiddenDataBundle(
      { "ai-settings": { fresh: true } },
      "stale",
      doc,
      ["ai-settings", "css-settings", "version", "lastSaved"],
    );
    expect(result.state).toBe("unchanged");
    expect(putCount).toBe(0);
    expect(JSON.parse(diskPacket)["ai-settings"]).toBe(
      JSON.stringify({ old: true }),
    );
  });

  it("keeps memory synchronized with the prepared packet when disk state is unknown", () => {
    failAt = "put";
    const result = operations.storeHiddenDataBundle(
      { "ai-settings": { attempted: true } },
      undefined,
      doc,
    );
    expect(result).toMatchObject({ state: "unknown" });
    expect(result.reason).toContain("write uncertain");
    expect(JSON.parse(doc.XMPString)["ai-settings"]).toBe(
      JSON.stringify({ attempted: true }),
    );
    expect(JSON.parse(diskPacket)["ai-settings"]).toBe(
      JSON.stringify({ old: true }),
    );
  });

  it("fails closed on malformed stored JSON", () => {
    const packet = JSON.parse(diskPacket);
    packet["ai-settings"] = "{";
    diskPacket = JSON.stringify(packet);
    expect(() =>
      operations.readHiddenDataBundle(["ai-settings"], doc),
    ).toThrow();
  });
});
