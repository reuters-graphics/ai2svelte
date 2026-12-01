// ai2svelte MCP server (stdio). Lets an AI client export the active
// Illustrator document to Svelte the way the panel's Run button does.
// Built by `pnpm build:mcp`; ships in the extension as mcp/server.mjs.
//
// ponytail: hand-rolled JSON-RPC over stdio (tools only) instead of the MCP
// SDK -- three tools don't need it. Switch to the SDK if we add resources,
// prompts or a second transport.
import path from "node:path";
import readline from "node:readline";
import {
  exportDocument,
  findEngine,
  getSelector,
  getSettings,
  getStyles,
  makeRunner,
  status,
  type ExportOptions,
  type Run,
} from "./ai2svelte";
import { version } from "../shared/shared";
import { cleanupUnused, type Confirm } from "./cleanup";
import {
  getText,
  setTranslations,
  type TranslationInput,
} from "./translations";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export const INSTRUCTIONS = `ai2svelte exports the active Adobe Illustrator document as a responsive Svelte component, the same as the Run button in the ai2svelte panel.

Preparing a document (use an Illustrator MCP server or the user's own edits):
- Each artboard is one breakpoint: it shows from its own width up (e.g. artboards 320, 600 and 1024 wide). Override with an artboard tag, e.g. "xl:1200".
- Text frames become live HTML text. Other artwork becomes an image (image_format setting).
- Tag a layer by ending its name with a tag: ":svg" (vector SVG), ":png24"/":webp" (separate raster image; prefer ":png24" to ":png", which is 8-bit and handles transparency poorly), ":div" / ":symbol" (rectangles and circles become divs), ":text"/":htext" (text settable from code), ":snippet" (placeholder filled with a Svelte snippet prop named after the layer).
- More artboard tags: "name:600,fixed" (fixed width, from 600px), "name:image_only".
- The document must be saved as .ai. Pass saveAs to save an unsaved document. In a Reuters Graphics project, save it in the project's project-files/ folder (e.g. <project>/project-files/chart.ai). If you don't know the project directory, ask the user for it rather than guessing.

Organising layers when you build or rearrange artwork (unless the user says otherwise):
- Simple flat vector art (bars, lines, axes, gridlines, icons, simple shapes) goes in a layer tagged ":svg", e.g. "chart:svg", so it stays sharp at any size.
- Leave in an untagged layer (it becomes part of the artboard image): photos, textures, gradients, effects and blend modes, and very complex vector art such as detailed maps with thousands of paths, which would make a large SVG. Use a ":png24" layer only when that art must be its own image (e.g. to animate it).
- Keep text frames in untagged layers: text inside a tagged layer is baked into that image instead of becoming live HTML text.
- Afterwards, check the layers (e.g. the Illustrator MCP's GetObjectStructure), and tell the user which tags you used and why.

Output paths are relative to the .ai file. The defaults fit a Reuters Graphics project with the .ai in project-files/: html_output_path "../src/lib/ai2svelte/", image_output_path "../src/statics/images/graphics/", and image_source_path "images/graphics/" (the URL the component loads images from, after its assetsPath prop). Keep them unless the user asks for other paths: a new document gets the user's default profile, which has these paths unless they changed it, so there's no need to pass them. Text in fonts the user hasn't mapped (Settings > Fonts in the panel) falls back to the page's default font. Settings and styles used for an export are saved into the document, so later exports and the panel reuse them.

Empty base images:
- For an artboard with no untagged artwork to rasterize into its base image (text and tagged layers are exported separately), set image_transparent to true so ai2svelte can skip the empty base image when all effective formats are PNG, PNG24 or WebP. This also avoids the browser decoding an unnecessary image.
- Set artboard_background to the document's background color when it is clear from the document. Use ai2svelte_export's settings override; settings are persisted by default. Don't pass persist: false unless the user asks not to save the settings.
- Do not guess the color. If it is unclear, ask the user before exporting. artboard_background applies to every artboard, so ask for one color when artboards have different backgrounds.
- Do not change image_format just to enable this optimization. JPG and SVG base exports are not skipped.

Styling (custom SCSS, the panel's Styles tab):
- ai2svelte_get_styles lists the shadow and animation presets (exact, case-sensitive names) and the document's current styles.
- To style an element, select it in Illustrator (the Illustrator MCP's SelectObjects), then call ai2svelte_get_selector for its CSS selector. Select one object at a time. Don't guess selectors: art inside untagged layers is part of the artboard image and has none.
- Add styles with ai2svelte_export's addStyles: it merges into the existing styles. styleText replaces all of them, so avoid it unless the user wants that.
- Shadows are text shadows: "@include shadow-<name>(#hex);" with a hex colour. Animations: "@include animation-<name>();" plus an "animation:" declaration (the preset's "animation" value). Anything else is plain CSS.
- Export checks the includes before running, and warns about selectors that match nothing in the output.

Cleaning up old files: export lists unusedFiles (images from earlier exports that the new output doesn't use) and never deletes them. ai2svelte_cleanup asks the user, in a dialog on their computer, which of them to delete; nothing is deleted unless they select it, and you can't choose for them. Offer it when unusedFiles isn't empty, say what you're asking, and report what the result says was deleted. Use dryRun to only list them.

Translating text (manual text translations; the panel's Text tab shows the same data):
1. ai2svelte_get_text lists the document's text, one entry per group of identical frames, with its signature and any translations. Styled runs are marked <n>...</n>, where n is a style from "styles" (font, size).
2. ai2svelte_set_translations saves translations by signature. Add the language first in the same call (addLanguages, a BCP 47 tag such as "fr" or "pt-BR"). Keep the <n>...</n> marks around the words that carry that style in the translation. Write numbers, units and names as the language does.
3. Translate every group: in a configured language, text with no translation renders blank. The result's "missing" counts what's left per language.
4. Export again (ai2svelte_export). The component shows a language through its lang prop, e.g. <Graphic lang="fr" />.
Machine translations need a fluent reviewer before publishing: say so, and point the user to the Text tab to review them. Don't change the Illustrator text itself for a translation; the source language comes from the document. The document must be saved as .ai first.

Docs: https://reuters-graphics.github.io/ai2svelte/users/ai2svelte-settings-reference/, https://reuters-graphics.github.io/ai2svelte/users/text-translations/`;

const object = (properties: object, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const TOOLS = [
  {
    name: "ai2svelte_status",
    description:
      "Check that Illustrator is running and the ai2svelte extension is installed, and describe the open documents.",
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: "ai2svelte_get_settings",
    description:
      "Read the ai2svelte export settings and styles for the active document: the ones saved in it by the last export, or the user's default profile if it was never exported.",
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: "ai2svelte_export",
    description:
      "Export the active Illustrator document to a Svelte component (like the panel's Run button). Saves the document. Returns the files written, errors and warnings. Can take minutes for large documents.",
    inputSchema: object({
      settings: {
        type: "object",
        description:
          'Settings to change for this export, merged over the saved ones, e.g. {"html_output_path": "out/", "image_format": "png"}. null removes a setting.',
        additionalProperties: true,
      },
      addStyles: {
        type: "string",
        description:
          "SCSS to add to the document's custom styles (the Styles tab), merged with what's there, e.g. '#g-headline { @include shadow-gouda(#000000); }'. Checked against the presets (see ai2svelte_get_styles) before anything is exported; a rule for an existing selector is merged into it.",
      },
      styleText: {
        type: "string",
        description:
          "Replaces ALL of the document's custom SCSS. To add styles use addStyles instead; don't pass both.",
      },
      saveAs: {
        type: "string",
        description:
          "Absolute .ai path to save the document to first. Required if it isn't saved as .ai yet.",
      },
      persist: {
        type: "boolean",
        description:
          "Save the settings and styles into the document, as the panel does (default true).",
      },
      timeoutSeconds: {
        type: "number",
        description: "Stop the export after this long (default 600).",
      },
    }),
    annotations: { destructiveHint: false, idempotentHint: true },
  },
  {
    name: "ai2svelte_get_styles",
    description:
      "The shadow and animation presets you can use in custom styles (with their exact, case-sensitive names and usage), and the active document's current custom SCSS.",
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: "ai2svelte_get_selector",
    description:
      "The CSS selector the exported element gets for whatever is selected in Illustrator (select it first, e.g. with the Illustrator MCP's SelectObjects). Use it in styles instead of guessing selectors.",
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: "ai2svelte_cleanup",
    description:
      "Delete image files left over from earlier exports that the latest output no longer uses. The USER is asked, in a dialog on their computer, which of the listed files to delete: nothing is deleted unless they select it, and you can't answer for them. Cancelling or closing the dialog deletes nothing. Use dryRun to only list the files. Never claim files were deleted unless the result says so.",
    inputSchema: object({
      dryRun: {
        type: "boolean",
        description:
          "Only list the unused files; don't ask the user or delete anything.",
      },
    }),
    annotations: { destructiveHint: true, idempotentHint: false },
  },
  {
    name: "ai2svelte_get_text",
    description:
      "List the active document's text for translation: one entry per group of identical text frames, with its signature, source text (<n>...</n> marks styled runs), translations per language (null if missing), and the missing count per language.",
    inputSchema: object({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: "ai2svelte_set_translations",
    description:
      "Save manual text translations into the document (as the panel's Text tab does): add languages and set translations by signature from ai2svelte_get_text. Empty text removes a translation. All or nothing: if any entry is invalid, nothing is saved. Returns what's still missing per language. Export again to use them.",
    inputSchema: object({
      addLanguages: {
        type: "array",
        items: { type: "string" },
        description: 'BCP 47 tags to add, e.g. ["fr", "pt-BR"].',
      },
      translations: {
        type: "array",
        items: object(
          {
            signature: { type: "string" },
            language: { type: "string" },
            text: {
              type: "string",
              description:
                "The translation, keeping the source's <n>...</n> style marks.",
            },
          },
          ["signature", "language", "text"],
        ),
      },
    }),
    annotations: { destructiveHint: false, idempotentHint: true },
  },
];

type Message = {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};

class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

const text = (value: unknown, isError = false) => ({
  content: [
    {
      type: "text",
      text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
    },
  ],
  ...(isError ? { isError: true } : {}),
});

export function createHandler(
  getEngine: () => string,
  getRun?: (engine: string) => Run,
  // tests pass a stand-in for the confirmation dialog; production never does
  confirm?: Confirm,
) {
  // Illustrator runs one script at a time: queue tool calls
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>) => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };

  async function callTool(
    name: string,
    args: ExportOptions & TranslationInput & { dryRun?: boolean } = {},
    signal?: AbortSignal,
  ) {
    if (!TOOLS.some((t) => t.name === name)) {
      throw new RpcError(-32602, `Unknown tool: ${name}`);
    }
    try {
      const engine = getEngine();
      const run = (getRun ?? makeRunner)(engine);
      // waits for the user, so it isn't queued as a whole: only its steps that
      // talk to Illustrator are
      if (name === "ai2svelte_cleanup") {
        return text(
          await cleanupUnused(run, {
            dryRun: args.dryRun,
            signal,
            exclusive: serial,
            ...(confirm ? { confirm } : {}),
          }),
        );
      }
      return await serial(async () => {
        if (name === "ai2svelte_status") return text(await status(engine, run));
        if (name === "ai2svelte_get_settings")
          return text(await getSettings(run));
        if (name === "ai2svelte_get_styles") return text(await getStyles(run));
        if (name === "ai2svelte_get_selector")
          return text(await getSelector(run));
        if (name === "ai2svelte_get_text") return text(await getText(run));
        if (name === "ai2svelte_set_translations")
          return text(await setTranslations(run, args));
        const result = await exportDocument(
          run,
          args,
          // the panel's encoder files, shipped beside jsx/ in the extension
          path.join(path.dirname(engine), "..", "webp"),
        );
        return text(result, !result.ok);
      });
    } catch (error) {
      return text(error instanceof Error ? error.message : String(error), true);
    }
  }

  return async function handle(msg: Message, signal?: AbortSignal) {
    switch (msg.method) {
      case "initialize": {
        const asked = msg.params?.protocolVersion;
        return {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked)
            ? asked
            : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: "ai2svelte", version },
          instructions: INSTRUCTIONS,
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: TOOLS };
      case "tools/call":
        return callTool(msg.params?.name, msg.params?.arguments, signal);
      default:
        throw new RpcError(-32601, `Method not found: ${msg.method}`);
    }
  };
}

export function serve(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
  handle: (
    msg: Message,
    signal?: AbortSignal,
  ) => Promise<unknown> = createHandler(findEngine),
) {
  const send = (msg: object) => output.write(JSON.stringify(msg) + "\n");
  const lines = readline.createInterface({ input });
  // requests being worked on, so the client can cancel one (e.g. a dialog
  // waiting for the user): cancelling is always "no"
  const inflight = new Map<string | number, AbortController>();
  lines.on("line", async (line) => {
    if (!line.trim()) return;
    let msg: Message;
    try {
      msg = JSON.parse(line);
    } catch {
      return send({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
    }
    if (msg.id === undefined || msg.id === null) {
      if (msg.method === "notifications/cancelled") {
        inflight.get(msg.params?.requestId)?.abort();
      }
      return;
    }
    const controller = new AbortController();
    inflight.set(msg.id, controller);
    try {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: await handle(msg, controller.signal),
      });
    } catch (error) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: error instanceof RpcError ? error.code : -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    } finally {
      inflight.delete(msg.id);
    }
  });
  return lines;
}
