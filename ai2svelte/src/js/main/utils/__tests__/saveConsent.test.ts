import { beforeEach, describe, expect, it, vi } from "vitest";
import { evalTS } from "../../../__mocks__/bolt";
import { SAVE_CONSENT_CANCELLED_ERROR } from "../../../../shared/documentSettings";
import { authorizeOriginalSave } from "../saveConsent";

describe("original-save consent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not ask to save an unchanged saved original", async () => {
    vi.mocked(evalTS).mockResolvedValue({
      identity: "session-a",
      name: "map.ai",
      saved: true,
      fullPath: "/work/map.ai",
    } as never);
    vi.stubGlobal("confirm", vi.fn());
    await expect(authorizeOriginalSave("session-a", "preview")).resolves.toBe(
      false,
    );
    expect(window.confirm).not.toHaveBeenCalled();
    expect(evalTS).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("requires file-specific consent and revalidates the same document after it", async () => {
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
    vi.mocked(evalTS)
      .mockResolvedValueOnce({
        identity: "session-a",
        name: "map.ai",
        saved: false,
        fullPath: "/work/map.ai",
      } as never)
      .mockResolvedValueOnce({
        identity: "session-a",
        name: "map.ai",
        saved: false,
        fullPath: "/work/map.ai",
      } as never);
    await expect(authorizeOriginalSave("session-a", "export")).resolves.toBe(
      true,
    );
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining("map.ai"),
    );
    expect(evalTS).toHaveBeenNthCalledWith(
      1,
      "getDocumentSaveState",
      "session-a",
    );
    vi.unstubAllGlobals();
  });

  it("does not authorize any save or preview copy after Cancel", async () => {
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(false));
    vi.mocked(evalTS).mockResolvedValue({
      identity: "session-a",
      name: "map.ai",
      saved: false,
      fullPath: "",
    } as never);
    await expect(
      authorizeOriginalSave("session-a", "preview"),
    ).rejects.toMatchObject({ name: SAVE_CONSENT_CANCELLED_ERROR });
    expect(evalTS).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("rejects a document switch while the confirmation is open", async () => {
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
    vi.mocked(evalTS)
      .mockResolvedValueOnce({
        identity: "session-a",
        name: "map.ai",
        saved: false,
        fullPath: "/work/map.ai",
      } as never)
      .mockResolvedValueOnce({
        identity: "session-b",
        name: "other.ai",
        saved: false,
        fullPath: "/work/other.ai",
      } as never);
    await expect(authorizeOriginalSave("session-a", "preview")).rejects.toThrow(
      /changed during save confirmation/,
    );
    expect(evalTS).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });
});
