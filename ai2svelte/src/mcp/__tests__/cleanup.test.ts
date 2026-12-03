import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// outside CEP lib/cep/node exports empty objects; the MCP build swaps in Node
vi.mock("../../js/lib/cep/node", async () => ({
  fs: await import("node:fs"),
  path: await import("node:path"),
  zlib: await import("node:zlib"),
}));
vi.mock("../userData", () => ({ readFile: () => null, writeFile: () => {} }));

import type { Run } from "../ai2svelte";
import {
  cleanupUnused,
  findCandidates,
  parseChoice,
  type Confirm,
} from "../cleanup";

let root: string;
let docPath: string;
const rel = {
  svelte: "../src/lib/ai2svelte/chart.svelte",
  a: "../src/statics/images/graphics/a.webp",
  oldWebp: "../src/statics/images/graphics/old.webp",
  oldPng: "../src/statics/images/graphics/old.png",
  notes: "../src/statics/images/graphics/notes.txt",
  link: "../src/statics/images/graphics/link.png",
  gone: "../src/statics/images/graphics/gone.png",
};
const abs = (r: string) => path.resolve(path.dirname(docPath), r);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(process.cwd(), ".cleanup-test-"));
  docPath = path.join(root, "project-files", "doc.ai");
  const images = path.join(root, "src/statics/images/graphics");
  fs.mkdirSync(path.dirname(docPath), { recursive: true });
  fs.mkdirSync(path.join(root, "src/lib/ai2svelte"), { recursive: true });
  fs.mkdirSync(images, { recursive: true });
  fs.writeFileSync(docPath, "ai");
  fs.writeFileSync(
    abs(rel.svelte),
    '<img src="{assetsPath}/images/graphics/a.webp" />',
  );
  for (const f of [rel.a, rel.oldWebp, rel.oldPng, rel.notes])
    fs.writeFileSync(abs(f), "x".repeat(2048));
  fs.writeFileSync(path.join(root, "secret.png"), "secret");
  fs.symlinkSync(path.join(root, "secret.png"), abs(rel.link));
});

afterEach(() => {
  fs.chmodSync(path.join(root, "src/statics/images/graphics"), 0o755);
  fs.rmSync(root, { recursive: true, force: true });
});

const manifest = (over: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  files: [
    rel.svelte,
    rel.a,
    rel.oldWebp,
    rel.oldPng,
    rel.notes,
    rel.link,
    rel.gone,
  ],
  lastRunFiles: [rel.svelte, rel.a],
  ...over,
});

function fakeIllustrator(
  opts: { manifest?: unknown; identity?: () => string } = {},
) {
  const saved: unknown[] = [];
  const run: Run = async (body) => {
    if (body.includes("A.setExportManifest(")) {
      saved.push(
        JSON.parse(body.slice(body.indexOf(", {") + 2, body.lastIndexOf(");"))),
      );
      return true;
    }
    return {
      name: "doc.ai",
      saved: true,
      identity: opts.identity?.() ?? "id-1",
      path: docPath,
      translations: {},
      aiSettings: {},
      css: {},
      sessionIdentity: "session-1",
      revision: "[null,null,null,null]",
      manifest: opts.manifest ?? manifest(),
    };
  };
  return { run, saved };
}

describe("findCandidates", () => {
  it("offers only unreferenced image files that exist as plain files", () => {
    const { candidates } = findCandidates(manifest(), docPath);
    expect(candidates.map((c) => c.file).sort()).toEqual(
      [rel.oldPng, rel.oldWebp].sort(),
    );
    expect(candidates.find((c) => c.file === rel.oldPng)?.bytes).toBe(2048);
  });

  it("never offers the referenced file, a component, the document, a non-image, a symlink or a missing file", () => {
    const files = findCandidates(manifest(), docPath).candidates.map(
      (c) => c.file,
    );
    for (const not of [rel.a, rel.svelte, rel.notes, rel.link, rel.gone])
      expect(files).not.toContain(not);
    const sneaky = findCandidates(
      manifest({
        files: [
          ...manifest().files,
          "../project-files/doc.ai",
          "../secret.png",
        ],
      }),
      docPath,
    ).candidates.map((c) => c.file);
    expect(sneaky).not.toContain("../project-files/doc.ai");
    // an image outside the output folders is still only offered, never taken
    expect(sneaky).toContain("../secret.png");
  });

  it("keeps images that another tracked component still uses", () => {
    fs.writeFileSync(
      abs("../src/lib/ai2svelte/older.svelte"),
      '<img src="/images/graphics/old.webp" />',
    );
    const { candidates } = findCandidates(
      manifest({
        files: [...manifest().files, "../src/lib/ai2svelte/older.svelte"],
      }),
      docPath,
    );
    expect(candidates.map((c) => c.file)).toEqual([rel.oldPng]);
  });

  it("has nothing to compare against until an export is recorded", () => {
    const result = findCandidates(
      manifest({ lastRunFiles: undefined }),
      docPath,
    );
    expect(result.candidates).toEqual([]);
    expect(result.note).toMatch(/Export first/);
  });

  it("refuses an export history it can't read", () => {
    expect(() => findCandidates({ schemaVersion: 9 }, docPath)).toThrow(
      /invalid/,
    );
  });
});

describe("cleanupUnused", () => {
  const choose = (files: string[]): Confirm => vi.fn(async () => files);

  it("dryRun lists files and never asks or deletes", async () => {
    const confirm = vi.fn();
    const { run, saved } = fakeIllustrator();
    const result = await cleanupUnused(run, { dryRun: true, confirm });
    expect(confirm).not.toHaveBeenCalled();
    expect(result.candidates.map((c) => c.file).sort()).toEqual(
      [rel.oldPng, rel.oldWebp].sort(),
    );
    expect(result.deleted).toEqual([]);
    expect(saved).toEqual([]);
    expect(fs.existsSync(abs(rel.oldPng))).toBe(true);
  });

  it("deletes exactly what the user selected, and updates the export history", async () => {
    const confirm = choose([rel.oldPng]);
    const { run, saved } = fakeIllustrator();
    const result = await cleanupUnused(run, { confirm });
    expect(confirm).toHaveBeenCalledWith(
      expect.arrayContaining([rel.oldPng, rel.oldWebp]),
      { document: "doc.ai" },
      undefined,
    );
    expect(result.deleted).toEqual([rel.oldPng]);
    expect(result.kept).toBe(1);
    expect(fs.existsSync(abs(rel.oldPng))).toBe(false);
    expect(fs.existsSync(abs(rel.oldWebp))).toBe(true);
    expect(saved).toHaveLength(1);
    expect((saved[0] as { files: string[] }).files).not.toContain(rel.oldPng);
    expect((saved[0] as { files: string[] }).files).toContain(rel.oldWebp);
  });

  it("deletes nothing when the user cancels, selects nothing, or can't be asked", async () => {
    for (const confirm of [vi.fn(async () => null), choose([])]) {
      const { run, saved } = fakeIllustrator();
      const result = await cleanupUnused(run, { confirm });
      expect(result.deleted).toEqual([]);
      expect(saved).toEqual([]);
    }
    const { run } = fakeIllustrator();
    const result = await cleanupUnused(run, { confirm: undefined });
    expect(result.deleted).toEqual([]);
    expect(result.note).toMatch(/can't show the confirmation dialog/);
    for (const f of [rel.oldPng, rel.oldWebp])
      expect(fs.existsSync(abs(f))).toBe(true);
  });

  it("ignores anything selected that wasn't offered", async () => {
    const { run } = fakeIllustrator();
    const result = await cleanupUnused(run, {
      confirm: choose([
        rel.a,
        rel.svelte,
        rel.notes,
        rel.link,
        "../project-files/doc.ai",
        "../../../../etc/passwd",
        "/etc/hosts",
      ]),
    });
    expect(result.deleted).toEqual([]);
    for (const f of [
      rel.a,
      rel.svelte,
      rel.notes,
      rel.link,
      "../project-files/doc.ai",
    ])
      expect(fs.existsSync(abs(f))).toBe(true);
    expect(fs.existsSync(path.join(root, "secret.png"))).toBe(true);
  });

  it("re-checks after the dialog: a file that became used in the meantime is kept", async () => {
    const { run } = fakeIllustrator();
    const result = await cleanupUnused(run, {
      confirm: async () => {
        fs.writeFileSync(
          abs(rel.svelte),
          '<img src="/images/graphics/old.png" />',
        );
        return [rel.oldPng, rel.oldWebp];
      },
    });
    expect(result.deleted).toEqual([rel.oldWebp]);
    expect(fs.existsSync(abs(rel.oldPng))).toBe(true);
  });

  it("deletes nothing if the document changed while the dialog was open", async () => {
    let identity = "id-1";
    const { run, saved } = fakeIllustrator({ identity: () => identity });
    await expect(
      cleanupUnused(run, {
        confirm: async () => {
          identity = "id-2";
          return [rel.oldPng];
        },
      }),
    ).rejects.toThrow(/document changed/);
    expect(fs.existsSync(abs(rel.oldPng))).toBe(true);
    expect(saved).toEqual([]);
  });

  it("deletes nothing if the request was cancelled, even if files were selected", async () => {
    const controller = new AbortController();
    const { run } = fakeIllustrator();
    const result = await cleanupUnused(run, {
      signal: controller.signal,
      confirm: async () => {
        controller.abort();
        return [rel.oldPng, rel.oldWebp];
      },
    });
    expect(result.deleted).toEqual([]);
    expect(fs.existsSync(abs(rel.oldPng))).toBe(true);
  });

  it("waits for the user outside the Illustrator queue", async () => {
    let inside = 0;
    const exclusive = async <T>(fn: () => Promise<T>) => {
      inside++;
      try {
        return await fn();
      } finally {
        inside--;
      }
    };
    const { run } = fakeIllustrator();
    let insideWhileAsking = -1;
    await cleanupUnused(run, {
      exclusive,
      confirm: async () => {
        insideWhileAsking = inside;
        return [];
      },
    });
    expect(insideWhileAsking).toBe(0);
  });

  it("reports a file it couldn't delete and keeps it in the history", async () => {
    const dir = path.dirname(abs(rel.oldPng));
    fs.chmodSync(dir, 0o555);
    try {
      const { run, saved } = fakeIllustrator();
      const result = await cleanupUnused(run, {
        confirm: choose([rel.oldPng]),
      });
      if (fs.existsSync(abs(rel.oldPng))) {
        expect(result.deleted).toEqual([]);
        expect(result.failed?.[0].file).toBe(rel.oldPng);
        expect(saved).toEqual([]);
      }
    } finally {
      fs.chmodSync(dir, 0o755);
    }
  });

  it("refuses a document that isn't saved as .ai", async () => {
    const run: Run = async () => ({
      name: "Untitled-1",
      identity: "",
      path: "",
      sessionIdentity: "session-1",
      revision: "[null,null,null,null]",
      aiSettings: {},
      css: {},
      manifest: {},
    });
    await expect(cleanupUnused(run, { dryRun: true })).rejects.toThrow(
      /isn't saved as an Illustrator/,
    );
  });
});

describe("parseChoice", () => {
  it("reads the dialog's answer", () => {
    expect(parseChoice("CANCELLED\n")).toBeNull();
    expect(parseChoice("")).toEqual([]);
    expect(parseChoice("a/b.png\n../c d.webp\n")).toEqual([
      "a/b.png",
      "../c d.webp",
    ]);
  });
});
