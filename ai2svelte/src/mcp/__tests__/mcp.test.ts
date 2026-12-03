import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { PassThrough } from "node:stream";
import JSON5 from "json5";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// outside CEP lib/cep/node exports empty objects; the MCP build swaps in
// Node built-ins (vite.mcp.config.ts), so do the same here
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

import {
  exportDocument,
  literal,
  loadWebpEncoder,
  resolveSettings,
  type Run,
} from "../ai2svelte";
import { decodePng } from "../png";
import { processRasterJobs } from "../../js/main/utils/rasterJobs";
import { createHandler, INSTRUCTIONS, serve } from "../server";
import { toCamelCase } from "../../js/main/utils/cssUtils";

// as the Shadows tab writes it (x.dataName)
const shadowId = toCamelCase(
  JSON5.parse(
    fs.readFileSync(
      path.resolve(__dirname, "../../js/main/Tabs/data/shadows.json"),
      "utf8",
    ),
  )[0].id as string,
);

const made: string[] = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), ".ai2svelte-mcp-test-"));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const k of Object.keys(userFiles)) delete userFiles[k];
});

describe("resolveSettings", () => {
  it("uses the document's settings and migrates stale keys", () => {
    const { settings, source } = resolveSettings(
      { png_transparent: true, use_lazy_loader: true, image_format: "png" },
      "1.0.9",
    );
    expect(source).toBe("document");
    expect(settings).toEqual({ image_transparent: true, image_format: "png" });
  });

  it("keeps use_lazy_loader saved by 1.0.10+ and a renamed key's new value", () => {
    const { settings } = resolveSettings(
      {
        use_lazy_loader: true,
        png_transparent: true,
        image_transparent: false,
      },
      "1.0.10",
    );
    expect(settings).toEqual({
      use_lazy_loader: true,
      image_transparent: false,
    });
  });

  it("falls back to the user's default profile, then the built-in default", () => {
    expect(resolveSettings({}, undefined).source).toBe("default");
    expect(resolveSettings({}, undefined).settings.image_format).toBe("webp");
    userFiles["user-profiles.json"] = { default: { image_format: "jpg" } };
    expect(resolveSettings({}, undefined)).toEqual({
      source: "profile",
      settings: { image_format: "jpg" },
    });
  });

  it("merges overrides; null removes a key", () => {
    const { settings } = resolveSettings({ a: 1, b: 2 }, "1.0.10", {
      b: null,
      c: "x",
    });
    expect(settings).toEqual({ a: 1, c: "x" });
  });
});

describe("literal", () => {
  it("escapes line/paragraph separators, which end an ExtendScript string", () => {
    expect(literal("a\u2028b\u2029")).toBe('"a\\u2028b\\u2029"');
    const value = { s: 'é \u2028 "q" \\' };
    expect(eval("(" + literal(value) + ")")).toEqual(value);
  });

  it("escapes Unicode so ExtendScript reads generated source consistently", () => {
    const value = "te\u0308st";
    expect(literal(value)).toBe('"te\\u0308st"');
    expect(eval("(" + literal(value) + ")")).toBe(value);
  });
});

// test encoder: row y uses filter y % 5, so every filter type is decoded
function encodePng(px: Uint8Array, width: number, height: number, ch: 3 | 4) {
  const stride = width * ch;
  const raw = Buffer.alloc(height * (stride + 1));
  const at = (x: number, y: number) =>
    x < 0 || y < 0 ? 0 : px[y * stride + x];
  for (let y = 0; y < height; y++) {
    const f = y % 5;
    raw[y * (stride + 1)] = f;
    for (let x = 0; x < stride; x++) {
      const a = at(x - ch, y);
      const b = at(x, y - 1);
      const c = at(x - ch, y - 1);
      const p = a + b - c;
      const paeth =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c;
      const pred = [0, a, b, (a + b) >> 1, paeth][f];
      raw[y * (stride + 1) + 1 + x] = (px[y * stride + x] - pred) & 255;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = ch === 4 ? 6 : 2;
  const deflated = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    // split IDAT: decoders must concatenate them
    chunk("IDAT", deflated.subarray(0, 10)),
    chunk("IDAT", deflated.subarray(10)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const noise = (n: number) =>
  Uint8Array.from({ length: n }, (_, i) => (i * 97 + ((i * i) % 251)) & 255);

describe("decodePng", () => {
  it("decodes RGBA with every filter type", () => {
    const px = noise(13 * 11 * 4);
    const img = decodePng(encodePng(px, 13, 11, 4));
    expect([img.width, img.height]).toEqual([13, 11]);
    expect(Array.from(img.data)).toEqual(Array.from(px));
  });

  it("decodes RGB to opaque RGBA", () => {
    const px = noise(7 * 6 * 3);
    const img = decodePng(encodePng(px, 7, 6, 3));
    for (let i = 0; i < 7 * 6; i++) {
      expect(Array.from(img.data.subarray(i * 4, i * 4 + 4))).toEqual([
        px[i * 3],
        px[i * 3 + 1],
        px[i * 3 + 2],
        255,
      ]);
    }
  });

  it("rejects PNGs it doesn't handle", () => {
    const png = encodePng(noise(4 * 4 * 4), 4, 4, 4);
    const sixteenBit = Buffer.from(png);
    sixteenBit[8 + 8 + 8] = 16;
    expect(() => decodePng(sixteenBit)).toThrow(/bit depth 16/);
    const interlaced = Buffer.from(png);
    interlaced[8 + 8 + 12] = 1;
    expect(() => decodePng(interlaced)).toThrow(/interlace 1/);
    expect(() => decodePng(Buffer.from("not a png"))).toThrow(/Not a PNG/);
  });
});

describe("image pass in Node (panel's processRasterJobs + Node io)", () => {
  const encoderDir = path.resolve(
    __dirname,
    "../../../node_modules/@jsquash/webp/codec/enc",
  );
  const io = async (withEncoder = true) => ({
    decode: async (file: string) => decodePng(fs.readFileSync(file)),
    encode: withEncoder ? await loadWebpEncoder(encoderDir) : undefined,
  });
  const original = `<img src="{assetsPath}/g-md.webp" /><div style="background-image: url(/g-md.webp)"></div><img src="/other.webp"/>`;
  const keptAsPngSvelte = `<img src="{assetsPath}/g-md.png" /><div style="background-image: url(/g-md.png)"></div><img src="/other.webp"/>`;
  const webpJob = (pngBytes: Uint8Array) => {
    const dir = tmp();
    const svelte = path.join(dir, "g.svelte");
    fs.writeFileSync(svelte, original);
    fs.writeFileSync(path.join(dir, "g-md.webp.png"), pngBytes);
    const job = {
      src: path.join(dir, "g-md.webp.png"),
      dest: path.join(dir, "g-md.webp"),
      format: "webp" as const,
      quality: 80,
      tile: null,
      svelte,
    };
    return { dir, svelte, job };
  };
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("encodes webp with the panel's encoder and removes Illustrator's PNG", async () => {
    const { dir, svelte, job } = webpJob(
      encodePng(noise(40 * 30 * 4), 40, 30, 4),
    );
    const result = await processRasterJobs([job], undefined, await io());
    expect(result).toMatchObject({ converted: 1, keptAsPng: 0, failed: [] });
    expect(result.outputFiles).toEqual([job.dest]);
    const webp = fs.readFileSync(job.dest);
    expect(webp.subarray(0, 4).toString()).toBe("RIFF");
    expect(webp.subarray(8, 12).toString()).toBe("WEBP");
    expect(fs.existsSync(path.join(dir, "g-md.webp.png"))).toBe(false);
    expect(fs.readFileSync(svelte, "utf8")).toBe(original);
  });

  it("keeps the PNG and relinks the .svelte without an encoder", async () => {
    const { dir, svelte, job } = webpJob(encodePng(noise(48), 4, 3, 4));
    const result = await processRasterJobs([job], undefined, await io(false));
    expect(result.keptAsPng).toBe(1);
    expect(fs.existsSync(path.join(dir, "g-md.png"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "g-md.webp.png"))).toBe(false);
    expect(fs.readFileSync(svelte, "utf8")).toBe(keptAsPngSvelte);
  });

  it("keeps the PNG when it can't be decoded", async () => {
    const { dir, svelte, job } = webpJob(Buffer.from("garbage"));
    const result = await processRasterJobs([job], undefined, await io());
    expect(result.failed).toHaveLength(1);
    expect(result.converted).toBe(0);
    expect(fs.existsSync(path.join(dir, "g-md.webp"))).toBe(false);
    expect(fs.readFileSync(svelte, "utf8")).toBe(keptAsPngSvelte);
  });

  it("drops an all-clear tile and strips alpha from an opaque png24 tile", async () => {
    const dir = tmp();
    const svelte = path.join(dir, "g.svelte");
    fs.writeFileSync(
      svelte,
      [
        'style:--g-a-r0c0={`url("${processedPath}/a-r0c0.png")`}\r',
        'style:--g-a-r0c1={`url("${processedPath}/a-r0c1.png")`}\r',
        '<div id="g-a-r0c0" class="g-aiTile"></div>\r',
        '<div id="g-a-r0c1" class="g-aiTile"></div>\r',
        "#g-a-r0c0 {\n\rbackground-image: var(--g-a-r0c0);\n\r}\n\r",
        "#g-a-r0c1 {\n\rbackground-image: var(--g-a-r0c1);\n\r}\n\r",
      ].join(""),
    );
    const opaque = noise(6 * 4 * 4).map((v, i) => (i % 4 === 3 ? 255 : v));
    const tile = (name: string, px: Uint8Array) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, encodePng(px, 6, 4, 4));
      const id = "g-" + name.replace(".png", "");
      return {
        src: file,
        dest: file,
        format: "png24" as const,
        quality: 80,
        tile: { id, varKey: id },
        svelte,
      };
    };
    const result = await processRasterJobs(
      [tile("a-r0c0.png", opaque), tile("a-r0c1.png", new Uint8Array(96))],
      undefined,
      await io(false),
    );
    expect(result.dropped).toBe(1);
    expect(fs.existsSync(path.join(dir, "a-r0c1.png"))).toBe(false);
    const text = fs.readFileSync(svelte, "utf8");
    expect(text).not.toContain("a-r0c1");
    expect(text).toContain("a-r0c0");
    // rewritten as RGB (color type 2), same pixels
    const rgb = fs.readFileSync(path.join(dir, "a-r0c0.png"));
    expect(rgb[8 + 8 + 9]).toBe(2);
    expect(Array.from(decodePng(rgb).data)).toEqual(Array.from(opaque));
  });
});

// a fake Illustrator: answers readDocument, runAi2Svelte and the save step
function fakeIllustrator(
  doc: Record<string, unknown>,
  engine: (arg: any) => unknown, // eslint-disable-line @typescript-eslint/no-explicit-any
  onExport?: () => void,
) {
  const calls: string[] = [];
  let activePath = String(doc.path ?? "/x/chart.ai");
  const writes: Array<{ path: string; values: Record<string, unknown> }> = [];
  const run: Run = async (body) => {
    calls.push(body);
    if (body.includes("A.runAi2Svelte(")) {
      const arg = body.slice(
        body.indexOf("A.runAi2Svelte(") + "A.runAi2Svelte(".length,
        body.lastIndexOf(", "),
      );
      const result = engine(JSON.parse(arg));
      onExport?.();
      return result;
    }
    if (body.includes("A.setSettingsTransaction(")) {
      const api = {
        setSettingsTransaction: (
          values: Record<string, unknown>,
          _identity: unknown,
          _revision: unknown,
          expectedPath: string,
        ) => {
          if (activePath !== expectedPath) {
            return {
              state: "unchanged",
              reason: "active document changed",
            };
          }
          writes.push({ path: activePath, values });
          return { state: "committed" };
        },
      };
      return new Function("A", `return (function(){${body}})()`)(api);
    }
    return {
      name: "chart.ai",
      saved: true,
      identity: "id-1",
      path: "/x/chart.ai",
      translations: {},
      aiSettings: {},
      styleText: "",
      revision: "[null,null,null,null]",
      manifest: {},
      ...doc,
    };
  };
  return {
    run,
    calls,
    writes,
    switchActiveDocument: (newPath: string) => {
      activePath = newPath;
    },
  };
}

describe("exportDocument", () => {
  it("refuses a document that isn't saved as .ai", async () => {
    const { run } = fakeIllustrator(
      { identity: "", name: "Untitled-1" },
      () => ({}),
    );
    await expect(exportDocument(run)).rejects.toThrow(/saveAs/);
    const svg = fakeIllustrator({ name: "chart.svg" }, () => ({}));
    await expect(exportDocument(svg.run)).rejects.toThrow(/isn't saved as/);
    await expect(
      exportDocument(run, { saveAs: "relative.ai" }),
    ).rejects.toThrow(/absolute path ending in \.ai/);
  });

  it("runs the engine like the panel and saves settings, styles and the manifest", async () => {
    const dir = tmp();
    const docPath = path.join(dir, "chart.ai");
    const svelte = path.join(dir, "out", "chart.svelte");
    const oldPng = path.join(dir, "out", "old.png");
    fs.mkdirSync(path.dirname(svelte));
    fs.writeFileSync(oldPng, "png");
    userFiles["user-settings.json"] = {
      theme: "dark",
      fontsConfig: { Lato: "lato" },
    };
    let engineArg: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    const { run, calls, writes } = fakeIllustrator(
      {
        path: docPath,
        aiSettings: { image_format: "png", html_output_path: "out/" },
        savedVersion: "1.0.10",
        styleText: `#g-box { @include shadow-${shadowId}(#ff0000); }`,
        manifest: { schemaVersion: 1, files: ["out/old.png"] },
      },
      (arg) => {
        engineArg = arg;
        fs.writeFileSync(
          svelte,
          '<div id="g-box">no images</div><style>#g-box{}</style>',
        );
        return {
          outputFiles: [svelte],
          errors: [],
          warnings: ["w1"],
          feedback: ["Skipped the empty base image."],
          missingFontFamilies: ["Playfair"],
          rasterJobs: [],
        };
      },
    );
    const result = await exportDocument(run, {
      settings: { inline_svg: true },
    });

    expect(engineArg.silent).toBe(true);
    expect(engineArg.settings).toEqual({
      image_format: "png",
      html_output_path: "out/",
      inline_svg: true,
      show_completion_dialog_box: false,
    });
    expect(engineArg.code.fontsConfig).toEqual({ Lato: "lato" });
    expect(engineArg.code.css).toMatch(
      new RegExp(`@mixin shadow-${shadowId}\\(`),
    );
    expect(engineArg.textTranslations).toMatchObject({ schemaVersion: 1 });

    expect(result).toMatchObject({
      ok: true,
      outputFiles: [svelte],
      warnings: ["w1"],
      information: ["Skipped the empty base image."],
      unusedFiles: [oldPng],
      missingFontFamilies: ["Playfair"],
    });
    // missing fonts listed for Settings > Fonts, other preferences kept
    expect(userFiles["user-settings.json"]).toEqual({
      theme: "dark",
      fontsConfig: { Lato: "lato", Playfair: "" },
    });

    const save = calls.at(-1)!;
    // the forced dialog setting isn't saved into the document
    expect(save).toContain("A.setSettingsTransaction(");
    expect(save).toContain(
      '"ai-settings":{"image_format":"png","html_output_path":"out/","inline_svg":true}',
    );
    expect(save).toContain('"css-settings":{"styleText":"#g-box');
    expect(save).toContain('"version":{"version":"1.0.10"}');
    expect(save).toContain('"ai2svelte-export-manifest":{"schemaVersion":1');
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toBe(docPath);
    expect(writes[0].values).toHaveProperty("ai-settings");
    expect(writes[0].values).toHaveProperty("css-settings");
    expect(writes[0].values).toHaveProperty("version");
    expect(writes[0].values).toHaveProperty("lastSaved");
    expect(writes[0].values).toHaveProperty("ai2svelte-export-manifest");
  });

  it("does not partially persist when another document becomes active after export", async () => {
    const switchActiveDocument = (path: string) =>
      fixture.switchActiveDocument(path);
    const fixture = fakeIllustrator(
      { path: "/project/map.ai", aiSettings: { old: true } },
      () => ({ outputFiles: [], errors: [], warnings: [], rasterJobs: [] }),
      () => switchActiveDocument("/other/map.ai"),
    );

    const result = await exportDocument(fixture.run);

    expect(result.ok).toBe(false);
    expect(result.persistence).toMatchObject({
      state: "unchanged",
      reason: "active document changed",
    });
    expect(fixture.writes).toEqual([]);
  });

  it("does not issue any metadata write when persist is false", async () => {
    const fixture = fakeIllustrator({ path: "/project/map.ai" }, () => ({
      outputFiles: [],
      errors: [],
      warnings: [],
      rasterJobs: [],
    }));
    const result = await exportDocument(fixture.run, { persist: false });
    expect(result.ok).toBe(true);
    expect(result.persistence).toEqual({ state: "not-requested" });
    expect(fixture.writes).toEqual([]);
  });

  it("reports engine errors, warns about missing styles, and can skip saving", async () => {
    const { run, calls } = fakeIllustrator(
      { styleText: "#a { @include shadow-nosuchshadow(#000); }" },
      () => ({ outputFiles: [], errors: ["boom"], warnings: [] }),
    );
    const result = await exportDocument(run, { persist: false });
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(["boom"]);
    expect(result.warnings[0]).toMatch(/shadow-nosuchshadow/);
    expect(calls.some((c) => c.includes("setVariable"))).toBe(false);
  });
});

describe("MCP instructions", () => {
  it("explains transparent empty-base exports and background-color handling", () => {
    expect(INSTRUCTIONS).toContain("image_transparent to true");
    expect(INSTRUCTIONS).toContain("artboard_background");
    expect(INSTRUCTIONS).toContain("ask the user before exporting");
    expect(INSTRUCTIONS).toContain("settings are persisted by default");
  });
});

describe("MCP handler", () => {
  const handlerWith = (run: Run, engine = () => "/engine.js") =>
    createHandler(engine, () => run);

  it("negotiates the protocol version", async () => {
    const handle = handlerWith(async () => ({}));
    const init = (v: string) =>
      handle({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: v },
      });
    expect(await init("2025-03-26")).toMatchObject({
      protocolVersion: "2025-03-26",
    });
    expect(await init("1999-01-01")).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "ai2svelte" },
    });
  });

  it("lists the tools and rejects unknown methods and tools", async () => {
    const handle = handlerWith(async () => ({}));
    const list = (await handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    })) as {
      tools: { name: string }[];
    };
    expect(list.tools.map((t) => t.name)).toEqual([
      "ai2svelte_status",
      "ai2svelte_get_settings",
      "ai2svelte_export",
      "ai2svelte_get_styles",
      "ai2svelte_get_selector",
      "ai2svelte_cleanup",
      "ai2svelte_get_text",
      "ai2svelte_set_translations",
    ]);
    await expect(
      handle({ jsonrpc: "2.0", id: 1, method: "nope" }),
    ).rejects.toMatchObject({
      code: -32601,
    });
    await expect(
      handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "nope" },
      }),
    ).rejects.toMatchObject({ code: -32602 });
  });

  it("returns tool failures as isError results, not protocol errors", async () => {
    const handle = handlerWith(async () => {
      throw new Error("No document is open in Illustrator.");
    });
    expect(
      await handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "ai2svelte_get_settings" },
      }),
    ).toEqual({
      content: [{ type: "text", text: "No document is open in Illustrator." }],
      isError: true,
    });
    const noEngine = handlerWith(
      async () => ({}),
      () => {
        throw new Error("Couldn't find the ai2svelte extension.");
      },
    );
    expect(
      await noEngine({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "ai2svelte_export" },
      }),
    ).toMatchObject({ isError: true });
  });

  it("runs one Illustrator call at a time", async () => {
    let active = 0;
    let maxActive = 0;
    const run: Run = async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      throw new Error("x");
    };
    const handle = handlerWith(run);
    const call = () =>
      handle({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "ai2svelte_get_settings" },
      });
    await Promise.all([call(), call(), call()]);
    expect(maxActive).toBe(1);
  });
});

describe("stdio transport", () => {
  it("answers requests line by line, skips notifications, reports parse errors", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: unknown[] = [];
    output.on("data", (d) =>
      String(d)
        .split("\n")
        .filter(Boolean)
        .forEach((l) => lines.push(JSON.parse(l))),
    );
    serve(input, output, async (msg) => {
      if (msg.method === "fail") throw new Error("bad");
      return { echo: msg.method };
    });
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    input.write("not json\n");
    input.write('{"jsonrpc":"2.0","id":7,"method":"ping"}\n');
    input.write('{"jsonrpc":"2.0","id":"s","method":"fail"}\n');
    await new Promise((r) => setTimeout(r, 50));
    expect(lines).toEqual([
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      },
      { jsonrpc: "2.0", id: 7, result: { echo: "ping" } },
      { jsonrpc: "2.0", id: "s", error: { code: -32603, message: "bad" } },
    ]);
  });
});
