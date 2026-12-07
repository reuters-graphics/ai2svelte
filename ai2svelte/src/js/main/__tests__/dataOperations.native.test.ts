import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeAdobe,
  FakeMeta,
  FakeUtils,
  XMP_FLAGS,
  NS,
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
    ["safe close fails once before commit", { closeBeforeCommitOnce: true }],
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

  it("both plain and safe close commit staged updates in the SDK fake", () => {
    for (const flags of [undefined, 0, XMP_FLAGS.CLOSE_UPDATE_SAFELY]) {
      const File = (
        globalThis as unknown as {
          XMPFile: new (
            path: string,
            format: number,
            flags: number,
          ) => {
            putXMP(meta: FakeMeta): void;
            closeFile(flags?: number): void;
          };
        }
      ).XMPFile;
      const handle = new File(
        "virtual",
        XMP_FLAGS.FILE_UNKNOWN,
        XMP_FLAGS.OPEN_FOR_UPDATE,
      );
      handle.putXMP(
        new FakeMeta(JSON.stringify(hidden("probe", flags ?? "plain"))),
      );
      handle.closeFile(flags);
      expect(hiddenOf(adobe.disk, "probe")).toBe(flags ?? "plain");
    }
  });

  it("uses actual flag spelling and excludes empty schema-root paths from leaf iteration", () => {
    const meta = new FakeMeta(JSON.stringify(otherProp("test", "value")));
    expect(meta.iterator().next()?.path).toBe("");
    expect(meta.iterator(XMP_FLAGS.ITERATOR_JUST_LEAFNODES).next()?.path).toBe(
      "test",
    );
    expect(() => meta.setProperty(NS, "", "bad")).toThrow(
      "Empty property name",
    );
    expect(
      (globalThis as unknown as { XMPConst: Record<string, unknown> }).XMPConst
        .ITERATOR_JUST_LEAF_NODES,
    ).toBeUndefined();
  });

  it("a plain close would flush a staged packet after a safe-close failure, not discard it", () => {
    const File = (
      globalThis as unknown as {
        XMPFile: new (
          path: string,
          format: number,
          flags: number,
        ) => {
          putXMP(meta: FakeMeta): void;
          closeFile(flags?: number): void;
        };
      }
    ).XMPFile;
    const handle = new File(
      "virtual",
      XMP_FLAGS.FILE_UNKNOWN,
      XMP_FLAGS.OPEN_FOR_UPDATE,
    );
    handle.putXMP(
      new FakeMeta(JSON.stringify(hidden("probe", "staged-attempt"))),
    );
    adobe.faults.closeBeforeCommit = true;
    expect(() => handle.closeFile(XMP_FLAGS.CLOSE_UPDATE_SAFELY)).toThrow(
      "close failed",
    );
    handle.closeFile();
    expect(hiddenOf(adobe.disk, "probe")).toBe("staged-attempt");
  });

  it("appends internal properties and complete arrays, structs and qualifiers with memory priority", () => {
    const internal = "http://ns.adobe.com/xap/1.0/|CreatorTool";
    const complex = {
      ...otherProp("array", ["disk-item"]),
      ...otherProp("structure", { field: "disk-field", shared: "disk" }),
      ...otherProp("qualified", { value: "label", qualifiers: { lang: "en" } }),
      [internal]: "disk-internal",
    };
    const memory = new FakeMeta(
      JSON.stringify({
        ...otherProp("structure", { shared: "pending" }),
        ...otherProp("array", ["memory-item"]),
        ...hidden("pending-unrelated", { pending: true }),
      }),
    );
    const disk = new FakeMeta(JSON.stringify(complex));
    operations.mergeDiskProperties(disk as never, memory as never);
    expect(memory.props[internal]).toBe("disk-internal");
    expect(otherOf(memory.props, "array")).toEqual([
      "memory-item",
      "disk-item",
    ]);
    expect(otherOf(memory.props, "structure")).toEqual({
      shared: "pending",
      field: "disk-field",
    });
    expect(otherOf(memory.props, "qualified")).toEqual({
      value: "label",
      qualifiers: { lang: "en" },
    });
    expect(hiddenOf(memory.props, "pending-unrelated")).toEqual({
      pending: true,
    });
    const replacement = new FakeMeta(
      JSON.stringify(otherProp("structure", { shared: "pending" })),
    );
    FakeUtils.appendProperties(
      disk,
      replacement,
      XMP_FLAGS.APPEND_ALL_PROPERTIES | XMP_FLAGS.APPEND_REPLACE_OLD_VALUES,
    );
    expect(otherOf(replacement.props, "structure")).toEqual({
      shared: "disk",
      field: "disk-field",
    });
  });

  it.each([
    ["success", {}],
    ["put throws before staging", { put: true }],
    ["put stages then throws", { putAfterStage: true }],
    ["safe close fails once", { closeBeforeCommitOnce: true }],
    ["safe close fails persistently", { closeBeforeCommit: true }],
    ["safe close commits then throws", { closeAfterCommit: true }],
  ])(
    "%s preserves complex disk metadata and pending unrelated memory through the next native save",
    (_name, faults) => {
      const memory = JSON.parse(String(adobe.doc.XMPString));
      const diskOnly = {
        ...otherProp("array", [
          "one",
          { value: "two", qualifiers: { lang: "fr" } },
        ]),
        ...otherProp("structure", { field: "disk-field" }),
        "http://ns.adobe.com/xap/1.0/|CreatorTool": "disk-internal",
      };
      adobe.disk = { ...adobe.disk, ...diskOnly };
      adobe.doc.XMPString = JSON.stringify({
        ...memory,
        ...otherProp("pending", { field: "memory-field" }),
        ...hidden("pending-unrelated", { pending: true }),
        ...hidden("ai-settings", { stale: true }),
      });
      adobe.faults = faults;
      const result = store();
      expect(
        adobe.stagedCloseFlags.every(
          (flag) => flag === XMP_FLAGS.CLOSE_UPDATE_SAFELY,
        ),
      ).toBe(true);
      adobe.faults = {};
      adobe.nativeSave();
      for (const name of Object.keys(diskOnly) as Array<keyof typeof diskOnly>)
        expect(adobe.disk[name]).toEqual(diskOnly[name]);
      expect(otherOf(adobe.disk, "pending")).toEqual({ field: "memory-field" });
      expect(hiddenOf(adobe.disk, "pending-unrelated")).toEqual({
        pending: true,
      });
      expect(hiddenOf(adobe.disk, "ai-settings")).toEqual(
        result.state === "committed" ? { fresh: true } : { old: true },
      );
      expect(hiddenOf(adobe.disk, "css-settings")).toEqual(
        result.state === "committed"
          ? TUPLE["css-settings"]
          : { styleText: ".old {}" },
      );
    },
  );

  it("persistent safe-close failure is unknown, never retried as an unsafe close, and restores memory", () => {
    adobe.faults = { closeBeforeCommit: true };
    const result = store();
    expect(result.state).toBe("unknown");
    expect(result.reason).toContain("safely close");
    expect(
      (globalThis as unknown as { $: { global: Record<string, unknown[]> } }).$
        .global.__ai2svelteUnclosedXmpFiles,
    ).toHaveLength(1);
    expect(adobe.stagedCloseFlags).toEqual([
      XMP_FLAGS.CLOSE_UPDATE_SAFELY,
      XMP_FLAGS.CLOSE_UPDATE_SAFELY,
    ]);
    adobe.faults = {};
    adobe.nativeSave();
    expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ old: true });
  });

  it("a put that staged then threw is safely recovered without a plain close", () => {
    adobe.faults = { putAfterStage: true };
    expect(store().state).toBe("unchanged");
    expect(adobe.stagedCloseFlags).toEqual([XMP_FLAGS.CLOSE_UPDATE_SAFELY]);
    adobe.faults = {};
    adobe.nativeSave();
    expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ old: true });
  });

  it("a failed rollback put can still be verified as committed after safe close", () => {
    adobe.faults = { putAfterStage: true, putRecovery: true };
    expect(store().state).toBe("committed");
    adobe.faults = {};
    adobe.nativeSave();
    expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ fresh: true });
  });

  it("unverifiable disk state does not leave attempted metadata for a later native save", () => {
    adobe.faults = { readbackAfterWrite: true };
    expect(store().state).toBe("unknown");
    adobe.faults = {};
    adobe.nativeSave();
    expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ old: true });
    expect(hiddenOf(adobe.disk, "css-settings")).toEqual({
      styleText: ".old {}",
    });
  });

  it("persistent put/close/read-back/rollback faults are unknown, with the update handle retained", () => {
    adobe.faults = {
      putAfterStage: true,
      putRecovery: true,
      closeBeforeCommit: true,
      readbackAfterWrite: true,
      restoreFails: true,
    };
    const result = store();
    expect(result.state).toBe("unknown");
    expect(result.reason).toContain("in-memory metadata could not be restored");
    expect(
      adobe.stagedCloseFlags.every(
        (flag) => flag === XMP_FLAGS.CLOSE_UPDATE_SAFELY,
      ),
    ).toBe(true);
    // Persistent memory/rollback failures are not claimed to be recovered.
    adobe.faults = {};
    adobe.nativeSave();
    const tuple = KEYS.map((key) => hiddenOf(adobe.disk, key));
    expect(tuple).toEqual(KEYS.map((key) => TUPLE[key as keyof typeof TUPLE]));
  });

  it("cannot certify unrelated metadata preservation when memory refuses the prepared packet", () => {
    adobe.disk = {
      ...adobe.disk,
      ...otherProp("disk-only-structure", { field: "value" }),
    };
    adobe.faults = { memorySetter: "throw" };
    const result = store();
    expect(result.state).toBe("unknown");
    expect(result.reason).toContain("could not be verified or restored");
    expect(adobe.putCount).toBe(0);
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
    adobe.disk = {
      ...adobe.disk,
      ...otherProp("disk-only", { array: ["kept"], qualifier: "kept" }),
    };
    adobe.doc.XMPString = JSON.stringify({
      ...JSON.parse(String(adobe.doc.XMPString)),
      ...hidden("pending-unrelated", { pending: true }),
      ...hidden("ai-settings", { stale: true }),
    });
    adobe.faults = { closeBeforeCommitOnce: true };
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
    expect(otherOf(adobe.disk, "disk-only")).toEqual({
      array: ["kept"],
      qualifier: "kept",
    });
    expect(hiddenOf(adobe.disk, "pending-unrelated")).toEqual({
      pending: true,
    });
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
    adobe.nativeSave();
    expect(otherOf(adobe.disk, "disk-only")).toEqual({
      array: ["kept"],
      qualifier: "kept",
    });
    expect(hiddenOf(adobe.disk, "pending-unrelated")).toEqual({
      pending: true,
    });
    expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ old: true });
  });

  it("fails closed on malformed stored JSON", () => {
    adobe.disk["reuters-graphics|ai-settings"] = "{";
    expect(() =>
      operations.readHiddenDataBundle(["ai-settings"], adobe.doc as never),
    ).toThrow();
  });
});
