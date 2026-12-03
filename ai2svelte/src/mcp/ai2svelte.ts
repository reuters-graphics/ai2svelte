// Runs the panel's export flow (RunButton.svelte's runExport) without the
// panel: reads settings/styles from the document, builds the same CSS string,
// calls the engine's runAi2Svelte, then saves settings and the cleanup
// manifest back to the document. Talks to Illustrator by running a .jsx file
// (AppleScript `do javascript` on macOS, COM DoJavaScriptFile on Windows),
// the same channel scripts/visual-test/generate.mjs uses.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defaultOptions } from "@jsquash/webp/meta";
import {
  findMissingStyles,
  generateAllMixins,
  parseCSS,
} from "../js/main/utils/cssUtils";
import {
  findUnreferencedAssets,
  mergeExportManifest,
  parseExportManifest,
  pruneExportManifest,
  resolveOutputPaths,
} from "../js/main/utils/exportManifest";
import {
  processRasterJobs,
  type Encode,
  type RasterJob,
} from "../js/main/utils/rasterJobs";
import { canonicalizeLanguageTag } from "../js/main/utils/languages";
import {
  canonicalizeTextTranslationStore,
  parseTextTranslationStore,
} from "../shared/textTranslations";
import { ns, version } from "../shared/shared";
import type { ExportManifest } from "../shared/exportManifest";
import defaultProfile from "../js/main/Tabs/data/default-profile.json";
import { readFile, writeFile } from "./userData";
import {
  listPresets,
  mergeStyles,
  unmatchedSelectors,
  validateStyles,
} from "./styles";
import { decodePng } from "./png";

type Settings = Record<string, unknown>;
/** Runs ExtendScript `body` (a function body; `A` is the engine namespace). */
export type Run = (body: string, timeoutSeconds?: number) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const literal = (value: unknown) =>
  (JSON.stringify(value) ?? "undefined").replace(
    /[\u007f-\uffff]/g,
    (char) => "\\u" + ("0000" + char.charCodeAt(0).toString(16)).slice(-4),
  );

// ---------- finding the engine ----------

export function findEngine(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const ext = path.join("Adobe", "CEP", "extensions", ns, "jsx", "index.js");
  const candidates = [
    process.env.AI2SVELTE_JSX,
    path.join(here, "..", "jsx", "index.js"), // <extension>/mcp/server.mjs
    ...(process.platform === "win32"
      ? [
          path.join(process.env.APPDATA || "", ext),
          path.join(
            process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
            "Common Files",
            ext,
          ),
        ]
      : [
          path.join(os.homedir(), "Library", "Application Support", ext),
          path.join("/Library", "Application Support", ext),
        ]),
  ];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) {
    throw new Error(
      "Couldn't find the ai2svelte extension. Install it, or set AI2SVELTE_JSX to its jsx/index.js.",
    );
  }
  return found;
}

export function extensionVersion(engine: string) {
  try {
    const manifest = fs.readFileSync(
      path.join(path.dirname(engine), "..", "CSXS", "manifest.xml"),
      "utf8",
    );
    return manifest.match(/ExtensionBundleVersion="([^"]+)"/)?.[1] ?? null;
  } catch {
    return null;
  }
}

// ---------- talking to Illustrator ----------

const exec = (cmd: string, args: string[], timeoutMs: number) =>
  new Promise<string>((resolve, reject) =>
    execFile(
      cmd,
      args,
      { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" },
      (error, stdout, stderr) =>
        error
          ? reject(new Error((stderr || error.message).trim()))
          : resolve(stdout),
    ),
  );

export function makeRunner(engine: string): Run {
  return async (body, timeoutSeconds = 120) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai2svelte-mcp-"));
    const file = path.join(dir, "run.jsx");
    // JSON comes from the engine bundle (ExtendScript has none of its own)
    fs.writeFileSync(
      file,
      `$.evalFile(${literal(engine)});
var A = $[${literal(ns)}];
var __out;
try { __out = { ok: true, value: (function () {\n${body}\n})() }; }
catch (e) { __out = { ok: false, error: String((e && e.message) || e), name: e && e.name ? String(e.name) : "" }; }
JSON.stringify(__out);`,
    );
    try {
      const ms = (timeoutSeconds + 30) * 1000;
      const stdout =
        process.platform === "win32"
          ? // ponytail: untested on Windows; GetActiveObject (Windows PowerShell 5.1) won't launch Illustrator
            await exec(
              "powershell.exe",
              [
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ` +
                  `try { $ai = [Runtime.InteropServices.Marshal]::GetActiveObject('Illustrator.Application') } catch { throw 'Illustrator is not running.' }; ` +
                  `$ai.DoJavaScriptFile('${file.replace(/'/g, "''")}')`,
              ],
              ms,
            )
          : await exec(
              "osascript",
              [
                "-e",
                `if application id "com.adobe.illustrator" is not running then error "Illustrator is not running."
with timeout of ${timeoutSeconds} seconds
tell application id "com.adobe.illustrator" to do javascript (POSIX file ${literal(file)})
end timeout`,
              ],
              ms,
            );
      let out;
      try {
        out = JSON.parse(stdout.trim());
      } catch {
        throw new Error(`Unexpected reply from Illustrator: ${stdout.trim()}`);
      }
      if (!out.ok) {
        const failure = new Error(out.error);
        // named host errors (document changed, save refused) stay recognizable
        if (out.name && out.name !== "Error") failure.name = out.name;
        throw failure;
      }
      return out.value;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

// ---------- settings ----------

const newerOrEqual = (v: string, than: string) => {
  const a = v.split(".").map(Number);
  const b = than.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
};

const isEmpty = (o: unknown) =>
  !o || typeof o !== "object" || Object.keys(o).length === 0;

/**
 * Settings the panel would export with: the document's saved settings (with
 * utils.ts dropStaleSettings' migrations), else the user's default profile,
 * else the built-in default. `overrides` are merged on top; null removes a key.
 */
export function resolveSettings(
  saved: Settings | null | undefined,
  savedVersion: string | undefined,
  overrides: Settings = {},
) {
  let settings: Settings;
  let source: "document" | "profile" | "default";
  if (!isEmpty(saved)) {
    settings = { ...saved };
    source = "document";
    if ("png_transparent" in settings) {
      if (!("image_transparent" in settings))
        settings.image_transparent = settings.png_transparent;
      delete settings.png_transparent;
    }
    if (!savedVersion || !newerOrEqual(savedVersion, "1.0.10"))
      delete settings.use_lazy_loader;
  } else {
    const profiles = readFile("user-profiles.json") as Record<
      string,
      Settings
    > | null;
    source = profiles?.default ? "profile" : "default";
    settings = { ...(profiles?.default ?? defaultProfile.default) };
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete settings[key];
    else settings[key] = value;
  }
  return { settings, source };
}

// ---------- reading the document ----------

export type DocumentState = {
  name: string;
  identity: string;
  // the host's name for this open document ("session-N"); unlike the path it
  // tells a reopened file from the one this call started with
  sessionIdentity: string;
  path: string;
  saved: boolean;
  aiSettings: Settings;
  styleText: string;
  savedVersion?: string;
  lastSaved?: number;
  revision: string;
  translations: unknown;
  manifest: unknown;
};

export async function readDocument(
  run: Run,
  saveAs?: string,
): Promise<DocumentState> {
  let save = "";
  if (saveAs) {
    if (!/\.ai$/i.test(saveAs) || !path.isAbsolute(saveAs)) {
      throw new Error("saveAs must be an absolute path ending in .ai");
    }
    // Folder.create fails through symlinks (e.g. /tmp), so make it here
    fs.mkdirSync(path.dirname(saveAs), { recursive: true });
    save = `A.prepareOriginalForSave(A.getSettingsDocumentIdentity());
var o = new IllustratorSaveOptions(); o.pdfCompatible = false;
doc.saveAs(new File(${literal(saveAs)}), o);`;
  }
  const doc = await run(`
if (!app.documents.length) throw new Error("No document is open in Illustrator.");
var doc = app.activeDocument;
${save}
var t = A.fetchTextTranslationDocument();
var s = A.fetchDocumentSettings();
if (!s || s.identity !== A.getSettingsDocumentIdentity()) {
  throw new Error("The active document changed while reading its settings.");
}
return {
  name: String(doc.name),
  saved: doc.saved,
  sessionIdentity: s.identity,
  identity: t.identity,
  path: t.path,
  translations: t.data,
  aiSettings: s.settings,
  css: s.css,
  savedVersion: s.version && s.version.version,
  lastSaved: s.lastSaved && s.lastSaved.time,
  revision: s.revision,
  manifest: t.identity ? A.getExportManifest(t.identity) : null
};`);
  return validateSnapshot(doc);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

// Nothing read from the document is repaired into a default: an unreadable
// field would otherwise be saved back as blank settings or a blank stylesheet.
function validateSnapshot(raw: unknown): DocumentState {
  const doc = raw as Record<string, unknown> | null;
  const fail = (what: string): never => {
    throw new Error(
      `The document's ${what} could not be read safely. Nothing was exported or saved.`,
    );
  };
  if (!isPlainObject(doc)) return fail("settings snapshot");
  if (!isPlainObject(doc.aiSettings)) fail("saved settings");
  const css = doc.css;
  if (!isPlainObject(css)) fail("saved styles");
  const cssFields = css as Record<string, unknown>;
  if ("styleText" in cssFields && typeof cssFields.styleText !== "string") {
    fail("saved styles");
  }
  if (typeof doc.revision !== "string") fail("settings revision");
  if (typeof doc.sessionIdentity !== "string" || !doc.sessionIdentity) {
    fail("session identity");
  }
  if (typeof doc.name !== "string" || typeof doc.path !== "string") {
    fail("name");
  }
  const version = doc.savedVersion;
  if (
    version !== undefined &&
    version !== null &&
    typeof version !== "string"
  ) {
    fail("saved version");
  }
  const rest: Partial<typeof doc> = { ...doc };
  delete rest.css;
  return {
    ...(rest as Omit<DocumentState, "styleText">),
    styleText: (cssFields.styleText as string | undefined) ?? "",
    savedVersion: (version as string | null | undefined) ?? undefined,
  } as DocumentState;
}

const requireAiFile = (doc: DocumentState) => {
  if (!doc.identity || !/\.ai$/i.test(doc.name)) {
    throw new Error(
      `"${doc.name}" isn't saved as an Illustrator (.ai) file. Pass saveAs with an absolute .ai path.`,
    );
  }
};

// ---------- exporting ----------

// The panel's own WebP encoder (@jsquash/webp's Emscripten build, shipped in
// the extension's webp/ folder: see rasterJobs.ts), loaded from disk for Node.
export async function loadWebpEncoder(dir: string): Promise<Encode> {
  const glue = (
    await import(
      /* @vite-ignore */ pathToFileURL(path.join(dir, "webp_enc.js")).href
    )
  ).default;
  const codec = await glue({
    wasmBinary: fs.readFileSync(path.join(dir, "webp_enc.wasm")),
  });
  return async (img, quality) => {
    const out = codec.encode(img.data, img.width, img.height, {
      ...defaultOptions,
      quality,
    });
    if (!out) throw new Error("WebP encoding failed");
    return new Uint8Array(out);
  };
}

export type ExportOptions = {
  settings?: Settings;
  /** Replaces ALL of the document's custom SCSS. */
  styleText?: string;
  /** SCSS merged into the document's existing styles. */
  addStyles?: string;
  saveAs?: string;
  persist?: boolean;
  timeoutSeconds?: number;
};

type EngineResult = {
  outputFiles?: string[];
  errors: string[];
  warnings?: string[];
  feedback?: string[];
  missingFontFamilies?: string[];
  rasterJobs?: RasterJob[];
};

const isStringArray = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

// A missing or malformed result is a failed export, never a successful one.
function validateEngineResult(value: unknown): EngineResult {
  const result = value as Record<string, unknown> | null | undefined;
  if (
    !isPlainObject(result) ||
    !isStringArray(result.errors) ||
    (result.outputFiles !== undefined && !isStringArray(result.outputFiles)) ||
    (result.warnings !== undefined && !isStringArray(result.warnings)) ||
    (result.feedback !== undefined && !isStringArray(result.feedback)) ||
    (result.missingFontFamilies !== undefined &&
      !isStringArray(result.missingFontFamilies)) ||
    (result.rasterJobs !== undefined && !Array.isArray(result.rasterJobs))
  ) {
    throw new Error(
      "The export engine returned no valid result, so the export is treated as failed. Saved settings and styles were not changed. Check the files in the output folder before retrying.",
    );
  }
  return result as unknown as EngineResult;
}

export async function exportDocument(
  run: Run,
  options: ExportOptions = {},
  webpDir?: string,
) {
  const doc = await readDocument(run, options.saveAs);
  requireAiFile(doc);
  const { settings } = resolveSettings(
    doc.aiSettings,
    doc.savedVersion,
    options.settings,
  );
  if (options.styleText !== undefined && options.addStyles !== undefined) {
    throw new Error(
      "Pass either addStyles (merged into the existing styles) or styleText (replaces all of them), not both.",
    );
  }
  // what the agent wrote must be sound before anything is exported or saved;
  // styles already in the document only ever produce warnings
  const written = options.addStyles ?? options.styleText;
  if (written !== undefined) {
    const problems = validateStyles(written);
    if (problems.length) {
      throw new Error(
        `The styles weren't applied and nothing was exported:\n- ${problems.join("\n- ")}`,
      );
    }
  }
  const styleSource =
    options.addStyles !== undefined
      ? mergeStyles(doc.styleText, options.addStyles)
      : (options.styleText ?? doc.styleText);
  const styles = await parseCSS(styleSource);
  const css =
    generateAllMixins(styles) + "\n" + (styles.root?.toString() || "");
  const missingStyles = findMissingStyles(styles);
  const userSettings = (readFile("user-settings.json") ?? {}) as {
    fontsConfig?: Record<string, string>;
  };
  const textTranslations = canonicalizeTextTranslationStore(
    parseTextTranslationStore(doc.translations),
    canonicalizeLanguageTag,
  );
  const timeoutSeconds = options.timeoutSeconds ?? 600;
  const arg = {
    // the completion alert is modal; errors come back in the result instead
    settings: { ...settings, show_completion_dialog_box: false },
    code: { css, fontsConfig: userSettings.fontsConfig ?? {} },
    textTranslations,
    timeoutSeconds,
    silent: true,
  };
  // Never authorizes saving the original: the engine itself saves an unsaved
  // document after exporting, so a dirty one is refused unless saveAs just
  // saved it (that is the caller's explicit consent for this file).
  const result = validateEngineResult(
    await run(
      `return A.runAi2Svelte(${literal(arg)}, ${literal(doc.identity)}, ${literal(doc.sessionIdentity)}, false, ${literal(doc.revision)});`,
      timeoutSeconds + 60,
    ),
  );

  const warnings = [...(result.warnings ?? [])];
  if (!result.errors.length) {
    const components = (result.outputFiles ?? [])
      .filter((f) => /\.svelte$/i.test(f) && fs.existsSync(f))
      .map((f) => fs.readFileSync(f, "utf8"));
    const unmatched = unmatchedSelectors(
      styles.root?.toString() ?? "",
      components,
    );
    if (unmatched.length) {
      warnings.push(
        `These style selectors match nothing in the exported component: ${unmatched.join(", ")}. Select the element in Illustrator and call ai2svelte_get_selector for the right one.`,
      );
    }
  }
  if (missingStyles.length) {
    warnings.push(
      `Missing styles in your local library (exported as empty styles): ${missingStyles.join(", ")}`,
    );
  }
  // the panel's image pass (WebP, empty tiles, opaque png24 tiles), with a
  // Node PNG decoder and the WebP encoder from disk instead of the browser's
  const jobs = result.rasterJobs ?? [];
  let encode: Encode | undefined;
  if (webpDir && jobs.some((j) => j.format === "webp")) {
    encode = await loadWebpEncoder(webpDir).catch((error) => {
      console.error("[ai2svelte] couldn't load the WebP encoder:", error);
      return undefined;
    });
  }
  const images = await processRasterJobs(jobs, undefined, {
    decode: async (file) => decodePng(fs.readFileSync(file)),
    encode,
  });
  // same messages as the engine's finishExport
  if (images.failed.length) {
    warnings.push(
      `${images.failed.length} image(s) couldn't be processed; their exported PNGs were kept`,
    );
  }
  if (images.keptAsPng) {
    warnings.push(
      `WebP encoding isn't available: ${images.keptAsPng} image(s) were saved as PNG instead`,
    );
  }
  const outputFiles = [
    ...new Set([...(result.outputFiles ?? []), ...images.outputFiles]),
  ]
    // "project-files/../src/x" -> "src/x": these go back to the user as is
    .map((f) => path.resolve(f))
    .filter((f) => fs.existsSync(f));

  // cleanup manifest, as RunButton keeps it: files from earlier exports that
  // the new .svelte no longer references are reported, never deleted
  let unusedFiles: string[] = [];
  const previous = parseExportManifest(doc.manifest);
  let nextManifest: ExportManifest | null = null;
  if (previous) {
    const present = pruneExportManifest(previous, doc.path, (f) =>
      fs.existsSync(f),
    );
    nextManifest = mergeExportManifest(present, outputFiles, doc.path);
    const svelteFiles = (result.outputFiles ?? []).filter((f) =>
      f.toLowerCase().endsWith(".svelte"),
    );
    if (!result.errors.length && svelteFiles.length) {
      unusedFiles = findUnreferencedAssets(
        resolveOutputPaths(present.files, doc.path),
        svelteFiles.map((f) => fs.readFileSync(f, "utf8")),
      );
    }
  }

  const missingFontFamilies = result.missingFontFamilies ?? [];
  const exportSucceeded = !result.errors.length && images.failed.length === 0;
  let persistence:
    | { state: "unchanged" | "committed" | "unknown"; reason?: string }
    | { state: "not-requested" } = { state: "not-requested" };
  if (exportSucceeded && options.persist !== false) {
    const values: Record<string, unknown> = {
      "ai-settings": settings,
      "css-settings": { styleText: styles.root?.toString() || "" },
      version: { version },
      lastSaved: { time: Date.now() },
    };
    if (nextManifest) values["ai2svelte-export-manifest"] = nextManifest;
    persistence = await commitMetadata(run, values, doc);
    if (persistence.state !== "committed") {
      warnings.push(
        persistence.state === "unknown"
          ? `Export files completed, but the saved-settings state is unknown (${persistence.reason ?? "the write could not be verified"}); inspect the document before retrying.`
          : `Export files completed, but the document's older saved settings and styles were kept (${persistence.reason ?? "the document metadata changed externally"}). The attempted configuration was not saved.`,
      );
    }
  } else if (!exportSucceeded && options.persist !== false) {
    warnings.push(
      "The export did not finish, so the document's older saved settings and styles were kept unchanged. Files already written to the output folder were not removed.",
    );
  }
  // preferences follow a committed save (or an explicit persist:false run)
  if (
    exportSucceeded &&
    (options.persist === false || persistence.state === "committed") &&
    missingFontFamilies.length
  ) {
    const fontsConfig = { ...(userSettings.fontsConfig ?? {}) };
    for (const family of missingFontFamilies) fontsConfig[family] ??= "";
    writeFile("user-settings.json", { ...userSettings, fontsConfig });
  }

  return {
    ok:
      exportSucceeded &&
      (options.persist === false || persistence.state === "committed"),
    persistence,
    document: doc.path,
    outputFiles,
    errors: result.errors,
    warnings,
    information: result.feedback ?? [],
    missingFontFamilies,
    unusedFiles,
    settings,
    // the document's custom SCSS now, when this call changed it
    ...(written !== undefined
      ? { styleText: styles.root?.toString() ?? "" }
      : {}),
  };
}

// The final write is bound to this document's session and saved path, so a
// switch or a reopened file is refused before any property is touched. A
// refusal is a clean "unchanged"; anything else cannot be verified.
async function commitMetadata(
  run: Run,
  values: Record<string, unknown>,
  doc: DocumentState,
) {
  try {
    const transaction = (await run(`
var t = A.setSettingsTransaction(
  ${literal(values)},
  ${literal(doc.sessionIdentity)},
  ${literal(doc.revision)},
  ${literal(doc.path)}
);
return t;`)) as {
      state: "unchanged" | "committed" | "unknown";
      reason?: string;
    } | null;
    if (
      !transaction ||
      !["unchanged", "committed", "unknown"].includes(transaction.state)
    ) {
      return {
        state: "unknown" as const,
        reason: "the host returned no verifiable result",
      };
    }
    return transaction;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return error instanceof Error && error.name === "DocumentChangedError"
      ? { state: "unchanged" as const, reason: message }
      : { state: "unknown" as const, reason: message };
  }
}

/** The shadow and animation presets, and the document's current custom styles. */
export async function getStyles(run: Run) {
  const doc = await readDocument(run);
  return {
    document: doc.path || doc.name,
    styleText: doc.styleText,
    ...listPresets(),
  };
}

/**
 * The CSS selector the exported element gets for whatever is selected in
 * Illustrator: the panel's own logic (the Styles tab's "detect identifier").
 */
export async function getSelector(run: Run): Promise<{
  selector: string;
  selected: { name: string; type: string; layer: string }[];
  note?: string;
}> {
  const result = (await run(`
if (!app.documents.length) throw new Error("No document is open in Illustrator.");
var sel = app.activeDocument.selection;
var items = [];
try {
  for (var i = 0; i < sel.length; i++) {
    var layer = "";
    try { layer = String(sel[i].layer.name); } catch (e) {}
    items.push({ name: String(sel[i].name), type: String(sel[i].typename), layer: layer });
  }
} catch (e) {}
return { selector: A.fetchSelectedItems() || "", selected: items };`)) as {
    selector: string;
    selected: { name: string; type: string; layer: string }[];
  };
  if (!result.selected.length) {
    return {
      ...result,
      note: "Nothing is selected in Illustrator. Select the object first (the Illustrator MCP's SelectObjects).",
    };
  }
  if (!result.selector) {
    return {
      ...result,
      note: "No selector for this selection: it isn't an element in the export (e.g. it's art inside an untagged layer, which becomes part of the artboard image). Select a text frame, a whole layer, or an object in a :div/:symbol/:svg layer.",
    };
  }
  if (result.selected.length > 1) {
    return {
      ...result,
      note: "Several objects are selected; the selector is for the first one. Select one object at a time.",
    };
  }
  return result;
}

export async function getSettings(run: Run) {
  const doc = await readDocument(run);
  const { settings, source } = resolveSettings(
    doc.aiSettings,
    doc.savedVersion,
  );
  return {
    document: doc.path || doc.name,
    savedAsAi: !!doc.identity && /\.ai$/i.test(doc.name),
    source,
    settings,
    styleText: doc.styleText,
    lastSaved: doc.lastSaved ? new Date(doc.lastSaved).toISOString() : null,
  };
}

export async function status(engine: string, run: Run) {
  const base = {
    server: version,
    extension: extensionVersion(engine),
    engine,
  };
  try {
    const doc = await run(`
var docs = [];
for (var i = 0; i < app.documents.length; i++) docs.push(String(app.documents[i].name));
if (!app.documents.length) return { illustrator: String(app.version), documents: docs, active: null };
var d = app.activeDocument;
var t = A.fetchTextTranslationDocument();
var s = t.identity ? A.getVariable("ai-settings") : {};
var has = false;
for (var k in s) { has = true; break; }
return { illustrator: String(app.version), documents: docs, active: {
  name: String(d.name), path: t.path, saved: d.saved, artboards: d.artboards.length,
  layers: d.layers.length, hasSavedSettings: has } };`);
    return { ...base, running: true, ...doc };
  } catch (error) {
    return {
      ...base,
      running: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
