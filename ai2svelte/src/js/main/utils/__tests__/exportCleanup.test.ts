import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { evalTS } from "../../../__mocks__/bolt";
import { fs } from "../../../lib/cep/node";
import {
  trackedExportDocument,
  trackedExportFiles,
  unusedExportDocument,
  unusedExportFiles,
} from "../../stores";
import { refreshExportCleanup } from "../exportCleanup";

vi.mock("../../../lib/cep/node", async () => ({
  fs: { existsSync: vi.fn() },
  path: await import("node:path"),
}));

describe("restoring export cleanup history", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    trackedExportDocument.set(null);
    trackedExportFiles.set([]);
    unusedExportDocument.set(null);
    unusedExportFiles.set([]);
    vi.mocked(fs.existsSync).mockReturnValue(true);
  });

  const document = {
    identity: "/project/map.ai#session",
    path: "/project/map.ai",
    manifest: {
      schemaVersion: 1,
      files: ["old.png", "current.svelte", "current.webp", "missing.png"],
      lastRunFiles: ["current.svelte", "current.webp", "missing.png"],
    },
  };

  it("restores all existing tracked files from XMP on panel startup", async () => {
    vi.mocked(fs.existsSync).mockImplementation(
      (file) => file !== "/project/missing.png",
    );
    evalTS.mockImplementation(async (name: string) =>
      name === "fetchExportManifestDocument" ? document : document.identity,
    );
    await refreshExportCleanup();
    expect(get(trackedExportFiles)).toEqual([
      "/project/old.png",
      "/project/current.svelte",
      "/project/current.webp",
    ]);
    expect(get(trackedExportDocument)).toEqual({
      identity: document.identity,
      path: document.path,
    });
    expect(evalTS).not.toHaveBeenCalledWith("runAi2Svelte");
  });

  it("clears the previous document's cleanup list when the new document has legacy history", async () => {
    trackedExportDocument.set({ identity: "other", path: "/other.ai" });
    trackedExportFiles.set(["/other.png"]);
    unusedExportDocument.set({ identity: "other", path: "/other.ai" });
    unusedExportFiles.set(["/old-other.png"]);
    evalTS.mockImplementation(async (name: string) =>
      name === "fetchExportManifestDocument"
        ? { ...document, manifest: { schemaVersion: 1, files: ["old.png"] } }
        : document.identity,
    );
    await refreshExportCleanup();
    expect(get(trackedExportFiles)).toEqual(["/project/old.png"]);
    expect(get(unusedExportFiles)).toEqual([]);
  });

  it("does not restore a list if Illustrator switched documents during loading", async () => {
    evalTS.mockImplementation(async (name: string) =>
      name === "fetchExportManifestDocument" ? document : "/other.ai",
    );
    await refreshExportCleanup();
    expect(get(trackedExportFiles)).toEqual([]);
    expect(get(trackedExportDocument)).toBeNull();
  });

  it("ignores an older refresh that finishes after the newer document loads", async () => {
    let finish!: (value: typeof document) => void;
    let reads = 0;
    const newer = { ...document, identity: "/new/map.ai", path: "/new/map.ai" };
    evalTS.mockImplementation(async (name: string) => {
      if (name === "fetchExportManifestDocument") {
        return ++reads === 1
          ? new Promise<typeof document>((resolve) => {
              finish = resolve;
            })
          : newer;
      }
      return newer.identity;
    });
    const olderRefresh = refreshExportCleanup();
    await refreshExportCleanup();
    finish(document);
    await olderRefresh;
    expect(get(trackedExportDocument)?.identity).toBe(newer.identity);
    expect(get(trackedExportFiles)).toEqual([
      "/new/old.png",
      "/new/current.svelte",
      "/new/current.webp",
      "/new/missing.png",
    ]);
  });
});
