// Cleaning up files from earlier exports that the latest output no longer uses
// (the panel's "Clean up unused files" dialog), without letting a model delete
// anything on its own say-so.
//
// The only thing that deletes is the person at the computer: a native dialog
// (macOS) lists the candidate files and nothing is deleted unless they select
// it. There is no argument, flag or token a model can pass to skip that.
// Cancelling, closing the dialog, a timeout, a client cancellation, a
// platform without the dialog, or any error all mean nothing is deleted.
//
// What can be offered is also limited: only image files this document's own
// export history (its XMP manifest) lists, that no component tracked there
// references any more, are never the document or a component, and exist as
// plain files.
import { execFile } from "node:child_process";
import fs from "node:fs";
import {
  findUnreferencedAssets,
  parseExportManifest,
  pruneExportManifest,
  relativeOutputPaths,
  removeManifestPaths,
  resolveOutputPaths,
} from "../js/main/utils/exportManifest";
import { literal, readDocument, type Run } from "./ai2svelte";

// what ai2svelte writes next to a component; anything else is never offered
const IMAGE = /\.(png|jpe?g|webp|svg)$/i;

export type Candidate = { file: string; abs: string; bytes: number };

/**
 * Files from this document's export history that nothing it tracks refers to
 * any more. Referenced by *any* tracked component that still exists, not only
 * the latest export's: an older component (say, after a project_name change)
 * may still be in use, and its images must stay.
 */
export function findCandidates(manifestValue: unknown, documentPath: string) {
  const manifest = parseExportManifest(manifestValue);
  if (!manifest) {
    throw new Error(
      "This document's export history is invalid, so nothing can be cleaned up from here. Use the Cleanup dialog in the ai2svelte panel.",
    );
  }
  const present = pruneExportManifest(manifest, documentPath, (f) =>
    fs.existsSync(f),
  );
  const tracked = resolveOutputPaths(present.files, documentPath);
  const latest = resolveOutputPaths(
    present.lastRunFiles ?? [],
    documentPath,
  ).filter((f) => /\.svelte$/i.test(f));
  if (!latest.length) {
    return {
      manifest,
      candidates: [] as Candidate[],
      note: "No exported component is recorded for this document yet, so there's no latest output to compare against. Export first.",
    };
  }
  const components = tracked
    .filter((f) => /\.svelte$/i.test(f))
    .map((f) => fs.readFileSync(f, "utf8"));
  const candidates: Candidate[] = [];
  for (const abs of findUnreferencedAssets(tracked, components)) {
    const file = relativeOutputPaths([abs], documentPath)[0];
    if (!file || /[\r\n]/.test(file) || !IMAGE.test(abs)) continue;
    // a plain file only: not a symlink (it could point anywhere), not a folder
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    candidates.push({ file, abs, bytes: stat.size });
  }
  return { manifest, candidates, note: "" };
}

export type Confirm = (
  files: string[],
  info: { document: string },
  signal?: AbortSignal,
) => Promise<string[] | null>;

const PROMPT =
  "Select the files to delete. Nothing is deleted unless you select it (⌘A or shift-click to select many).";
const appleScriptString = (value: string) =>
  `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** What `choose from list` printed: the selected lines, or null if cancelled. */
export function parseChoice(stdout: string): string[] | null {
  const text = stdout.replace(/\r?\n$/, "");
  if (text === "CANCELLED") return null;
  return text.split("\n").filter(Boolean);
}

/**
 * macOS: a list dialog, nothing preselected. The document name goes first and
 * the files after it, so a file name starting with "-" is never read as an
 * option. Returns null when cancelled, closed, or on any failure to ask.
 */
export const askOnMac: Confirm = (files, info, signal) =>
  new Promise((resolve, reject) => {
    const script = [
      "on run argv",
      "set docName to item 1 of argv",
      "set theFiles to rest of argv",
      `set theChoice to choose from list theFiles with title "ai2svelte" with prompt ("Delete unused files from earlier exports of " & docName & "?" & return & ${appleScriptString(PROMPT)}) OK button name "Delete selected" cancel button name "Keep all" with multiple selections allowed and empty selection allowed`,
      'if theChoice is false then return "CANCELLED"',
      "set AppleScript's text item delimiters to linefeed",
      "return theChoice as text",
      "end run",
    ];
    execFile(
      "osascript",
      [...script.flatMap((line) => ["-e", line]), info.document, ...files],
      // ten minutes to answer, then the answer is "no"
      { timeout: 10 * 60 * 1000, signal, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (signal?.aborted) return resolve(null);
        if (error) {
          return reject(
            new Error(
              `Couldn't ask the user for confirmation, so nothing was deleted (${(stderr || error.message).trim()}). Use the Cleanup dialog in the ai2svelte panel.`,
            ),
          );
        }
        resolve(parseChoice(stdout));
      },
    );
  });

/** The dialog for this platform, if there is one. */
export const platformConfirm = (): Confirm | undefined =>
  process.platform === "darwin" ? askOnMac : undefined;

export type CleanupOptions = {
  dryRun?: boolean;
  confirm?: Confirm;
  signal?: AbortSignal;
  /** Runs the Illustrator-facing steps one at a time with other tool calls. */
  exclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
};

const sizeText = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export type CleanupResult = {
  document: string;
  candidates: { file: string; size: string }[];
  deleted: string[];
  kept?: number;
  failed?: { file: string; reason: string }[];
  note: string;
};

export async function cleanupUnused(
  run: Run,
  options: CleanupOptions = {},
): Promise<CleanupResult> {
  const exclusive = options.exclusive ?? ((fn) => fn());
  const confirm = "confirm" in options ? options.confirm : platformConfirm();

  const read = async () => {
    const doc = await readDocument(run);
    if (!doc.identity || !/\.ai$/i.test(doc.name)) {
      throw new Error(
        `"${doc.name}" isn't saved as an Illustrator (.ai) file, so it has no export history.`,
      );
    }
    return { doc, ...findCandidates(doc.manifest, doc.path) };
  };

  const first = await exclusive(read);
  const listed = first.candidates.map((c) => ({
    file: c.file,
    size: sizeText(c.bytes),
  }));
  const base = { document: first.doc.path, candidates: listed };
  if (first.note) return { ...base, deleted: [], note: first.note };
  if (!listed.length) {
    return {
      ...base,
      deleted: [],
      note: "No unused files from earlier exports.",
    };
  }
  if (options.dryRun) {
    return {
      ...base,
      deleted: [],
      note: "Nothing was deleted (dryRun). Without dryRun, the user is asked which of these to delete.",
    };
  }
  if (!confirm) {
    return {
      ...base,
      deleted: [],
      note: "This computer can't show the confirmation dialog, so nothing was deleted. The user can delete these from the Cleanup dialog in the ai2svelte panel.",
    };
  }

  // the person decides; nothing below runs unless they select something
  const chosen = await confirm(
    first.candidates.map((c) => c.file),
    { document: first.doc.name },
    options.signal,
  );
  if (options.signal?.aborted || !chosen?.length) {
    return {
      ...base,
      deleted: [],
      note: chosen
        ? "The user selected nothing, so nothing was deleted."
        : "The user cancelled, so nothing was deleted.",
    };
  }

  // the document or its files may have changed while the dialog was open:
  // only delete what is still a candidate in the same document
  return exclusive(async () => {
    const now = await read();
    if (now.doc.identity !== first.doc.identity) {
      throw new Error(
        "The active Illustrator document changed while waiting, so nothing was deleted.",
      );
    }
    const allowed = new Map(now.candidates.map((c) => [c.file, c]));
    const deleted: string[] = [];
    const failed: { file: string; reason: string }[] = [];
    const removedAbs: string[] = [];
    for (const file of new Set(chosen)) {
      const candidate = allowed.get(file);
      if (!candidate) continue; // not offered, or no longer a candidate
      try {
        fs.unlinkSync(candidate.abs);
        deleted.push(file);
        removedAbs.push(candidate.abs);
      } catch (error) {
        failed.push({
          file,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (removedAbs.length) {
      const next = removeManifestPaths(now.manifest, removedAbs, now.doc.path);
      const saved = await run(
        `return A.setExportManifest(${literal(now.doc.identity)}, ${literal(next)});`,
      );
      if (!saved) {
        failed.push({
          file: "(export history)",
          reason:
            "The files were deleted but the document's export history couldn't be updated.",
        });
      }
    }
    return {
      document: now.doc.path,
      candidates: listed,
      deleted,
      kept: listed.length - deleted.length,
      ...(failed.length ? { failed } : {}),
      note: `Deleted ${deleted.length} file(s) the user selected.`,
    };
  });
}
