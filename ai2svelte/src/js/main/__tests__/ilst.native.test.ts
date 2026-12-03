import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeAdobe,
  hidden,
  hiddenOf,
  otherProp,
  otherOf,
} from "../../__tests__/helpers/fakeAdobe";

// Isolated native tests: the real ilst.ts / documentIdentity / dataOperations
// run against fake Adobe globals. The conversion engine and the language
// preview (which needs real files and documents) are replaced.
const main = vi.fn(() => ({ errors: [] }));
let previewSource: unknown;
vi.mock("../../../jsx/ilst/ai2svelte/ai2svelte", () => ({
  main: (...args: unknown[]) => (main as any)(...args), // eslint-disable-line @typescript-eslint/no-explicit-any
  exportProgress: vi.fn(),
  finishExport: vi.fn(),
}));
vi.mock("../../../jsx/ilst/fetchSelectors", () => ({}));
vi.mock("../../../jsx/ilst/addSnippet", () => ({}));
vi.mock("../../../jsx/ilst/updateSettings", () => ({}));
vi.mock("../../../jsx/ilst/ilstUtils", () => ({}));
vi.mock("../../../jsx/ilst/textPreview", () => ({
  assertNotTextPreview: () => {
    if (previewSource) throw new Error("Return to the original document");
  },
  previewSourceDocument: () => previewSource,
  beginTextPreview: vi.fn(),
  endTextPreview: vi.fn(),
  getTextPreviewStatus: vi.fn(),
  savePreviewTranslations: vi.fn(),
}));

type Doc = {
  name: string;
  saved: boolean;
  path: string;
  fullName: { fsName: string; copy: (dest: string) => boolean };
  artboards: unknown[];
  layers: unknown[];
  save: () => void;
  XMPString: string;
};

const makeDoc = (fsName: string, saved = true): Doc => ({
  name: fsName.replace(/^.*\//, ""),
  saved,
  path: fsName.replace(/\/[^/]*$/, ""),
  fullName: { fsName, copy: () => true },
  artboards: [],
  layers: [],
  save() {
    this.saved = true;
  },
  XMPString: "",
});

describe("native document identity, consent and transaction guards (fake Adobe)", () => {
  let ilst: typeof import("../../../jsx/ilst/ilst");
  let docA: Doc;
  let docB: Doc;
  const app = () =>
    (globalThis as unknown as { app: unknown }).app as {
      documents: Doc[];
      activeDocument: Doc;
    };

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllGlobals();
    main.mockClear();
    previewSource = undefined;
    new FakeAdobe({}).install();
    docA = makeDoc("/project/a.ai");
    docB = makeDoc("/project/b.ai");
    vi.stubGlobal("app", { documents: [docA, docB], activeDocument: docA });
    ilst = await import("../../../jsx/ilst/ilst");
  });

  const names = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return (e as Error).name;
    }
    return "";
  };

  describe("getDocumentSaveState identity contract", () => {
    it("accepts both the settings owner and the saved identity of the active document", () => {
      const session = ilst.getSettingsDocumentIdentity();
      expect(session).toMatch(/^session-\d+$/);
      const bySession = ilst.getDocumentSaveState(session)!;
      const bySaved = ilst.getDocumentSaveState(`/project/a.ai#${session}`)!;
      expect(bySession).toMatchObject({ name: "a.ai", saved: true });
      expect(bySaved).toMatchObject({ name: "a.ai", saved: true });
      expect(bySaved.identity).toBe(`/project/a.ai#${session}`);
    });

    it("reports dirty and clean state, and rejects a stale or other document", () => {
      const session = ilst.getSettingsDocumentIdentity();
      docA.saved = false;
      expect(ilst.getDocumentSaveState(session)!.saved).toBe(false);
      app().activeDocument = docB;
      expect(names(() => ilst.getDocumentSaveState(session))).toBe(
        "DocumentChangedError",
      );
      expect(
        names(() => ilst.getDocumentSaveState("/project/a.ai#session-99")),
      ).toBe("DocumentChangedError");
    });

    it("answers for the preview's original while its temporary copy is active, without re-prompting", () => {
      const session = ilst.getSettingsDocumentIdentity();
      const copy = makeDoc("/tmp/ai2svelte-text-preview-1/preview-1.ai", false);
      app().documents.push(copy);
      app().activeDocument = copy;
      previewSource = docA;
      const state = ilst.getDocumentSaveState(`/project/a.ai#${session}`)!;
      expect(state).toMatchObject({
        saved: true,
        previewActive: true,
        name: "a.ai",
      });
      // the temporary copy itself is never the answer
      const copySession = ilst.getSettingsDocumentIdentity();
      expect(names(() => ilst.getDocumentSaveState(copySession))).toBe(
        "DocumentChangedError",
      );
    });
  });

  describe("original-save consent (saveAndSnapshotDocument)", () => {
    it("refuses a dirty original without consent and saves nothing", () => {
      docA.saved = false;
      const save = vi.spyOn(docA, "save");
      const session = ilst.getSettingsDocumentIdentity();
      expect(
        names(() => ilst.saveAndSnapshotDocument("/snap/", session, false)),
      ).toBe("SaveConsentRequiredError");
      expect(save).not.toHaveBeenCalled();
    });

    it("saves with consent, and a clean document needs no consent", () => {
      const session = ilst.getSettingsDocumentIdentity();
      expect(
        ilst.saveAndSnapshotDocument("/snap/", session, false),
      ).toMatchObject({ hadUnsavedEdits: false });
      docA.saved = false;
      expect(
        ilst.saveAndSnapshotDocument("/snap/", session, true),
      ).toMatchObject({ hadUnsavedEdits: true, saved: true });
    });

    it("names a failed or cancelled native save and does not continue", () => {
      const session = ilst.getSettingsDocumentIdentity();
      docA.saved = false;
      docA.save = () => {
        throw new Error("user cancelled");
      };
      expect(
        names(() => ilst.saveAndSnapshotDocument("/snap/", session, true)),
      ).toBe("SaveConsentCancelledError");
      docA.save = () => undefined; // returns, but the document stays dirty
      expect(
        names(() => ilst.saveAndSnapshotDocument("/snap/", session, true)),
      ).toBe("SaveConsentCancelledError");
    });

    it("rejects a switch after consent before saving", () => {
      const session = ilst.getSettingsDocumentIdentity();
      docA.saved = false;
      app().activeDocument = docB;
      const save = vi.spyOn(docA, "save");
      expect(
        names(() => ilst.saveAndSnapshotDocument("/snap/", session, true)),
      ).toBe("DocumentChangedError");
      expect(save).not.toHaveBeenCalled();
    });
  });

  describe("runAi2Svelte", () => {
    function savingAdobe() {
      const adobe = new FakeAdobe({
        ...hidden("ai-settings", { old: true }),
        ...hidden("css-settings", { styleText: ".saved { color: red; }" }),
        ...hidden("version", { version: "1.0.9" }),
        ...hidden("lastSaved", { time: 1 }),
      }).install();
      docA = adobe.doc as unknown as Doc;
      docA.saved = false;
      docA.artboards = [];
      docA.layers = [];
      docA.fullName.copy = vi.fn(() => true);
      docA.save = vi.fn(() => {
        adobe.nativeSave();
        docA.saved = true;
      });
      return adobe;
    }

    it("consented snapshot save preserves newer saved metadata instead of the open-time packet", () => {
      const adobe = savingAdobe();
      adobe.disk = {
        ...adobe.disk,
        ...hidden("ai-settings", { external: true }),
        ...otherProp("complex", { array: ["disk"], qualifier: "kept" }),
      };
      const owner = ilst.getSettingsDocumentIdentity();
      ilst.saveAndSnapshotDocument("/virtual/", owner, true);
      expect(docA.save).toHaveBeenCalledOnce();
      expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ external: true });
      expect(otherOf(adobe.disk, "complex")).toEqual({
        array: ["disk"],
        qualifier: "kept",
      });
      expect(adobe.putCount).toBe(0);
    });

    it("an external revision change after preflight refuses the save and engine before any mutation", () => {
      const adobe = savingAdobe();
      const owner = ilst.getSettingsDocumentIdentity();
      const revision = ilst.fetchDocumentSettings()!.revision;
      adobe.disk = {
        ...adobe.disk,
        ...hidden("ai-settings", { external: true }),
      };
      expect(
        names(() =>
          ilst.saveAndSnapshotDocument("/virtual/", owner, true, revision),
        ),
      ).toBe("DocumentChangedError");
      expect(
        names(() => ilst.runAi2Svelte({}, undefined, owner, true, revision)),
      ).toBe("DocumentChangedError");
      expect(docA.save).not.toHaveBeenCalled();
      expect(docA.fullName.copy).not.toHaveBeenCalled();
      expect(adobe.memoryWrites).toBe(0);
      expect(main).not.toHaveBeenCalled();
    });

    it("an engine failure after the agreed artwork pre-save keeps the saved metadata tuple", () => {
      const adobe = savingAdobe();
      adobe.disk = {
        ...adobe.disk,
        ...hidden("ai-settings", { external: true }),
      };
      const owner = ilst.getSettingsDocumentIdentity();
      ilst.saveAndSnapshotDocument("/virtual/", owner, true);
      main.mockImplementationOnce(() => {
        docA.save(); // realistic engine save writes the whole XMPString
        throw new Error("engine failed");
      });
      expect(() => ilst.runAi2Svelte({}, undefined, owner, true)).toThrow(
        "engine failed",
      );
      expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ external: true });
      expect(hiddenOf(adobe.disk, "css-settings")).toEqual({
        styleText: ".saved { color: red; }",
      });
      expect(hiddenOf(adobe.disk, "version")).toEqual({ version: "1.0.9" });
      expect(hiddenOf(adobe.disk, "lastSaved")).toEqual({ time: 1 });
      expect(adobe.putCount).toBe(0);
    });

    it("the direct engine entry prepares the current saved tuple before the engine's own save", () => {
      const adobe = savingAdobe();
      adobe.disk = {
        ...adobe.disk,
        ...hidden("ai-settings", { external: true }),
      };
      const owner = ilst.getSettingsDocumentIdentity();
      main.mockImplementationOnce(() => {
        docA.save();
        return { errors: [] };
      });
      ilst.runAi2Svelte({}, undefined, owner, true);
      expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ external: true });
    });

    it("never reaches the engine's own save for a dirty original without consent (clean preflight, then dirty)", () => {
      const session = ilst.getSettingsDocumentIdentity();
      expect(ilst.getDocumentSaveState(session)!.saved).toBe(true); // clean preflight
      docA.saved = false; // edited before the engine starts
      expect(
        names(() => ilst.runAi2Svelte({}, undefined, session, false)),
      ).toBe("SaveConsentRequiredError");
      expect(main).not.toHaveBeenCalled();
    });

    it("runs with consent, for the right document only", () => {
      const session = ilst.getSettingsDocumentIdentity();
      docA.saved = false;
      ilst.runAi2Svelte({}, undefined, session, true);
      expect(main).toHaveBeenCalledTimes(1);
      main.mockClear();
      app().activeDocument = docB;
      expect(names(() => ilst.runAi2Svelte({}, undefined, session, true))).toBe(
        "DocumentChangedError",
      );
      expect(main).not.toHaveBeenCalled();
    });
  });

  describe("setSettingsTransaction guards", () => {
    it("checks identity and path before mutating any property", () => {
      const adobe = FakeAdobe.current!;
      app().documents = [adobe.doc as unknown as Doc, docB];
      app().activeDocument = adobe.doc as unknown as Doc;
      const session = ilst.getSettingsDocumentIdentity();
      app().activeDocument = docB;
      expect(
        names(() =>
          ilst.setSettingsTransaction(
            { "ai-settings": { x: 1 } },
            session,
            undefined,
            "/project/map.ai",
          ),
        ),
      ).toBe("DocumentChangedError");
      app().activeDocument = adobe.doc as unknown as Doc;
      expect(
        names(() =>
          ilst.setSettingsTransaction(
            { "ai-settings": { x: 1 } },
            session,
            undefined,
            "/project/other.ai",
          ),
        ),
      ).toBe("DocumentChangedError");
      expect(adobe.memoryWrites).toBe(0);
      expect(adobe.putCount).toBe(0);
    });

    it("commits and returns the committed revision", () => {
      const adobe = FakeAdobe.current!;
      Object.assign(adobe.disk, hidden("ai-settings", { old: true }));
      app().documents = [adobe.doc as unknown as Doc];
      app().activeDocument = adobe.doc as unknown as Doc;
      const session = ilst.getSettingsDocumentIdentity();
      const snapshot = ilst.fetchDocumentSettings()!;
      const result = ilst.setSettingsTransaction(
        { "ai-settings": { fresh: 1 } },
        session,
        snapshot.revision,
        "/project/map.ai",
      ) as { state: string; revision: string };
      expect(result.state).toBe("committed");
      expect(result.revision).toBe(ilst.fetchDocumentSettings()!.revision);
    });
  });

  describe("session ownership across reloads", () => {
    it("keeps tokens when the engine bundle is re-evaluated (MCP runner)", async () => {
      const first = ilst.getSettingsDocumentIdentity();
      vi.resetModules();
      const reloaded = await import("../../../jsx/ilst/ilst");
      expect(reloaded.getSettingsDocumentIdentity()).toBe(first);
      app().activeDocument = docB;
      expect(reloaded.getSettingsDocumentIdentity()).not.toBe(first);
    });

    it("gives a reopened document at the same path a new session", () => {
      const first = ilst.getSettingsDocumentIdentity();
      const savedIdentity = `/project/a.ai#${first}`;
      const reopened = makeDoc("/project/a.ai");
      app().documents = [reopened, docB];
      app().activeDocument = reopened;
      expect(ilst.getSettingsDocumentIdentity()).not.toBe(first);
      expect(names(() => ilst.getDocumentSaveState(savedIdentity))).toBe(
        "DocumentChangedError",
      );
    });

    it("keeps same-name documents at different paths apart", () => {
      const other = makeDoc("/elsewhere/a.ai");
      app().documents = [docA, other];
      const a = ilst.getSettingsDocumentIdentity();
      app().activeDocument = other;
      expect(ilst.getSettingsDocumentIdentity()).not.toBe(a);
    });
  });
});
