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
  getSettings,
  makeRunner,
  status,
  type ExportOptions,
  type Run,
} from "./ai2svelte";
import { version } from "../shared/shared";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export const INSTRUCTIONS = `ai2svelte exports the active Adobe Illustrator document as a responsive Svelte component, the same as the Run button in the ai2svelte panel.

Preparing a document (use an Illustrator MCP server or the user's own edits):
- Each artboard is one breakpoint: it shows from its own width up (e.g. artboards 320, 600 and 1024 wide). Override with an artboard tag, e.g. "xl:1200".
- Text frames become live HTML text. Other artwork becomes an image (image_format setting).
- Tag a layer by ending its name with a tag: ":svg" (vector SVG), ":png"/":png24"/":webp" (separate raster image), ":div" / ":symbol" (rectangles and circles become divs), ":text"/":htext" (text settable from code), ":snippet" (placeholder filled with a Svelte snippet prop named after the layer).
- More artboard tags: "name:600,fixed" (fixed width, from 600px), "name:image_only".
- The document must be saved as .ai. Pass saveAs to save an unsaved document.

Output paths (html_output_path, image_output_path) are relative to the .ai file. image_source_path is the URL the component loads images from, after its assetsPath prop (default "images/graphics/"); set it to "" to use image_output_path. Text in fonts the user hasn't mapped (Settings > Fonts in the panel) falls back to the page's default font. Settings and styles used for an export are saved into the document, so later exports and the panel reuse them.
Docs: https://reuters-graphics.github.io/ai2svelte/users/ai2svelte-settings-reference/`;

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
      styleText: {
        type: "string",
        description:
          "Replace the document's custom SCSS (the Styles tab), e.g. '#g-box { @include shadow-soft(#000); }'.",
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
) {
  // Illustrator runs one script at a time: queue tool calls
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>) => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };

  async function callTool(name: string, args: ExportOptions = {}) {
    if (!TOOLS.some((t) => t.name === name)) {
      throw new RpcError(-32602, `Unknown tool: ${name}`);
    }
    try {
      const engine = getEngine();
      const run = (getRun ?? makeRunner)(engine);
      return await serial(async () => {
        if (name === "ai2svelte_status") return text(await status(engine, run));
        if (name === "ai2svelte_get_settings")
          return text(await getSettings(run));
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

  return async function handle(msg: Message) {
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
        return callTool(msg.params?.name, msg.params?.arguments);
      default:
        throw new RpcError(-32601, `Method not found: ${msg.method}`);
    }
  };
}

export function serve(
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
  handle: (msg: Message) => Promise<unknown> = createHandler(findEngine),
) {
  const send = (msg: object) => output.write(JSON.stringify(msg) + "\n");
  const lines = readline.createInterface({ input });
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
    if (msg.id === undefined || msg.id === null) return; // notification
    try {
      send({ jsonrpc: "2.0", id: msg.id, result: await handle(msg) });
    } catch (error) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: error instanceof RpcError ? error.code : -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  });
  return lines;
}
