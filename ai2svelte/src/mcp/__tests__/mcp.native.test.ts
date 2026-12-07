import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeAdobe,
  hidden,
  hiddenOf,
} from "../../js/__tests__/helpers/fakeAdobe";
import { nativeRun } from "./nativeHost.native";

// outside CEP lib/cep/node exports empty objects; the MCP build swaps in Node
vi.mock("../../js/lib/cep/node", async () => ({
  fs: await import("node:fs"),
  path: await import("node:path"),
  zlib: await import("node:zlib"),
}));
const userFiles: Record<string, unknown> = {};
vi.mock("../userData", () => ({
  readFile: (name: string) => userFiles[name] ?? null,
  writeFile: (name: string, data: unknown) => (userFiles[name] = data),
}));

const main = vi.fn();
vi.mock("../../jsx/ilst/ai2svelte/ai2svelte", () => ({
  main: (...args: unknown[]) => main(...args),
  exportProgress: vi.fn(),
  finishExport: vi.fn(),
}));
vi.mock("../../jsx/ilst/fetchSelectors", () => ({}));
vi.mock("../../jsx/ilst/addSnippet", () => ({}));
vi.mock("../../jsx/ilst/updateSettings", () => ({}));
vi.mock("../../jsx/ilst/ilstUtils", () => ({}));
vi.mock("../../jsx/ilst/textPreview", () => ({
  assertNotTextPreview: () => undefined,
  previewSourceDocument: () => undefined,
  beginTextPreview: vi.fn(),
  endTextPreview: vi.fn(),
  getTextPreviewStatus: vi.fn(),
  savePreviewTranslations: vi.fn(),
}));

import { exportDocument } from "../ai2svelte";

const badPng = path.join(process.cwd(), ".ai2svelte-native-bad.png");
afterEach(() => fs.rmSync(badPng, { force: true }));

type AppDoc = Record<string, unknown>;
const ok = (over: Record<string, unknown> = {}) => ({
  outputFiles: [],
  errors: [],
  warnings: [],
  rasterJobs: [],
  ...over,
});

describe("exportDocument against the real native exports (fake Adobe)", () => {
  let adobe: FakeAdobe;
  let ilst: unknown;
  let run: ReturnType<typeof nativeRun>;
  const app = () =>
    (globalThis as unknown as { app: unknown }).app as {
      documents: AppDoc[];
      activeDocument: AppDoc;
    };
  const disk = (name: string) => hiddenOf(adobe.disk, name);

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllGlobals();
    main.mockReset();
    for (const k of Object.keys(userFiles)) delete userFiles[k];
    adobe = new FakeAdobe({
      ...hidden("ai-settings", { image_format: "png" }),
      ...hidden("css-settings", { styleText: "#a { color: red; }" }),
      ...hidden("version", { version: "1.0.10" }),
      ...hidden("lastSaved", { time: 1 }),
    }).install();
    ilst = await import("../../jsx/ilst/ilst");
    run = nativeRun(() => ilst);
  });
  afterEach(() => vi.unstubAllGlobals());

  const untouched = () => {
    expect(disk("ai-settings")).toEqual({ image_format: "png" });
    expect(disk("css-settings")).toEqual({ styleText: "#a { color: red; }" });
    expect(adobe.putCount).toBe(0);
  };

  it("exports and commits the whole metadata tuple through the real transaction", async () => {
    main.mockReturnValue(ok({ missingFontFamilies: ["Playfair"] }));
    const result = await exportDocument(run, {
      settings: { inline_svg: true },
    });

    expect(result.ok).toBe(true);
    expect(result.persistence).toMatchObject({ state: "committed" });
    expect(main.mock.calls[0][0].settings.show_completion_dialog_box).toBe(
      false,
    );
    expect(disk("ai-settings")).toEqual({
      image_format: "png",
      inline_svg: true,
    });
    expect(disk("css-settings")).toHaveProperty("styleText");
    expect(adobe.putCount).toBe(1);
    expect(userFiles["user-settings.json"]).toEqual({
      fontsConfig: { Playfair: "" },
    });
  });

  it("MCP's explicit Save As preserves newer saved metadata before the native save", async () => {
    const { readDocument } = await import("../ai2svelte");
    const save = vi.fn(() => {
      adobe.nativeSave();
      adobe.doc.saved = true;
    });
    adobe.doc.saveAs = save;
    adobe.doc.saved = false;
    adobe.disk = {
      ...adobe.disk,
      ...hidden("ai-settings", { external: true }),
    };
    vi.stubGlobal("IllustratorSaveOptions", class {});
    vi.stubGlobal(
      "File",
      class {
        constructor(public fsName: string) {}
      },
    );
    const result = await readDocument(
      run,
      path.join(process.cwd(), "virtual.ai"),
    );
    expect(save).toHaveBeenCalledOnce();
    expect(result.aiSettings).toEqual({ external: true });
    expect(disk("ai-settings")).toEqual({ external: true });
    expect(adobe.putCount).toBe(0);
  });

  it("refuses a dirty original (never authorizes the engine's own save)", async () => {
    adobe.doc.saved = false;
    main.mockReturnValue(ok());
    await expect(exportDocument(run)).rejects.toMatchObject({
      name: "SaveConsentRequiredError",
    });
    expect(main).not.toHaveBeenCalled();
    untouched();
  });

  it("refuses when the document became dirty after the read", async () => {
    main.mockReturnValue(ok());
    const dirty = nativeRun(() => ilst, {
      before: (body) => {
        if (body.includes("runAi2Svelte")) adobe.doc.saved = false;
      },
    });
    await expect(exportDocument(dirty)).rejects.toMatchObject({
      name: "SaveConsentRequiredError",
    });
    expect(main).not.toHaveBeenCalled();
  });

  it("keeps the saved tuple and reports a draft when another document is activated after the engine", async () => {
    const other = { ...adobe.doc, name: "other.ai" };
    app().documents = [adobe.doc, other];
    main.mockImplementation(() => {
      app().activeDocument = other;
      return ok({ missingFontFamilies: ["Playfair"] });
    });
    const result = await exportDocument(run);
    expect(result.ok).toBe(false);
    expect(result.persistence).toMatchObject({ state: "unchanged" });
    expect(result.warnings.join(" ")).toMatch(
      /older saved settings and styles were kept/,
    );
    untouched();
    expect(userFiles["user-settings.json"]).toBeUndefined();
  });

  it("does not confuse a reopened document at the same path with the original", async () => {
    main.mockImplementation(() => {
      const reopened = {
        ...adobe.doc,
        XMPString: String(adobe.doc.XMPString),
      };
      app().documents = [reopened];
      app().activeDocument = reopened;
      return ok();
    });
    const result = await exportDocument(run);
    expect(result.ok).toBe(false);
    expect(result.persistence).toMatchObject({ state: "unchanged" });
    untouched();
  });

  it("keeps the same session when the engine module is re-evaluated between host calls", async () => {
    main.mockReturnValue(ok());
    const reload = nativeRun(() => ilst, {
      before: async () => undefined,
    });
    let calls = 0;
    const reloading: typeof run = async (body, t) => {
      if (calls++ > 0) {
        vi.resetModules();
        ilst = await import("../../jsx/ilst/ilst");
      }
      return reload(body, t);
    };
    const result = await exportDocument(reloading);
    expect(result.persistence).toMatchObject({ state: "committed" });
  });

  it("persist:false writes no metadata and still ends successfully", async () => {
    main.mockReturnValue(ok({ missingFontFamilies: ["Lato"] }));
    const result = await exportDocument(run, { persist: false });
    expect(result.ok).toBe(true);
    expect(result.persistence).toEqual({ state: "not-requested" });
    untouched();
  });

  it.each([
    ["engine errors", () => ok({ errors: ["boom"] })],
    [
      "an unfinished image job",
      () => {
        fs.writeFileSync(badPng, "not a png");
        return ok({
          rasterJobs: [
            { src: badPng, dest: badPng, format: "png24", quality: 80 },
          ],
        });
      },
    ],
  ])("%s keep the older tuple and explain it", async (_n, engine) => {
    main.mockImplementation(engine);
    const result = await exportDocument(run, {
      settings: { inline_svg: true },
      styleText: "#b { color: blue; }",
    });
    expect(result.ok).toBe(false);
    expect(result.warnings.join(" ")).toMatch(
      /older saved settings and styles were kept/,
    );
    untouched();
  });

  it.each([null, undefined, "x", { errors: "no" }])(
    "treats an invalid engine result (%j) as a failed export",
    async (value) => {
      main.mockReturnValue(value);
      await expect(exportDocument(run)).rejects.toThrow(/no valid result/);
      untouched();
    },
  );

  it("commits a usable export that only produced warnings", async () => {
    main.mockReturnValue(ok({ warnings: ["font substituted"] }));
    const result = await exportDocument(run);
    expect(result.ok).toBe(true);
    expect(result.warnings).toContain("font substituted");
    expect(result.persistence).toMatchObject({ state: "committed" });
  });

  it.each([
    ["malformed settings JSON", "ai-settings", "{"],
    ["malformed css JSON", "css-settings", "{"],
    [
      "a non-string styleText",
      "css-settings",
      JSON.stringify({ styleText: 5 }),
    ],
    ["a non-object css value", "css-settings", JSON.stringify("text")],
    ["malformed translations", "text-translations", "{"],
  ])("fails closed on %s and exports nothing", async (_n, key, raw) => {
    adobe.disk[`reuters-graphics|${key}`] = raw;
    main.mockReturnValue(ok());
    await expect(exportDocument(run)).rejects.toThrow();
    expect(main).not.toHaveBeenCalled();
    expect(adobe.putCount).toBe(0);
  });

  it("reports unknown, not committed, when the metadata write can't be verified", async () => {
    main.mockReturnValue(ok());
    const faulty = nativeRun(() => ilst, {
      before: (body) => {
        if (body.includes("setSettingsTransaction")) {
          adobe.faults = { closeAfterCommit: true, readbackAfterWrite: true };
        }
      },
    });
    const result = await exportDocument(faulty);
    expect(result.ok).toBe(false);
    expect(result.persistence).toMatchObject({ state: "unknown" });
    expect(result.warnings.join(" ")).toMatch(/unknown/);
  });
});
