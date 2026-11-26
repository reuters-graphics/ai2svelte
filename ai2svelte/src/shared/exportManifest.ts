export const EXPORT_MANIFEST_KEY = "ai2svelte-export-manifest";

export interface ExportManifest {
  schemaVersion: 1;
  files: string[];
  lastRunFiles?: string[];
}
