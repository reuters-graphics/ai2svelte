import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FakeAdobe,
  hidden,
  hiddenOf,
  otherProp,
  otherOf,
} from "../../__tests__/helpers/fakeAdobe";

vi.mock("../../../jsx/ilst/fetchSelectors", () => ({
  renderTextPreview: vi.fn(),
}));

describe("actual native beginTextPreview consent and metadata preparation", () => {
  let adobe: FakeAdobe;
  let preview: typeof import("../../../jsx/ilst/textPreview");
  let identity: string;
  const copy = vi.fn();
  const directory = vi.fn();
  const save = vi.fn();

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllGlobals();
    copy.mockReset();
    directory.mockReset();
    save.mockReset();
    adobe = new FakeAdobe({
      ...hidden("ai-settings", { old: true }),
      ...hidden("css-settings", { styleText: ".saved { color: red; }" }),
      ...hidden("version", { version: "1.0.9" }),
      ...hidden("lastSaved", { time: 1 }),
    }).install();
    adobe.doc.saved = false;
    Object.assign(adobe.doc.fullName as object, { copy });
    adobe.doc.save = save.mockImplementation(() => {
      adobe.nativeSave();
      adobe.doc.saved = true;
    });
    // Marker existence checks are virtual. No file or directory is created.
    vi.stubGlobal(
      "File",
      class {
        exists = false;
      },
    );
    vi.stubGlobal(
      "Folder",
      class {
        static temp = { fsName: "/virtual" };
        constructor() {
          directory();
          throw new Error("virtual preview copy boundary");
        }
      },
    );
    const identities = await import("../../../jsx/ilst/documentIdentity");
    identity = identities.documentIdentity(adobe.doc as never);
    preview = await import("../../../jsx/ilst/textPreview");
  });

  function refusal(expected: string, authorized: boolean, revision?: string) {
    try {
      preview.beginTextPreview(expected, "fr", authorized, revision);
      throw new Error("Expected refusal");
    } catch (error) {
      return error as Error;
    }
  }

  it("refuses dirty original without authorization before saving or copying", () => {
    expect(refusal(identity, false).name).toBe("SaveConsentRequiredError");
    expect(save).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    expect(directory).not.toHaveBeenCalled();
  });

  it("rejects a wrong source after consent before saving or copying", () => {
    expect(refusal("/project/other.ai#session-999", true).name).toBe(
      "DocumentChangedError",
    );
    expect(save).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    expect(directory).not.toHaveBeenCalled();
  });

  it.each(["throws", "returns still dirty", "saves then throws"] as const)(
    "names a native save that %s and never creates a preview copy",
    (mode) => {
      save.mockImplementation(() => {
        if (mode === "throws") throw new Error("native save canceled");
        if (mode === "saves then throws") {
          adobe.nativeSave();
          adobe.doc.saved = true;
          throw new Error("native save failed after writing");
        }
      });
      const error = refusal(identity, true);
      expect(error.name).toBe("SaveConsentCancelledError");
      expect(error.message).toContain("No preview copy was made");
      expect(copy).not.toHaveBeenCalled();
      expect(directory).not.toHaveBeenCalled();
      expect(hiddenOf(adobe.disk, "css-settings")).toEqual({
        styleText: ".saved { color: red; }",
      });
    },
  );

  it("preserves newer disk metadata and complex unrelated properties during the consented preview pre-save", () => {
    adobe.disk = {
      ...adobe.disk,
      ...hidden("ai-settings", { external: true }),
      ...otherProp("array", ["disk-only"]),
    };
    const error = refusal(identity, true);
    expect(error.message).toContain("virtual preview copy boundary");
    expect(save).toHaveBeenCalledOnce();
    expect(hiddenOf(adobe.disk, "ai-settings")).toEqual({ external: true });
    expect(otherOf(adobe.disk, "array")).toEqual(["disk-only"]);
    expect(copy).not.toHaveBeenCalled();
  });

  it("a revision change after preflight is a named refusal before original save", () => {
    const revision = JSON.stringify(
      ["ai-settings", "css-settings", "version", "lastSaved"].map(
        (key) => adobe.disk["reuters-graphics|" + key],
      ),
    );
    adobe.disk = {
      ...adobe.disk,
      ...hidden("ai-settings", { external: true }),
    };
    expect(refusal(identity, true, revision).name).toBe("DocumentChangedError");
    expect(save).not.toHaveBeenCalled();
    expect(directory).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
  });
});
