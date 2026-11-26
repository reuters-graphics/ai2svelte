import { path } from "../../lib/cep/node";
import type { ExportManifest } from "../../../shared/exportManifest";

const isStoredRelativePath = (value: string) =>
  value.length > 0 &&
  !value.startsWith("/") &&
  !value.startsWith("\\") &&
  !/^[a-zA-Z]:[\\/]/.test(value);

export function parseExportManifest(value: unknown): ExportManifest | null {
  if (
    value === null ||
    value === undefined ||
    (typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0)
  ) {
    return { schemaVersion: 1, files: [] };
  }
  if (typeof value !== "object" || Array.isArray(value)) return null;

  const manifest = value as Partial<ExportManifest>;
  if (
    manifest.schemaVersion !== 1 ||
    !Array.isArray(manifest.files) ||
    !manifest.files.every(
      (file) => typeof file === "string" && isStoredRelativePath(file),
    ) ||
    (manifest.lastRunFiles !== undefined &&
      (!Array.isArray(manifest.lastRunFiles) ||
        !manifest.lastRunFiles.every(
          (file) => typeof file === "string" && isStoredRelativePath(file),
        )))
  ) {
    return null;
  }
  return {
    schemaVersion: 1,
    files: [...new Set(manifest.files as string[])],
    ...(manifest.lastRunFiles !== undefined
      ? { lastRunFiles: [...new Set(manifest.lastRunFiles)] }
      : {}),
  };
}

export function relativeOutputPaths(files: string[], documentPath: string) {
  const documentDirectory = path.dirname(documentPath);
  return [
    ...new Set(
      files
        .map((file) => path.relative(documentDirectory, path.resolve(file)))
        .filter((file) => file && !path.isAbsolute(file))
        .map((file) => file.split(path.sep).join("/")),
    ),
  ];
}

export function resolveOutputPaths(files: string[], documentPath: string) {
  const documentDirectory = path.dirname(documentPath);
  return files.map((file) =>
    path.resolve(documentDirectory, ...file.split("/")),
  );
}

export function mergeExportManifest(
  previous: ExportManifest,
  outputFiles: string[],
  documentPath: string,
): ExportManifest {
  const lastRunFiles = relativeOutputPaths(outputFiles, documentPath);
  return {
    schemaVersion: 1,
    files: [...new Set([...previous.files, ...lastRunFiles])],
    lastRunFiles,
  };
}

export function pruneExportManifest(
  manifest: ExportManifest,
  documentPath: string,
  exists: (file: string) => boolean,
): ExportManifest {
  const present = (files: string[]) =>
    files.filter((file) => exists(resolveOutputPaths([file], documentPath)[0]));
  return {
    schemaVersion: 1,
    files: present(manifest.files),
    ...(manifest.lastRunFiles !== undefined
      ? { lastRunFiles: present(manifest.lastRunFiles) }
      : {}),
  };
}

export function removeManifestPaths(
  manifest: ExportManifest,
  outputFiles: string[],
  documentPath: string,
): ExportManifest {
  const removed = new Set(relativeOutputPaths(outputFiles, documentPath));
  return {
    schemaVersion: 1,
    files: manifest.files.filter((file) => !removed.has(file)),
    ...(manifest.lastRunFiles !== undefined
      ? {
          lastRunFiles: manifest.lastRunFiles.filter(
            (file) => !removed.has(file),
          ),
        }
      : {}),
  };
}

function isReferenced(file: string, svelte: string) {
  const name = path.basename(file).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[\\\\/}"'(=\\s])${name}(?=$|[?#"'\\s)>};])`).test(
    svelte,
  );
}

export function findUnreferencedAssets(
  outputFiles: string[],
  svelteContents: string[],
) {
  return outputFiles.filter(
    (file) =>
      path.extname(file).toLowerCase() !== ".svelte" &&
      !svelteContents.some((svelte) => isReferenced(file, svelte)),
  );
}
