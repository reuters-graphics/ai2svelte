#!/usr/bin/env node
// End-to-end test of the MCP server (dist/cep/mcp/server.mjs) against real
// Illustrator: talks MCP over stdio like an AI client, and builds/closes its
// own test documents with osascript. Local-only, macOS, needs `pnpm build`. Leaves documents it didn't open alone.
import { execFileSync, spawn } from "node:child_process";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { parse } from "svelte/compiler";

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const SERVER = path.join(rootDir, "dist/cep/mcp/server.mjs");
const JSX = path.join(rootDir, "dist/cep/jsx/index.js");
for (const f of [SERVER, JSX]) {
  if (!existsSync(f)) {
    console.error(`Missing ${f}: run "pnpm build" first.`);
    process.exit(1);
  }
}
// realpath: Illustrator reports /private/tmp, and Folder.create fails via symlinks
const WORK = path.join(
  execFileSync("realpath", [os.tmpdir()], { encoding: "utf8" }).trim(),
  "ai2svelte-mcp-tëst",
);
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });

// ---------- Illustrator, directly (setup only) ----------
function jsx(body) {
  const f = path.join(WORK, "setup.jsx");
  writeFileSync(f, `(function(){ ${body} })();`);
  return execFileSync(
    "osascript",
    [
      "-e",
      `tell application id "com.adobe.illustrator" to do javascript (POSIX file "${f}")`,
    ],
    { encoding: "utf8" },
  ).trim();
}
const closeOurs = () =>
  jsx(`for (var i = app.documents.length - 1; i >= 0; i--) {
    var d = app.documents[i], p = "";
    try { p = d.fullName.fsName; } catch (e) {}
    // plain ifs: ExtendScript mis-evaluates a || b && c
    var ours = p.indexOf("ai2svelte-mcp-t") >= 0;
    if (d.artboards[0].name === "mcp-test-md") ours = true;
    if (ours) d.close(SaveOptions.DONOTSAVECHANGES);
  } return "";`);
const docCount = () => Number(jsx(`return String(app.documents.length);`));

// an unsaved document: text (with non-ASCII), an :svg layer and plain art
function createDoc() {
  return jsx(`
    var doc = app.documents.add(DocumentColorSpace.RGB, 600, 400);
    doc.artboards[0].name = "mcp-test-md";
    // a new artboard is centred on the origin: place art relative to it
    var ab = doc.artboards[0].artboardRect, L = ab[0], T = ab[1];
    var c = new RGBColor(); c.red = 30; c.green = 120; c.blue = 200;
    var bg = doc.layers[0]; bg.name = "bg";
    var r = bg.pathItems.rectangle(T - 40, L + 40, 300, 200); r.fillColor = c; r.stroked = false;
    var svg = doc.layers.add(); svg.name = "logo:svg";
    var e = svg.pathItems.ellipse(T - 60, L + 400, 120, 120); e.fillColor = c; e.stroked = false;
    var w = doc.layers.add(); w.name = "photo:webp";
    var c2 = new RGBColor(); c2.red = 220; c2.green = 60; c2.blue = 40;
    var p2 = w.pathItems.rectangle(T - 220, L + 380, 160, 100); p2.fillColor = c2; p2.stroked = false;
    var t = doc.layers.add(); t.name = "text";
    var tf = t.textFrames.add(); tf.contents = "Électricité 电力 ✓"; tf.name = "headline";
    tf.position = [L + 40, T - 300];
    return doc.name;`);
}

// ---------- MCP client ----------
function startServer() {
  const child = spawn(process.execPath, [SERVER], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = new Map();
  let id = 0;
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line); // anything that isn't JSON-RPC on stdout fails here
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });
  const request = (method, params, timeoutMs = 240000) =>
    new Promise((resolve, reject) => {
      const myId = ++id;
      const timer = setTimeout(
        () =>
          reject(
            new Error(`${method} timed out (a modal dialog in Illustrator?)`),
          ),
        timeoutMs,
      );
      pending.set(myId, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id: myId, method, params }) + "\n",
      );
    });
  const call = async (name, args = {}) => {
    const msg = await request("tools/call", { name, arguments: args });
    assert.ok(
      msg.result,
      `protocol error from ${name}: ${JSON.stringify(msg.error)}`,
    );
    const text = msg.result.content[0].text;
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      value = text;
    }
    return { isError: !!msg.result.isError, value };
  };
  return { child, request, call };
}

// every local file a .svelte points at exists (images, svgs)
function assertLinksResolve(svelteFile) {
  const text = readFileSync(svelteFile, "utf8");
  // paths after the {processedPath}/{assetsPath} prefix, relative to the
  // image folder (same as the .svelte here): "x.png", "tagged/chart/x.svg"
  const refs = [
    ...text.matchAll(
      /(?:^|[}"'(/])((?:[\w.\-À-￿]+\/)*[\w.\-À-￿]+\.(?:png|jpg|webp|svg))\b/g,
    ),
  ].map((m) => m[1]);
  for (const ref of new Set(refs)) {
    assert.ok(
      existsSync(path.join(path.dirname(svelteFile), ref)),
      `${path.basename(svelteFile)} links ${ref}, which doesn't exist`,
    );
  }
  return refs;
}

// ---------- cases ----------
const results = [];
async function test(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push([name, "ok", Date.now() - t]);
    console.log(`  ✓ ${name} (${Date.now() - t}ms)`);
  } catch (error) {
    results.push([name, "FAIL", Date.now() - t]);
    console.log(
      `  ✗ ${name}\n    ${error.message.split("\n").slice(0, 20).join("\n    ")}`,
    );
  }
}

const docsBefore = docCount();
const { child, request, call } = startServer();
const aiPath = path.join(WORK, "out dir", "chart.ai");
const outDir = path.join(WORK, "out dir", "out");
const style = (color) =>
  `#g-mcp-test-md-headline { color: ${color}; @include shadow-veganCheese(#ff0000); }`;

try {
  await test("initialize and list tools", async () => {
    const init = await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "mcp-test", version: "0" },
    });
    assert.equal(init.result.serverInfo.name, "ai2svelte");
    assert.match(init.result.instructions, /:svg/);
    child.stdin.write(
      '{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
    );
    const list = await request("tools/list");
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ["ai2svelte_status", "ai2svelte_get_settings", "ai2svelte_export"],
    );
  });

  await test("status reports Illustrator and the engine in use", async () => {
    const { isError, value } = await call("ai2svelte_status");
    assert.equal(isError, false);
    assert.equal(value.running, true);
    assert.equal(value.engine, JSX);
    assert.match(value.illustrator, /^\d+\./);
  });

  if (docsBefore === 0) {
    await test("export with no document open is a tool error", async () => {
      const { isError, value } = await call("ai2svelte_export");
      assert.equal(isError, true);
      assert.match(value, /No document is open/);
    });
  }

  createDoc();

  await test("unsaved document: export asks for saveAs", async () => {
    const { isError, value } = await call("ai2svelte_export");
    assert.equal(isError, true);
    assert.match(value, /saveAs/);
  });

  let firstFiles = [];
  await test("export with saveAs, settings and styles, encoding webp", async () => {
    const { isError, value } = await call("ai2svelte_export", {
      saveAs: aiPath,
      settings: {
        html_output_path: "out/",
        image_output_path: "out/",
        image_source_path: "",
        image_format: "webp",
        project_name: "chart",
        // linked, not inlined: an inlined .svg is still written but never
        // referenced, so cleanup (panel too) would list it as unused
        inline_svg: false,
      },
      styleText: style("rebeccapurple"),
    });
    assert.equal(isError, false, JSON.stringify(value));
    assert.ok(existsSync(aiPath), "document saved to saveAs");
    const svelte = path.join(outDir, "chart.svelte");
    assert.ok(
      value.outputFiles.includes(svelte),
      JSON.stringify(value.outputFiles),
    );
    const text = readFileSync(svelte, "utf8");
    assert.ok(text.includes("Électricité 电力 ✓"), "non-ASCII text survives");
    assert.match(text, /rebeccapurple/);
    assert.match(text, /text-shadow/, "shadow mixin compiled into the output");
    assert.ok(
      !value.warnings.some((w) => /WebP/.test(w)),
      JSON.stringify(value.warnings),
    );
    const refs = assertLinksResolve(svelte);
    const webps = value.outputFiles.filter((f) => f.endsWith(".webp"));
    assert.ok(
      refs.some((r) => /mcp-test-md\.webp$/.test(r)),
      "artboard image linked as webp",
    );
    assert.ok(
      refs.some((r) => /photo.*\.webp$/.test(r)),
      ":webp layer linked as webp",
    );
    assert.ok(webps.length >= 2, JSON.stringify(value.outputFiles));
    for (const f of webps) {
      const head = readFileSync(f).subarray(0, 12).toString("latin1");
      assert.ok(head.startsWith("RIFF") && head.endsWith("WEBP"), f);
      // a real decoder reads it, at a non-zero size
      const w = execFileSync("sips", ["-g", "pixelWidth", f], {
        encoding: "utf8",
      });
      assert.match(w, /pixelWidth: [1-9]\d*/, f);
    }
    assert.ok(
      !value.outputFiles.some((f) => f.endsWith(".webp.png")) &&
        !readdirSync(outDir, { recursive: true }).some((f) =>
          String(f).endsWith(".webp.png"),
        ),
      "Illustrator's intermediate PNGs are removed",
    );
    assert.ok(
      refs.some((r) => r.endsWith(".svg")),
      ":svg layer exported and linked",
    );
    parse(text); // valid Svelte
    firstFiles = value.outputFiles;
  });

  await test("settings and styles are saved into the document", async () => {
    const { value } = await call("ai2svelte_get_settings");
    assert.equal(value.source, "document");
    assert.equal(value.savedAsAi, true);
    assert.equal(value.settings.image_format, "webp");
    assert.equal(value.settings.html_output_path, "out/");
    assert.equal("show_completion_dialog_box" in value.settings, false);
    assert.match(value.styleText, /shadow-veganCheese/);
    assert.ok(value.lastSaved);
  });

  await test("re-export with no arguments reuses the saved settings", async () => {
    const { isError, value } = await call("ai2svelte_export");
    assert.equal(isError, false, JSON.stringify(value));
    assert.deepEqual([...value.outputFiles].sort(), [...firstFiles].sort());
    assert.deepEqual(value.unusedFiles, []);
  });

  await test("changing image_format reports the old webp images as unused, keeps them", async () => {
    const { isError, value } = await call("ai2svelte_export", {
      settings: { image_format: "jpg" },
    });
    assert.equal(isError, false, JSON.stringify(value));
    // the artboard image only: a :webp layer stays webp whatever image_format is
    const oldPngs = firstFiles.filter(
      (f) => f.endsWith(".webp") && !f.includes(`${path.sep}tagged${path.sep}`),
    );
    assert.ok(oldPngs.length > 0);
    assert.deepEqual([...value.unusedFiles].sort(), oldPngs.sort());
    assert.ok(
      oldPngs.every((f) => existsSync(f)),
      "unused files are never deleted",
    );
    assertLinksResolve(path.join(outDir, "chart.svelte"));
  });

  await test("chunked transparent webp: empty tiles dropped, the rest encoded", async () => {
    const { isError, value } = await call("ai2svelte_export", {
      settings: {
        image_format: "webp",
        image_transparent: true,
        image_chunk_width: 150,
        image_chunk_height: 100,
      },
      persist: false,
    });
    assert.equal(isError, false, JSON.stringify(value));
    // (font-mapping warnings are expected: the test fonts aren't mapped)
    const imageWarnings = value.warnings.filter((w) =>
      /image|webp|png/i.test(w),
    );
    assert.deepEqual(imageWarnings, []);
    const svelte = path.join(outDir, "chart.svelte");
    const refs = assertLinksResolve(svelte);
    const tiles = refs.filter((r) => /chunks\/.*-r\d+c\d+\.webp$/.test(r));
    assert.ok(tiles.length > 1, `tiles linked: ${JSON.stringify(refs)}`);
    // every tile on disk is linked and vice versa; the art leaves part of the
    // grid empty, and no empty tile is written or linked. (Which side skipped
    // it, the engine's bounds check or the image pass, isn't visible here: the
    // image pass's own drop is unit-tested in src/mcp/__tests__.)
    const written = readdirSync(outDir, { recursive: true }).filter((f) =>
      /chunks.*-r\d+c\d+\.webp$/.test(String(f)),
    );
    const names = (list) =>
      [...new Set(list.map((f) => path.basename(String(f))))].sort();
    assert.deepEqual(names(tiles), names(written));
    // the artboard image's own grid (the :webp layer has a chunks folder too)
    const own = names(written).filter((n) =>
      n.startsWith("chart-mcp-test-md-r"),
    );
    const rc = own.map((n) =>
      n
        .match(/-r(\d+)c(\d+)\./)
        .slice(1)
        .map(Number),
    );
    const grid =
      (Math.max(...rc.map((x) => x[0])) + 1) *
      (Math.max(...rc.map((x) => x[1])) + 1);
    assert.ok(
      own.length > 0 && own.length < grid,
      `${own.length} of ${grid} tiles written`,
    );
    for (const f of written) {
      const head = readFileSync(path.join(outDir, String(f))).subarray(0, 12);
      assert.equal(head.toString("latin1", 8, 12), "WEBP", String(f));
    }
    parse(readFileSync(svelte, "utf8"));
  });

  await test("persist: false doesn't change the saved settings", async () => {
    const { isError } = await call("ai2svelte_export", {
      settings: { image_format: "png" },
      persist: false,
    });
    assert.equal(isError, false);
    const { value } = await call("ai2svelte_get_settings");
    assert.equal(value.settings.image_format, "jpg");
  });

  await test("engine error returns promptly without a modal, document left intact", async () => {
    const layersBefore = jsx(
      `return String(app.activeDocument.layers.length);`,
    );
    const t = Date.now();
    const { isError, value } = await call("ai2svelte_export", {
      settings: { html_output_path: "../".repeat(20) + "dev/null/nope/" },
      persist: false,
    });
    assert.equal(isError, true);
    assert.ok(value.errors.length > 0, JSON.stringify(value));
    assert.ok(Date.now() - t < 60000, "came back without waiting on a dialog");
    assert.equal(
      jsx(`return String(app.activeDocument.layers.length);`),
      layersBefore,
    );
    assert.equal((await call("ai2svelte_status")).value.running, true);
  });

  await test("timeoutSeconds stops a run and reports it", async () => {
    const { isError, value } = await call("ai2svelte_export", {
      timeoutSeconds: 0.001,
      persist: false,
    });
    assert.equal(isError, true);
    assert.match(JSON.stringify(value), /time|limit|minute|stopped/i);
    assert.equal((await call("ai2svelte_status")).value.running, true);
  });

  await test("concurrent calls are serialized and all succeed", async () => {
    const [a, b, c] = await Promise.all([
      call("ai2svelte_status"),
      call("ai2svelte_export"),
      call("ai2svelte_get_settings"),
    ]);
    assert.equal(a.isError, false);
    assert.equal(b.isError, false, JSON.stringify(b.value));
    assert.equal(c.value.settings.image_format, "jpg");
  });

  await test("settings survive closing (without saving) and reopening", async () => {
    jsx(`app.activeDocument.close(SaveOptions.DONOTSAVECHANGES); return "";`);
    jsx(`app.open(new File(${JSON.stringify(aiPath)})); return "";`);
    const { value } = await call("ai2svelte_get_settings");
    assert.equal(value.source, "document");
    assert.equal(value.settings.image_format, "jpg");
    assert.match(value.styleText, /shadow-veganCheese/);
  });

  await test("stdout carried only JSON-RPC (checked on every line)", async () => {
    const pong = await request("ping");
    assert.deepEqual(pong.result, {});
  });
} finally {
  child.kill();
  closeOurs();
}

const failed = results.filter((r) => r[1] !== "ok");
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (docCount() !== docsBefore) console.log("warning: document count changed");
process.exit(failed.length ? 1 : 0);
