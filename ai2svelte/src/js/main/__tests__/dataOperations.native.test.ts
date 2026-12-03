import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeAdobe,
  hidden,
  hiddenOf,
  otherOf,
  otherProp,
} from "../../__tests__/helpers/fakeAdobe";

const KEYS = ["ai-settings", "css-settings", "version", "lastSaved"];
const TUPLE = {
  "ai-settings": { fresh: true },
  "css-settings": { styleText: ".new {}" },
  version: { version: "1.0.10" },
  lastSaved: { time: 2 },
};

describe("native XMP settings transactions (isolated fake XMP, not Illustrator)", () => {
  let adobe: FakeAdobe;
  let operations: typeof import("../../../jsx/ilst/dataOperations");
  const store = (values: Record<string, unknown> = TUPLE, rev?: string) =>
    operations.storeHiddenDataBundle(values, rev, adobe.doc as never, KEYS);
  const revision = () =>
    operations.readHiddenDataBundle(KEYS, adobe.doc as never).revision;

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllGlobals();
    adobe = new FakeAdobe({
      ...hidden("ai-settings", { old: true }),
      ...hidden("css-settings", { styleText: ".old {}" }),
      ...hidden("version", { version: "1.0.9" }),
      ...hidden("lastSaved", { time: 1 }),
      ...otherProp("unrelated", "kept"),
    }).install();
    operations = await import("../../../jsx/ilst/dataOperations");
  });

  const oldTuple = () =>
    KEYS.map((k) => hiddenOf(adobe.disk, k)).map((v) => JSON.stringify(v));

  it("commits the tuple with one staged put and keeps memory and disk identical", () => {
    const result = store(TUPLE, revision());
    expect(result.state).toBe("committed");
    expect(result.revision).toBe(revision());
    expect(adobe.putCount).toBe(1);
    expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ fresh: true });
    expect(otherOf(adobe.disk, "unrelated")).toBe("kept");
    adobe.nativeSave();
    expect(hiddenOf(adobe.disk, "css-settings")).toEqual({
      styleText: ".new {}",
    });
  });

  it("rejects a stale revision before any memory or disk write", () => {
    const result = store(TUPLE, "stale");
    expect(result.state).toBe("unchanged");
    expect(adobe.putCount).toBe(0);
    expect(adobe.memoryWrites).toBe(0);
  });

  it.each([
    ["open", { open: true }],
    ["get", { getXMP: true }],
    ["serialize", { serialize: true }],
    ["set-field", { setProperty: "version" }],
  ])("%s failure before any write leaves everything untouched", (_n, fault) => {
    const before = oldTuple();
    adobe.faults = fault;
    const result = store();
    expect(result.state).toBe("unchanged");
    expect(adobe.putCount).toBe(0);
    expect(adobe.memoryWrites).toBe(0);
    adobe.faults = {};
    adobe.nativeSave();
    expect(KEYS.map((k) => JSON.stringify(hiddenOf(adobe.disk, k)))).toEqual(
      before,
    );
  });

  it.each([
    ["put fails", { put: true }],
    ["close fails before commit", { closeBeforeCommit: true }],
  ])(
    "%s: unchanged, memory restored, the next native save keeps the old tuple",
    (_n, fault) => {
      adobe.faults = fault;
      const result = store();
      expect(result.state).toBe("unchanged");
      adobe.faults = {};
      adobe.nativeSave();
      expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ old: true });
      expect(hiddenOf(adobe.disk, "version")).toEqual({ version: "1.0.9" });
    },
  );

  it("close throwing after the file committed is verified as committed", () => {
    adobe.faults = { closeAfterCommit: true };
    const result = store();
    expect(result.state).toBe("committed");
    adobe.faults = {};
    adobe.nativeSave();
    expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ fresh: true });
  });

  it("reports unknown only when the result can't be read back", () => {
    adobe.faults = { closeAfterCommit: true, readbackAfterWrite: true };
    expect(store().state).toBe("unknown");
    const second = new FakeAdobe({ ...hidden("ai-settings", { old: true }) });
    second.install();
    second.faults = { put: true, readbackAfterWrite: true };
    expect(
      operations.storeHiddenDataBundle(
        TUPLE,
        undefined,
        second.doc as never,
        KEYS,
      ).state,
    ).toBe("unknown");
  });

  it.each([
    ["throws", "throw"],
    ["is silently ignored", "ignore"],
  ] as const)(
    "an in-memory assignment that %s writes nothing to disk",
    (_n, mode) => {
      adobe.faults = { memorySetter: mode };
      const result = store();
      expect(result.state).toBe("unchanged");
      expect(adobe.putCount).toBe(0);
      expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ old: true });
    },
  );

  it("is unknown (not success-shaped) when memory can't be restored after a failed put", () => {
    adobe.faults = { put: true, restoreFails: true };
    const result = store();
    expect(result.state).toBe("unknown");
    expect(result.reason).toMatch(/restore|Illustrator/i);
  });

  it("keeps disk-only and pending unrelated metadata across a successful write and the next native save", () => {
    // memory has a pending property the disk lacks; disk has one memory lacks
    adobe.disk = {
      ...adobe.disk,
      ...otherProp("disk-only", "from-disk"),
    };
    (adobe.doc as { XMPString: string }).XMPString = JSON.stringify({
      ...adobe.disk,
      ...otherProp("pending", "from-memory"),
    });
    (adobe.doc as { XMPString: string }).XMPString = (
      adobe.doc as { XMPString: string }
    ).XMPString.replace('"disk-only"', '"disk-only-x"');
    adobe.memoryWrites = 0;
    expect(store().state).toBe("committed");
    adobe.nativeSave();
    expect(otherOf(adobe.disk, "unrelated")).toBe("kept");
    expect(otherOf(adobe.disk, "disk-only")).toBe("from-disk");
    expect(otherOf(adobe.disk, "pending")).toBe("from-memory");
  });

  it("preserves unrelated metadata when the tuple write fails and Illustrator saves later", () => {
    adobe.disk = { ...adobe.disk, ...otherProp("disk-only", "from-disk") };
    adobe.faults = { put: true };
    expect(store().state).toBe("unchanged");
    adobe.faults = {};
    adobe.nativeSave();
    expect(otherOf(adobe.disk, "disk-only")).toBe("from-disk");
    expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ old: true });
  });

  it("general single-key writes (translations/manifest) get the same recovery", () => {
    adobe.faults = { closeBeforeCommit: true };
    expect(
      operations.storeHiddenData(
        "ai2svelte-export-manifest",
        { files: [] },
        adobe.doc as never,
      ),
    ).toBe(false);
    adobe.faults = {};
    adobe.nativeSave();
    expect(hiddenOf(adobe.disk, "ai2svelte-export-manifest")).toBeUndefined();
    expect(
      operations.storeHiddenData(
        "ai2svelte-export-manifest",
        { files: [] },
        adobe.doc as never,
      ),
    ).toBe(true);
    expect(hiddenOf(adobe.disk, "ai2svelte-export-manifest")).toEqual({
      files: [],
    });
  });

  it("fails closed on malformed stored JSON", () => {
    adobe.disk["reuters-graphics|ai-settings"] = "{";
    expect(() =>
      operations.readHiddenDataBundle(["ai-settings"], adobe.doc as never),
    ).toThrow();
  });
});
