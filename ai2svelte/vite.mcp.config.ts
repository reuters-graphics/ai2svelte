// Builds the MCP server (src/mcp) into one Node file, .mcp-build/mcp/server.mjs;
// cep.config.ts copyAssets ships it in the extension as mcp/server.mjs.
// It reuses panel modules (cssUtils, exportManifest, rasterJobs), so the
// CEP-only imports they pull in are swapped for Node versions here.
import { defineConfig, type Plugin } from "vite";
import path from "path";

const shims = (): Plugin => ({
  name: "ai2svelte-mcp-shims",
  enforce: "pre",
  resolveId(source, importer) {
    // lib/cep/node: CEP's window.require -> Node built-ins
    if (/(^|\/)lib\/cep\/node$/.test(source)) return "\0cep-node";
    // cssUtils' readFile comes from the panel's utils.ts (CodeMirror, Svelte
    // stores, CSInterface): use the Node user-data reader instead
    if (source === "./utils" && importer?.endsWith("utils/cssUtils.ts")) {
      return path.resolve(__dirname, "src/mcp/userData.ts");
    }
  },
  load(id) {
    if (id === "\0cep-node") {
      return `export { default as fs } from "node:fs";
export { default as path } from "node:path";
export { default as zlib } from "node:zlib";
export { default as os } from "node:os";`;
    }
  },
});

export default defineConfig({
  plugins: [shims()],
  build: {
    ssr: path.resolve(__dirname, "src/mcp/main.ts"),
    outDir: ".mcp-build/mcp",
    emptyOutDir: true,
    target: "node20",
    minify: false,
    rollupOptions: {
      output: {
        entryFileNames: "server.mjs",
        inlineDynamicImports: true,
        // cssUtils reads window.cep at import to load the user's own
        // shadow/animation libraries; set before any module body runs
        banner: "#!/usr/bin/env node\nglobalThis.window ??= { cep: {} };",
      },
    },
  },
  ssr: { noExternal: true, target: "node" },
});
