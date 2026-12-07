import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { fireEvent, render, screen } from "@testing-library/svelte";
import AiSettings from "../../Tabs/Settings/AiSettings.svelte";
import userEvent from "@testing-library/user-event";
import postcss from "postcss";
import { evalTS } from "../../../__mocks__/bolt";
import type { DocumentSettingsSnapshot } from "../../../../shared/documentSettings";
import {
  alertObject,
  cache,
  cacheObj,
  documentSettingsRevision,
  documentLoadEpoch,
  docName,
  lastSaved,
  savedSettings,
  savedStyles,
  settingsDocumentIdentity,
  settingsConflictBlocked,
  settingsObject,
  styles,
  styleDrafts,
  updateInProgress,
} from "../../stores";
import {
  clearStyleDraft,
  commitStyles,
  flushStyleDraft,
  latestStyleRoot,
  latestStyleText,
  recordStyleDraft,
  styleText,
} from "../../stores";
import { stringToStyles } from "../../Tabs/Styles/utils";
import {
  createDocumentSettingsLoader,
  reconcileWrite,
} from "../documentSettings";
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
    revision: `revision-${identity}`,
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
    settingsConflictBlocked.set(false);
    docName.set("");
    settingsObject.set({});
    styles.set(undefined);
    savedSettings.set({});
    savedStyles.set(undefined);
    lastSaved.set("Never");
    alertObject.set({ flag: false, message: "" });
    for (const key of Object.keys(cacheObj)) delete cacheObj[key];
    for (const key of Object.keys(styleDrafts)) delete styleDrafts[key];
    documentSettingsRevision.set("");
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

  it("loads saved CSS independently when settings are empty or migrate away", async () => {
    const emptySettings = {
      ...snapshot("a"),
      settings: {},
      css: { styleText: ".saved-css { color: blue; }" },
      version: {},
      revision: "css-only",
    };
    fetchSnapshot.mockResolvedValueOnce(emptySettings);
    const loader = createDocumentSettingsLoader();
    await loader.load();
    expect(get(savedSettings)).toEqual({});
    expect(get(savedStyles)!.root.toString()).toContain(".saved-css");

    active = "b";
    fetchSnapshot.mockResolvedValueOnce({
      ...emptySettings,
      identity: "b",
      settings: { use_lazy_loader: true },
      version: { version: "1.0.9" },
      revision: "legacy-css",
    });
    await loader.load();
    expect(get(savedSettings)).toEqual({});
    expect(get(savedStyles)!.root.toString()).toContain(".saved-css");
  });

  it("round-trips an intentionally empty settings draft and pending CSS edit", async () => {
    const loader = createDocumentSettingsLoader();
    fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
    await loader.load();
    settingsObject.set({});
    const css = ".pending { color: green; }";
    styleDrafts.a = { text: css, revision: 1 };

    active = "b";
    fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
    await loader.load();
    active = "a";
    fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
    await loader.load(undefined, true);

    expect(get(settingsObject)).toEqual({});
    expect(get(styles)!.root.toString()).toContain(".pending");
  });

  it("refreshes a clean cache from newer externally saved metadata", async () => {
    const loader = createDocumentSettingsLoader();
    fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
    await loader.load();
    active = "b";
    fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
    await loader.load();
    active = "a";
    fetchSnapshot.mockResolvedValueOnce({
      ...snapshot("a"),
      settings: { image_format: "svg" },
      css: { styleText: ".external { color: purple; }" },
      revision: "new-revision",
    });
    await loader.load(undefined, true);
    expect(get(settingsObject)).toEqual({ image_format: "svg" });
    expect(get(styles)!.root.toString()).toContain(".external");
  });

  it.each(["keep", "saved"] as const)(
    "requires an explicit %s choice when external metadata conflicts with a dirty draft",
    async (choice) => {
      if (!HTMLDialogElement.prototype.showModal) {
        HTMLDialogElement.prototype.showModal = function () {
          this.setAttribute("open", "");
        };
      }
      if (!HTMLDialogElement.prototype.close) {
        HTMLDialogElement.prototype.close = function () {
          this.removeAttribute("open");
        };
      }
      const loader = createDocumentSettingsLoader();
      fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
      await loader.load();
      settingsObject.set({ image_format: "draft" });
      active = "b";
      fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
      await loader.load();
      active = "a";
      fetchSnapshot.mockResolvedValueOnce({
        ...snapshot("a"),
        settings: { image_format: "external" },
        revision: "externally-changed",
      });
      const pending = loader.load(undefined, true);
      const dialog = await screen.findByRole("dialog");
      await userEvent.click(
        screen.getByRole("button", {
          name: choice === "keep" ? "Keep draft" : "Use saved settings",
        }),
      );
      await pending;
      expect(dialog).not.toBeInTheDocument();
      expect(get(settingsObject)).toEqual(
        choice === "keep"
          ? { image_format: "draft" }
          : { image_format: "external" },
      );
      expect(get(documentSettingsRevision)).toBe("externally-changed");
    },
  );

  it("keeps the previous state and blocks exports when a draft conflict is canceled", async () => {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function () {
        this.setAttribute("open", "");
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function () {
        this.removeAttribute("open");
      };
    }
    const loader = createDocumentSettingsLoader();
    fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
    await loader.load();
    settingsObject.set({ image_format: "draft" });
    active = "b";
    fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
    await loader.load();
    active = "a";
    fetchSnapshot.mockResolvedValueOnce({
      ...snapshot("a"),
      revision: "externally-changed",
    });
    const pending = loader.load(undefined, true);
    await screen.findByRole("dialog");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await pending;
    expect(get(settingsObject)).toEqual({ image_format: "webp" });
    expect(get(settingsConflictBlocked)).toBe(true);
    expect(get(alertObject).message).toContain("refresh canceled");
  });
  describe("style revisions", () => {
    const parsed = (css: string) => stringToStyles(css);

    it("never reuses a revision after a newer one committed and was deleted", async () => {
      settingsDocumentIdentity.set("a");
      const oldEdit = deferred<Awaited<ReturnType<typeof stringToStyles>>>();
      const r1 = recordStyleDraft("a", ".one { color: red; }");
      const first = commitStyles(oldEdit.promise, "a", r1);
      const r2 = recordStyleDraft("a", ".two { color: red; }");
      await commitStyles(parsed(".two { color: red; }"), "a", r2);
      expect(styleDrafts.a).toBeUndefined();
      const r3 = recordStyleDraft("a", ".three { color: red; }");
      expect(r3).toBeGreaterThan(r2);
      oldEdit.resolve(await parsed(".one { color: red; }"));
      await first;
      expect(styleText(get(styles))).toContain(".two ");
      expect(styleDrafts.a?.text).toBe(".three { color: red; }");
      await flushStyleDraft("a");
      expect(styleText(get(styles))).toContain(".three ");
    });

    it("drops out-of-order results from the same document", async () => {
      settingsDocumentIdentity.set("a");
      const slow = deferred<Awaited<ReturnType<typeof stringToStyles>>>();
      const r1 = recordStyleDraft("a", ".slow { color: red; }");
      const p1 = commitStyles(slow.promise, "a", r1);
      const r2 = recordStyleDraft("a", ".fast { color: red; }");
      await commitStyles(parsed(".fast { color: red; }"), "a", r2);
      slow.resolve(await parsed(".slow { color: red; }"));
      await p1;
      expect(styleText(get(styles))).toContain(".fast ");
    });

    it("rejects a result parsed for A after switching A -> B -> A", async () => {
      settingsDocumentIdentity.set("a");
      const slow = deferred<Awaited<ReturnType<typeof stringToStyles>>>();
      const r1 = recordStyleDraft("a", ".stale { color: red; }");
      const p1 = commitStyles(slow.promise, "a", r1);
      settingsDocumentIdentity.set("b");
      const rb = recordStyleDraft("b", ".b { color: red; }");
      await commitStyles(parsed(".b { color: red; }"), "b", rb);
      settingsDocumentIdentity.set("a");
      const r2 = recordStyleDraft("a", ".newer { color: red; }");
      slow.resolve(await parsed(".stale { color: red; }"));
      await p1;
      expect(styleText(get(styles))).not.toContain(".stale ");
      expect(styleDrafts.a.revision).toBe(r2);
    });

    it("builds UI edits from the newest owned pending draft", () => {
      settingsDocumentIdentity.set("a");
      recordStyleDraft("a", ".pending { color: red; }");
      expect(latestStyleText("a")).toBe(".pending { color: red; }");
      expect(latestStyleRoot("a")?.toString()).toContain(".pending");
      recordStyleDraft("a", ".broken {");
      expect(latestStyleRoot("a")).toBeUndefined();
      clearStyleDraft("a");
      expect(latestStyleText("a")).toBe(styleText(get(styles)));
    });

    it("marks a clean cache dirty as soon as a pending edit exists", async () => {
      const loader = createDocumentSettingsLoader();
      fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
      await loader.load();
      expect(cacheObj.a.dirty).toBe(false);
      recordStyleDraft("a", ".typing{}");
      expect(cacheObj.a.dirty).toBe(true);
      clearStyleDraft("a");
      expect(cacheObj.a.dirty).toBe(false);
    });
  });

  describe("conflict dialog lifecycle and written metadata", () => {
    beforeEach(() => {
      HTMLDialogElement.prototype.showModal ||= function () {
        this.setAttribute("open", "");
      };
      HTMLDialogElement.prototype.close ||= function () {
        this.removeAttribute("open");
      };
    });

    async function openConflict() {
      const loader = createDocumentSettingsLoader();
      fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
      await loader.load();
      settingsObject.set({ image_format: "draft" });
      active = "b";
      fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
      await loader.load();
      settingsObject.set({ ...get(settingsObject), project_name: "b-draft" });
      active = "a";
      fetchSnapshot.mockResolvedValueOnce({
        ...snapshot("a"),
        settings: { image_format: "external" },
        revision: "externally-changed",
      });
      const pending = loader.load(undefined, true);
      const dialog = await screen.findByRole("dialog");
      return { loader, pending, dialog };
    }

    it("compares A's newly saved snapshot with its latest draft after A → B → A", async () => {
      const loader = createDocumentSettingsLoader();
      fetchSnapshot.mockResolvedValueOnce({
        ...snapshot("a"),
        settings: { changed: "old saved", savedOnly: "old-only", zero: 0 },
        css: { styleText: ".old-saved { color: red; }\n" },
      });
      await loader.load();
      const draftSettings = {
        changed: "A draft",
        draftOnly: false,
        zero: 0,
      };
      settingsObject.set(draftSettings);
      const longCssLine = `/* ${"long-css-content ".repeat(30)} */`;
      const draftCss = `.draft-css { color: green; }\n${longCssLine}\n<script>not markup</script>\n`;
      recordStyleDraft("a", draftCss);

      active = "b";
      fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
      await loader.load();
      settingsObject.set({ image_format: "B only" });

      active = "a";
      const newlySaved = {
        ...snapshot("a"),
        settings: { changed: "new saved", savedOnly: "new-only", zero: 0 },
        css: { styleText: ".new-saved { color: blue; }\n" },
        revision: "newly-saved-A",
      };
      fetchSnapshot.mockResolvedValueOnce(newlySaved);
      const pending = loader.load(undefined, true);
      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveTextContent("Saved vs unsaved");
      expect(dialog.querySelector("p.status-modified")).toHaveTextContent(
        "changed: new saved → A draft",
      );
      expect(dialog).toHaveTextContent("draftOnly: false");
      expect(dialog).toHaveTextContent("savedOnly: new-only");
      await userEvent.click(screen.getByRole("radio", { name: "Styles" }));
      expect(dialog).toHaveTextContent(".new-saved");
      expect(dialog).toHaveTextContent(".draft-css");
      expect(dialog.textContent).toContain("long-css-content ".repeat(30));
      expect(dialog).toHaveTextContent("<script>not markup</script>");
      expect(dialog).not.toHaveTextContent("old saved");
      expect(dialog).not.toHaveTextContent("B only");
      expect(dialog.querySelector("script")).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await pending;
      expect(cacheObj.a.settingsObject).toEqual(draftSettings);
      expect(styleDrafts.a.text).toBe(draftCss);
      expect(newlySaved.settings).toEqual({
        changed: "new saved",
        savedOnly: "new-only",
        zero: 0,
      });
      expect(newlySaved.css.styleText).toBe(".new-saved { color: blue; }\n");
      expect(get(savedSettings)).toEqual({ image_format: "webp" });
      expect(get(settingsObject)).toEqual({ image_format: "B only" });
    });

    it("shows both empty comparison states and honors an intentionally empty CSS draft", async () => {
      const loader = createDocumentSettingsLoader();
      fetchSnapshot.mockResolvedValueOnce({
        ...snapshot("a"),
        settings: { output: "same" },
        css: { styleText: ".old { color: red; }\n" },
      });
      await loader.load();
      settingsObject.set({ output: "same" });
      recordStyleDraft("a", "");

      active = "b";
      fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
      await loader.load();
      active = "a";
      fetchSnapshot.mockResolvedValueOnce({
        ...snapshot("a"),
        settings: { output: "same" },
        css: { styleText: "" },
        revision: "empty-draft-conflict",
      });
      const pending = loader.load(undefined, true);
      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveTextContent("No differences.");
      await userEvent.click(screen.getByRole("radio", { name: "Styles" }));
      expect(dialog).toHaveTextContent("No differences.");
      expect(dialog).not.toHaveTextContent(".old");
      await userEvent.click(screen.getByRole("button", { name: "Keep draft" }));
      await pending;
      expect(styleDrafts.a.text).toBe("");
    });

    it("settles as Cancel on Esc and allows a deliberate reload afterwards", async () => {
      const { pending, dialog } = await openConflict();
      dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
      await pending;
      expect(get(settingsConflictBlocked)).toBe(true);
      expect(get(updateInProgress)).toBe(false);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      const visible = get(settingsObject);
      render(AiSettings);
      const textbox = await screen.findByRole("textbox", {
        name: "project_name",
      });
      expect(textbox).toBeDisabled();
      expect(screen.getByRole("combobox")).toBeDisabled();
      await fireEvent.input(textbox, { target: { value: "wrong-owner-edit" } });
      expect(get(settingsObject)).toBe(visible);
      expect(get(settingsObject).project_name).toBe("b-draft");

      fetchSnapshot.mockResolvedValueOnce({
        ...snapshot("a"),
        settings: { image_format: "external" },
        revision: "externally-changed",
      });
      expect(get(alertObject).message).toContain(
        "editing and export are paused",
      );
      expect(get(alertObject).action?.label).toBe(
        "Resolve saved-settings conflict",
      );
      const again = get(alertObject).action!.run();
      await screen.findByRole("dialog");
      await userEvent.click(
        screen.getByRole("button", { name: "Use saved settings" }),
      );
      await again;
      expect(get(settingsConflictBlocked)).toBe(false);
      expect(get(settingsObject)).toEqual({ image_format: "external" });
      expect(get(alertObject).flag).toBe(false);
    });

    it("removes the modal and commits nothing when a newer load supersedes it", async () => {
      const { loader, pending } = await openConflict();
      active = "b";
      fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
      await loader.load();
      await pending;
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(get(settingsDocumentIdentity)).toBe("b");
      expect(get(settingsObject)).toEqual({
        image_format: "webp",
        project_name: "b-draft",
      });
      expect(cacheObj.a.settingsObject).toEqual({ image_format: "draft" });
    });

    it("reconciles a commit for A without disturbing active B or B's draft", async () => {
      const loader = createDocumentSettingsLoader();
      fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
      await loader.load();
      active = "b";
      fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
      await loader.load();
      settingsObject.set({ image_format: "b-draft" });
      expect(
        await reconcileWrite({
          identity: "a",
          revision: "rev-new",
          settings: { image_format: "sent" },
          styleText: ".sent{}",
        }),
      ).toBe(true);
      expect(get(settingsDocumentIdentity)).toBe("b");
      expect(get(settingsObject)).toEqual({ image_format: "b-draft" });
      expect(cacheObj.a.baselineRevision).toBe("rev-new");
      expect(cacheObj.a.baselineSettings).toEqual({ image_format: "sent" });
    });

    it("keeps a newer A edit made during the export as an unsaved draft", async () => {
      const loader = createDocumentSettingsLoader();
      fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
      await loader.load();
      settingsObject.set({ image_format: "newer-edit" });
      await reconcileWrite({
        identity: "a",
        revision: "rev-new",
        settings: { image_format: "sent" },
        styleText: styleText(get(styles)),
      });
      expect(get(settingsObject)).toEqual({ image_format: "newer-edit" });
      expect(cacheObj.a.dirty).toBe(true);
      expect(get(documentSettingsRevision)).toBe("rev-new");
    });

    it("reset reconciliation replaces settings but keeps CSS and its draft", async () => {
      const loader = createDocumentSettingsLoader();
      fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
      await loader.load();
      recordStyleDraft("a", ".unsaved{}");
      const css = styleText(get(styles));
      await reconcileWrite({
        identity: "a",
        revision: "rev-reset",
        settings: { image_format: "default" },
        savedSettings: { image_format: "default" },
        replaceCurrent: true,
        previousRevision: "revision-a",
        epoch: get(documentLoadEpoch),
        draftAtConfirmation: { ...get(settingsObject) },
      });
      expect(get(settingsObject)).toEqual({ image_format: "default" });
      expect(styleText(get(styles))).toBe(css);
      expect(styleDrafts.a.text).toBe(".unsaved{}");
    });

    it.each([false, true])(
      "S2 loaded before S1 acknowledgment preserves the newer baseline and draft (A cached: %s)",
      async (cached) => {
        const loader = createDocumentSettingsLoader();
        fetchSnapshot.mockResolvedValueOnce(snapshot("a"));
        await loader.load();
        const previousRevision = get(documentSettingsRevision);
        const epoch = get(documentLoadEpoch);
        fetchSnapshot.mockResolvedValueOnce({
          ...snapshot("a"),
          revision: "S2",
          settings: { image_format: "newer-saved" },
          css: { styleText: ".s2 { color: blue; }" },
        });
        await loader.load(undefined, false);
        const newer = { image_format: "newer-draft" };
        settingsObject.set(newer);
        const css = get(styles);
        const saved = get(savedSettings);
        const last = get(lastSaved);
        if (cached) {
          active = "b";
          fetchSnapshot.mockResolvedValueOnce(snapshot("b"));
          await loader.load();
        }
        await reconcileWrite({
          identity: "a",
          revision: "S1",
          previousRevision,
          epoch,
          settings: { image_format: "old-attempt" },
          styleText: ".s1 { color: red; }",
          replaceCurrent: true,
          draftAtConfirmation: newer,
        });
        expect(cacheObj.a.baselineRevision).toBe("S2");
        expect(cacheObj.a.baselineSettings).toEqual({
          image_format: "newer-saved",
        });
        expect(cacheObj.a.settingsObject).toBe(newer);
        expect(cacheObj.a.styles).toBe(css);
        if (!cached) {
          expect(get(documentSettingsRevision)).toBe("S2");
          expect(get(savedSettings)).toBe(saved);
          expect(get(settingsObject)).toBe(newer);
          expect(get(lastSaved)).toBe(last);
        }
      },
    );

    it("cannot reconcile a write without a committed revision", async () => {
      expect(await reconcileWrite({ identity: "a" })).toBe(false);
    });
  });
});
