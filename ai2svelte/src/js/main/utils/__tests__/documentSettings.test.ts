import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import postcss from "postcss";
import { evalTS } from "../../../__mocks__/bolt";
import type { DocumentSettingsSnapshot } from "../../../../shared/documentSettings";
import {
  alertObject,
  cache,
  cacheObj,
  docName,
  lastSaved,
  savedSettings,
  savedStyles,
  settingsDocumentIdentity,
  settingsObject,
  styles,
  updateInProgress,
} from "../../stores";
import { createDocumentSettingsLoader } from "../documentSettings";
import { refreshExportCleanup } from "../exportCleanup";

vi.mock("../exportCleanup", () => ({
  refreshExportCleanup: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils")>()),
  loadUserPreferences: vi.fn(),
  readFile: vi.fn(),
}));
vi.mock("../../../lib/cep/node", async () => ({
  path: await import("node:path"),
  fs: { existsSync: vi.fn(() => false) },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function snapshot(identity: string): DocumentSettingsSnapshot {
  return {
    identity,
    name: "same-name.ai",
    openIdentities: ["a", "b"],
    settings: { image_format: identity === "a" ? "png" : "webp" },
    css: { styleText: `.${identity} { color: red; }` },
    version: { version: "1.0.10" },
    lastSaved: { time: identity === "a" ? 1000 : 2000 },
  };
}

describe("document settings switching", () => {
  let active: string;
  let unsubscribe: () => void;
  const fetchSnapshot = vi.fn<() => Promise<DocumentSettingsSnapshot | null>>();

  beforeEach(() => {
    vi.clearAllMocks();
    fetchSnapshot.mockReset();
    active = "a";
    updateInProgress.set(true);
    settingsDocumentIdentity.set("");
    docName.set("");
    settingsObject.set({});
    styles.set(undefined);
    savedSettings.set({});
    savedStyles.set(undefined);
    lastSaved.set("Never");
    alertObject.set({ flag: false, message: "" });
    for (const key of Object.keys(cacheObj)) delete cacheObj[key];
    updateInProgress.set(false);
    unsubscribe = cache.subscribe(() => {});
    vi.mocked(evalTS).mockImplementation(async (name: string) => {
      if (name === "fetchDocumentSettings") return fetchSnapshot();
      if (name === "getSettingsDocumentIdentity") return active;
      throw new Error(`Unexpected host call: ${name}`);
    });
  });

  afterEach(() => {
    unsubscribe();
  });

  it("discards a late load without overwriting the newer document or its cache", async () => {
    const pending = deferred<DocumentSettingsSnapshot>();
    fetchSnapshot.mockReturnValueOnce(pending.promise);
    const loader = createDocumentSettingsLoader();
    const first = loader.load();
    await vi.waitFor(() => expect(fetchSnapshot).toHaveBeenCalledOnce());
    active = "b";
    fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
    await loader.load();
    pending.resolve(snapshot("a"));
    await first;
    expect(get(settingsDocumentIdentity)).toBe("b");
    expect(get(settingsObject)).toEqual({ image_format: "webp" });
    expect(get(savedSettings)).toEqual({ image_format: "webp" });
    expect(get(styles)!.root.toString()).toContain(".b");
    expect(get(lastSaved)).toEqual({ time: new Date(2000) });
    expect(cacheObj.b.settingsObject).toEqual({ image_format: "webp" });
    expect(cacheObj.a).toBeUndefined();
    expect(get(updateInProgress)).toBe(false);
  });

  it("does not let an older completion unlock Run while the latest load is pending", async () => {
    const cleanup = deferred<void>();
    vi.mocked(refreshExportCleanup).mockReturnValueOnce(cleanup.promise);
    fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
    const loader = createDocumentSettingsLoader();
    const first = loader.load();
    await vi.waitFor(() => expect(refreshExportCleanup).toHaveBeenCalledOnce());
    active = "b";
    const pending = deferred<DocumentSettingsSnapshot>();
    fetchSnapshot.mockReturnValueOnce(pending.promise);
    const second = loader.load();
    cleanup.resolve();
    await first;
    expect(get(updateInProgress)).toBe(true);
    pending.resolve(snapshot("b"));
    await second;
    expect(get(updateInProgress)).toBe(false);
    expect(cacheObj.b.styles!.root.toString()).toContain(".b");
  });

  it("keeps Run blocked and reports a read error instead of using stale settings", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchSnapshot.mockRejectedValueOnce(new Error("Cannot read document XMP"));
    const loader = createDocumentSettingsLoader();
    await loader.load();
    expect(get(updateInProgress)).toBe(true);
    expect(get(alertObject).message).toContain("Cannot read document XMP");
    expect(cacheObj).toEqual({});
    fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
    await loader.load();
    expect(get(updateInProgress)).toBe(false);
    expect(get(alertObject).flag).toBe(false);
    log.mockRestore();
  });

  it("rejects a host document change even before its activation event arrives", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    active = "b";
    fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
    await createDocumentSettingsLoader().load();
    expect(get(settingsObject)).toEqual({});
    expect(get(savedSettings)).toEqual({});
    expect(get(updateInProgress)).toBe(true);
    expect(get(alertObject).message).toContain("active document changed");
    log.mockRestore();
  });

  it("preserves unsaved settings and CSS separately for documents with the same name", async () => {
    const loader = createDocumentSettingsLoader();
    fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
    await loader.load();
    settingsObject.set({ project_name: "unsaved-a" });
    styles.set(await postcss().process(".draft-a {}", { from: undefined }));
    active = "b";
    fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
    await loader.load();
    expect(get(settingsObject)).toEqual({ image_format: "webp" });
    expect(get(styles)!.root.toString()).toContain(".b");
    active = "a";
    fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
    await loader.load();
    expect(get(settingsObject)).toEqual({ project_name: "unsaved-a" });
    expect(get(styles)!.root.toString()).toBe(".draft-a {}");
    expect(get(savedSettings)).toEqual({ image_format: "png" });
    expect(get(savedStyles)!.root.toString()).toContain(".a");
    expect(cacheObj.b.settingsObject).toEqual({ image_format: "webp" });
  });

  it("invalidates startup work before awaiting preview reconciliation", async () => {
    const preview = deferred<boolean>();
    const loader = createDocumentSettingsLoader();
    const first = loader.load(() => preview.promise);
    active = "b";
    fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
    await loader.load();
    preview.resolve(false);
    await first;
    expect(fetchSnapshot).toHaveBeenCalledOnce();
    expect(get(settingsDocumentIdentity)).toBe("b");
  });

  it("does not commit an older load after switching away and back to the same document", async () => {
    const pending = deferred<DocumentSettingsSnapshot>();
    fetchSnapshot.mockReturnValueOnce(pending.promise);
    const loader = createDocumentSettingsLoader();
    const first = loader.load();
    await vi.waitFor(() => expect(fetchSnapshot).toHaveBeenCalledOnce());
    active = "b";
    fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
    await loader.load();
    active = "a";
    fetchSnapshot.mockResolvedValueOnce({
      ...snapshot("a"),
      settings: { project_name: "latest-a" },
    });
    await loader.load();
    pending.resolve(snapshot("a"));
    await first;
    expect(get(settingsObject)).toEqual({ project_name: "latest-a" });
    expect(cacheObj.a.settingsObject).toEqual({ project_name: "latest-a" });
  });

  it("can refresh saved export results without restoring an older draft", async () => {
    const loader = createDocumentSettingsLoader();
    fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
    await loader.load();
    settingsObject.set({ project_name: "old-draft" });
    fetchSnapshot.mockResolvedValueOnce({
      ...snapshot("a"),
      settings: { project_name: "export-result" },
    });
    await loader.load(undefined, false);
    expect(get(settingsObject)).toEqual({ project_name: "export-result" });
    expect(cacheObj.a.settingsObject).toEqual({
      project_name: "export-result",
    });
  });

  it("does not commit pending work after the panel unmounts", async () => {
    const pending = deferred<DocumentSettingsSnapshot>();
    fetchSnapshot.mockReturnValueOnce(pending.promise);
    const loader = createDocumentSettingsLoader();
    const loading = loader.load();
    await vi.waitFor(() => expect(fetchSnapshot).toHaveBeenCalledOnce());
    loader.invalidate();
    pending.resolve(snapshot("a"));
    await loading;
    expect(get(settingsObject)).toEqual({});
    expect(cacheObj).toEqual({});
  });

  it("keeps defaults independent and evicts closed document sessions", async () => {
    const loader = createDocumentSettingsLoader();
    fetchSnapshot.mockResolvedValueOnce({ ...snapshot("a"), settings: {} });
    await loader.load();
    settingsObject.update((settings) => {
      settings.project_name = "a";
      return settings;
    });
    active = "b";
    fetchSnapshot.mockResolvedValueOnce({
      ...snapshot("b"),
      settings: {},
      openIdentities: ["b"],
    });
    await loader.load();
    expect(get(settingsObject).project_name).toBeUndefined();
    expect(cacheObj.a).toBeUndefined();
    expect(get(savedSettings)).toEqual({});
    expect(get(lastSaved)).toBe("Never");
  });
});
