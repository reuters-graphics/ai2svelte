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
  statSync,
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
    // a second frame in the layer: with one, selecting it selects the whole layer
    var tf2 = t.textFrames.add(); tf2.contents = "Second line"; tf2.name = "subhead";
    tf2.position = [L + 40, T - 340];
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
  const nextId = () => id + 1;
  const notify = (method, params) =>
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n",
    );
  return { child, request, call, nextId, notify };
}

// ---------- the cleanup confirmation dialog (macOS) ----------
// The test plays the person at the computer: the server's only way to delete
// is a dialog, so it is driven the way a person would, through System Events.
const sys = (script) =>
  execFileSync("osascript", ["-e", script], { encoding: "utf8" }).trim();
const dialogOpen = () => {
  try {
    return (
      sys(
        'tell application "System Events" to exists window "ai2svelte" of process "osascript"',
      ) === "true"
    );
  } catch {
    return false;
  }
};
async function waitForDialog(timeoutMs = 20000) {
  const start = Date.now();
  while (!dialogOpen()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("the confirmation dialog never appeared");
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}
const dialogRows = () =>
  sys(
    'tell application "System Events" to tell process "osascript" to get value of text field 1 of every row of table 1 of scroll area 1 of window 1',
  ).split(", ");
const dialogSelected = () =>
  sys(
    'tell application "System Events" to tell process "osascript" to get selected of every row of table 1 of scroll area 1 of window 1',
  )
    .split(", ")
    .map((v) => v === "true");
const clickDialog = (button) =>
  sys(
    `tell application "System Events" to tell process "osascript" to click button "${button}" of window 1`,
  );
const selectRow = (n) =>
  sys(
    `tell application "System Events" to tell process "osascript" to set selected of row ${n} of table 1 of scroll area 1 of window 1 to true`,
  );
const selectAll = async () => {
  sys(
    'tell application "System Events" to tell process "osascript" to set frontmost to true',
  );
  await new Promise((r) => setTimeout(r, 300));
  sys('tell application "System Events" to keystroke "a" using command down');
  await new Promise((r) => setTimeout(r, 300));
};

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
const { child, request, call, nextId, notify } = startServer();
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
      [
        "ai2svelte_status",
        "ai2svelte_get_settings",
        "ai2svelte_export",
        "ai2svelte_get_styles",
        "ai2svelte_get_selector",
        "ai2svelte_cleanup",
        "ai2svelte_get_text",
        "ai2svelte_set_translations",
      ],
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

  let frGroups = [];
  await test("translations: get_text lists the document's text", async () => {
    const { isError, value } = await call("ai2svelte_get_text");
    assert.equal(isError, false, JSON.stringify(value));
    assert.equal(value.sourceLanguage, "en");
    assert.ok(
      // 电力 is in another font, so it's a styled run: "Électricité <1>电力</1> ✓"
      value.groups.some(
        (g) => g.text.replace(/<\/?\d+>/g, "") === "Électricité 电力 ✓",
      ),
      JSON.stringify(value.groups),
    );
    assert.ok(value.groups.every((g) => g.signature && g.copies >= 1));
    frGroups = value.groups;
  });

  await test("translations: a bad batch saves nothing", async () => {
    const { isError, value } = await call("ai2svelte_set_translations", {
      addLanguages: ["fr"],
      translations: [
        { signature: frGroups[0].signature, language: "fr", text: "ok" },
        { signature: "no-such-signature", language: "fr", text: "x" },
      ],
    });
    assert.equal(isError, true);
    assert.match(value, /Nothing was saved[\s\S]*no text with that signature/);
    const after = await call("ai2svelte_get_text");
    assert.deepEqual(after.value.languages, ["en"], "fr wasn't added");
  });

  await test("translations: translate every group into French, export uses it", async () => {
    // keep the <n>...</n> marks: prefix the source text
    const { isError, value } = await call("ai2svelte_set_translations", {
      addLanguages: ["fr"],
      translations: frGroups.map((g) => ({
        signature: g.signature,
        language: "fr",
        text: "[fr] " + g.text,
      })),
    });
    assert.equal(isError, false, JSON.stringify(value));
    assert.deepEqual(value.languages, ["en", "fr"]);
    assert.deepEqual(value.missing, { fr: 0 });
    const read = await call("ai2svelte_get_text");
    for (const g of read.value.groups) {
      assert.equal(g.translations.fr, "[fr] " + g.text, g.signature);
    }
    const exported = await call("ai2svelte_export", { persist: false });
    assert.equal(exported.isError, false, JSON.stringify(exported.value));
    const text = readFileSync(path.join(outDir, "chart.svelte"), "utf8");
    assert.ok(
      text.includes("[fr] Électricité"),
      "French text in the component",
    );
    assert.match(text, /["']fr["']/, "fr is a configured language");
    parse(text);
  });

  await test("translations survive closing (without saving) and reopening", async () => {
    jsx(`app.activeDocument.close(SaveOptions.DONOTSAVECHANGES); return "";`);
    jsx(`app.open(new File(${JSON.stringify(aiPath)})); return "";`);
    const { value } = await call("ai2svelte_get_text");
    assert.deepEqual(value.languages, ["en", "fr"]);
    assert.deepEqual(value.missing, { fr: 0 });
  });

  // ---------- styles ----------
  const svelteFile = () => path.join(outDir, "chart.svelte");
  const selectHeadline = () =>
    jsx(`var d = app.activeDocument; d.selection = null;
      d.textFrames.getByName("headline").selected = true; return "";`);
  let headline = "";

  await test("styles: get_styles lists presets and the saved styles", async () => {
    const { isError, value } = await call("ai2svelte_get_styles");
    assert.equal(isError, false, JSON.stringify(value));
    assert.equal(value.shadows.length, 29);
    assert.ok(value.animations.some((a) => a.name === "heartBeat"));
    assert.match(value.styleText, /rebeccapurple/);
  });

  await test("styles: get_selector says what to do with nothing selected", async () => {
    jsx(`app.activeDocument.selection = null; return "";`);
    const { value } = await call("ai2svelte_get_selector");
    assert.equal(value.selector, "");
    assert.match(value.note, /Nothing is selected/);
  });

  await test("styles: get_selector returns the selector of the selected text", async () => {
    selectHeadline();
    const { value } = await call("ai2svelte_get_selector");
    assert.match(value.selector, /^#g-.*headline$/, JSON.stringify(value));
    assert.equal(value.selected[0].type, "TextFrame");
    headline = value.selector;
    // Illustrator marks the disposable test document dirty when selection changes.
    jsx(`app.activeDocument.save(); return "";`);
  });

  await test("styles: addStyles merges, keeps existing styles, and the SCSS compiles", async () => {
    const { isError, value } = await call("ai2svelte_export", {
      addStyles: `${headline} { @include shadow-gouda(#336699); @include animation-pulse(); animation: pulse 1s ease-in-out 0s infinite; }`,
    });
    assert.equal(isError, false, JSON.stringify(value));
    // merged, not replaced: the first test's rule is still there
    assert.match(value.styleText, /rebeccapurple/);
    assert.match(value.styleText, /shadow-gouda\(#336699\)/);
    const text = readFileSync(svelteFile(), "utf8");
    assert.match(text, /@mixin shadow-gouda\(/);
    assert.match(text, /@keyframes pulse/);
    // the element exists, so the selector we got from the panel's own logic matches
    assert.ok(
      text.replace(/<style[\s\S]*?<\/style>/, "").includes(headline.slice(1)),
      "selector matches an element",
    );
    const warnings = value.warnings.join("\n");
    assert.ok(
      !warnings.includes(`${headline},`) &&
        !new RegExp(`${headline}\\b(?!-)\\.`).test(warnings),
      warnings,
    );
    // a selector guessed instead of asked for is called out
    assert.match(warnings, /match nothing[^.]*#g-mcp-test-md-headline/);
    // the generated SCSS builds with the visual tests' own pipeline
    const work = path.join(WORK, "scss-build");
    mkdirSync(work, { recursive: true });
    writeFileSync(path.join(work, "chart.svelte"), text);
    writeFileSync(
      path.join(work, "entry.js"),
      readFileSync(
        path.join(rootDir, "scripts/visual-test/entry-template.js"),
        "utf8",
      ).replace("%%COMPONENT%%", "./chart.svelte"),
    );
    execFileSync(
      process.execPath,
      [
        path.join(rootDir, "src/server.cjs"),
        path.join(work, "entry.js"),
        path.join(work, "bundle.js"),
      ],
      { stdio: "pipe" },
    );
    const bundle = readFileSync(path.join(work, "bundle.js"), "utf8");
    assert.match(bundle, /pulse/);
    assert.match(bundle, /text-shadow/);
  });

  await test("styles: the same addStyles again changes nothing", async () => {
    const before = (await call("ai2svelte_get_styles")).value.styleText;
    const { value } = await call("ai2svelte_export", {
      addStyles: `${headline} { @include shadow-gouda(#336699); @include animation-pulse(); animation: pulse 1s ease-in-out 0s infinite; }`,
    });
    assert.equal(value.styleText, before);
    assert.equal((await call("ai2svelte_get_styles")).value.styleText, before);
  });

  await test("styles: bad includes are refused before anything is exported or saved", async () => {
    const before = (await call("ai2svelte_get_styles")).value.styleText;
    const mtime = statSync(svelteFile()).mtimeMs;
    const { isError, value } = await call("ai2svelte_export", {
      addStyles: `${headline} { @include shadow-GOUDA(red); @include animation-heartbeat(); }`,
    });
    assert.equal(isError, true);
    assert.match(
      value,
      /nothing was exported[\s\S]*"gouda"[\s\S]*hex colour|nothing was exported[\s\S]*GOUDA/,
    );
    assert.match(value, /heartBeat/);
    assert.equal(statSync(svelteFile()).mtimeMs, mtime, "component untouched");
    assert.equal((await call("ai2svelte_get_styles")).value.styleText, before);
  });

  // ---------- cleaning up ----------
  const exportedFiles = () =>
    readdirSync(outDir, { recursive: true }).map((f) =>
      path.join(outDir, String(f)),
    );
  const artboardImage = (ext) => path.join(outDir, `chart-mcp-test-md.${ext}`);
  const startCleanup = (args = {}) => {
    const id = nextId();
    return { id, result: call("ai2svelte_cleanup", args) };
  };

  await test("cleanup: dryRun lists the images from earlier formats and touches nothing", async () => {
    // Recreate an unchunked WebP after the chunked export removed the prior one.
    const webp = await call("ai2svelte_export", {
      settings: {
        image_format: "webp",
        image_chunk_width: null,
        image_chunk_height: null,
      },
    });
    assert.equal(webp.isError, false, JSON.stringify(webp.value));
    // jpg and webp artboard images from earlier runs; make png the latest
    const exported = await call("ai2svelte_export", {
      settings: { image_format: "png" },
    });
    assert.equal(exported.isError, false, JSON.stringify(exported.value));
    assert.ok(
      existsSync(artboardImage("jpg")) && existsSync(artboardImage("webp")),
    );
    const { isError, value } = await call("ai2svelte_cleanup", {
      dryRun: true,
    });
    assert.equal(isError, false, JSON.stringify(value));
    const files = value.candidates.map((c) => path.basename(c.file));
    assert.ok(files.includes("chart-mcp-test-md.jpg"), JSON.stringify(files));
    assert.ok(files.includes("chart-mcp-test-md.webp"), JSON.stringify(files));
    assert.ok(
      !files.includes("chart-mcp-test-md.png"),
      "the file in use is never offered",
    );
    assert.ok(!files.some((f) => f.endsWith(".svelte")));
    assert.deepEqual(value.deleted, []);
    assert.equal(dialogOpen(), false, "dryRun doesn't ask anyone");
    assert.ok(existsSync(artboardImage("jpg")));
  });

  await test("cleanup: the dialog lists the files, selects none, and Keep all deletes nothing", async () => {
    const { result } = startCleanup();
    await waitForDialog();
    const rows = dialogRows();
    assert.ok(
      rows.some((r) => r.endsWith("chart-mcp-test-md.jpg")),
      rows.join(),
    );
    assert.ok(
      dialogSelected().every((v) => !v),
      "nothing preselected",
    );
    clickDialog("Keep all");
    const { isError, value } = await result;
    assert.equal(isError, false, JSON.stringify(value));
    assert.deepEqual(value.deleted, []);
    assert.match(value.note, /cancelled/);
    assert.ok(
      existsSync(artboardImage("jpg")) && existsSync(artboardImage("webp")),
    );
  });

  await test("cleanup: Delete selected with nothing selected deletes nothing", async () => {
    const { result } = startCleanup();
    await waitForDialog();
    clickDialog("Delete selected");
    const { value } = await result;
    assert.deepEqual(value.deleted, []);
    assert.match(value.note, /selected nothing/);
    assert.ok(
      existsSync(artboardImage("jpg")) && existsSync(artboardImage("webp")),
    );
  });

  await test("cleanup: only the one file the user selects is deleted", async () => {
    const { result } = startCleanup();
    await waitForDialog();
    const rows = dialogRows();
    selectRow(rows.findIndex((r) => r.endsWith("chart-mcp-test-md.jpg")) + 1);
    clickDialog("Delete selected");
    const { isError, value } = await result;
    assert.equal(isError, false, JSON.stringify(value));
    assert.deepEqual(
      value.deleted.map((f) => path.basename(f)),
      ["chart-mcp-test-md.jpg"],
    );
    assert.ok(!existsSync(artboardImage("jpg")));
    assert.ok(existsSync(artboardImage("webp")), "the unselected file stays");
    assert.ok(existsSync(artboardImage("png")), "the file in use stays");
    assertLinksResolve(svelteFile());
  });

  await test("cleanup: the client cancelling the request closes the dialog and deletes nothing", async () => {
    const { id, result } = startCleanup();
    await waitForDialog();
    notify("notifications/cancelled", { requestId: id, reason: "test" });
    const { value } = await result;
    assert.deepEqual(value.deleted, []);
    for (let i = 0; i < 20 && dialogOpen(); i++)
      await new Promise((r) => setTimeout(r, 150));
    assert.equal(dialogOpen(), false, "the dialog went away with the request");
    assert.ok(existsSync(artboardImage("webp")));
  });

  await test("cleanup: select all deletes the rest, updates the history, and nothing in use goes", async () => {
    const { result } = startCleanup();
    await waitForDialog();
    await selectAll();
    clickDialog("Delete selected");
    const { isError, value } = await result;
    assert.equal(isError, false, JSON.stringify(value));
    assert.ok(
      value.deleted.some((f) => f.endsWith("chart-mcp-test-md.webp")),
      JSON.stringify(value),
    );
    assert.ok(!existsSync(artboardImage("webp")));
    assert.ok(existsSync(artboardImage("png")));
    assertLinksResolve(svelteFile());
    // the document's export history no longer lists them
    const again = await call("ai2svelte_cleanup", { dryRun: true });
    assert.deepEqual(again.value.candidates, []);
    assert.equal(
      exportedFiles().filter((f) => /chart-mcp-test-md\.(jpg|webp)$/.test(f))
        .length,
      0,
    );
  });

  await test("stdout carried only JSON-RPC (checked on every line)", async () => {
    const pong = await request("ping");
    assert.deepEqual(pong.result, {});
  });
} finally {
  if (dialogOpen()) clickDialog("Keep all");
  child.kill();
  closeOurs();
}

const failed = results.filter((r) => r[1] !== "ok");
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (docCount() !== docsBefore) console.log("warning: document count changed");
process.exit(failed.length ? 1 : 0);
