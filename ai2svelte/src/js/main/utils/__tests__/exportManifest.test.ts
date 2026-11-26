import { describe, expect, it, vi } from "vitest";
import {
  findUnreferencedAssets,
  mergeExportManifest,
  parseExportManifest,
  pruneExportManifest,
  relativeOutputPaths,
  removeManifestPaths,
  resolveOutputPaths,
} from "../exportManifest";

vi.mock("../../../lib/cep/node", async () => ({
  path: await import("node:path"),
}));

describe("export manifest", () => {
  const documentPath = "/project/maps/map.ai";

  it("round-trips paths relative to the Illustrator document directory", () => {
    const stored = relativeOutputPaths(
      ["/project/maps/export/map.svelte", "/project/images/map.svg"],
      documentPath,
    );

    expect(stored).toEqual(["export/map.svelte", "../images/map.svg"]);
    expect(resolveOutputPaths(stored, documentPath)).toEqual([
      "/project/maps/export/map.svelte",
      "/project/images/map.svg",
    ]);
  });

  it("validates the manifest schema and deduplicates entries", () => {
    expect(
      parseExportManifest({
        schemaVersion: 1,
        files: ["export/map.svelte", "export/map.svelte"],
      }),
    ).toEqual({ schemaVersion: 1, files: ["export/map.svelte"] });
    expect(parseExportManifest({})).toEqual({ schemaVersion: 1, files: [] });
    expect(parseExportManifest({ schemaVersion: 2, files: [] })).toBeNull();
    expect(
      parseExportManifest({ schemaVersion: 1, files: ["/outside.svg"] }),
    ).toBeNull();
  });

  it("merges new outputs and removes only selected manifest paths", () => {
    const previous = {
      schemaVersion: 1 as const,
      files: ["old.svg", "kept.png"],
    };
    const merged = mergeExportManifest(
      previous,
      ["/project/maps/new.svelte"],
      documentPath,
    );

    expect(merged.files).toEqual(["old.svg", "kept.png", "new.svelte"]);
    expect(
      removeManifestPaths(merged, ["/project/maps/old.svg"], documentPath),
    ).toEqual({
      schemaVersion: 1,
      files: ["kept.png", "new.svelte"],
      lastRunFiles: ["new.svelte"],
    });
  });

  it("replaces the latest-run list without forgetting older tracked files", () => {
    const first = mergeExportManifest(
      { schemaVersion: 1, files: [] },
      ["/project/maps/first.svelte", "/project/maps/first.png"],
      documentPath,
    );
    const second = mergeExportManifest(
      first,
      ["/project/maps/second.svelte", "/project/maps/second.webp"],
      documentPath,
    );
    expect(second.files).toEqual([
      "first.svelte",
      "first.png",
      "second.svelte",
      "second.webp",
    ]);
    expect(second.lastRunFiles).toEqual(["second.svelte", "second.webp"]);
    expect(
      removeManifestPaths(second, ["/project/maps/second.webp"], documentPath),
    ).toEqual({
      schemaVersion: 1,
      files: ["first.svelte", "first.png", "second.svelte"],
      lastRunFiles: ["second.svelte"],
    });
  });

  it("prunes absent intermediates without dropping real or fallback PNG files", () => {
    const files = ["asset.webp.png", "asset.webp", "real.png", "fallback.png"];
    const existing = new Set([
      "/project/maps/asset.webp",
      "/project/maps/real.png",
      "/project/maps/fallback.png",
    ]);
    expect(
      pruneExportManifest(
        { schemaVersion: 1, files, lastRunFiles: files },
        documentPath,
        (file) => existing.has(file),
      ),
    ).toEqual({
      schemaVersion: 1,
      files: ["asset.webp", "real.png", "fallback.png"],
      lastRunFiles: ["asset.webp", "real.png", "fallback.png"],
    });
  });

  it("preserves legacy history without guessing which files were from the last run", () => {
    expect(
      parseExportManifest({ schemaVersion: 1, files: ["old.png"] }),
    ).toEqual({ schemaVersion: 1, files: ["old.png"] });
    expect(
      parseExportManifest({
        schemaVersion: 1,
        files: ["old.png"],
        lastRunFiles: ["/absolute.png"],
      }),
    ).toBeNull();
  });

  it("marks prior assets unused only when no current Svelte output references them", () => {
    expect(
      findUnreferencedAssets(
        [
          "/project/maps/unused.svg",
          "/project/maps/used.png",
          "/project/maps/old.svelte",
        ],
        [
          '<img src="./used.png">',
          '<svg><image href="../maps/used.png?raw"></image></svg>',
        ],
      ),
    ).toEqual(["/project/maps/unused.svg"]);
  });
});
