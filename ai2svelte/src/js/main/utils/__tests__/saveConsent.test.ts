import { beforeEach, describe, expect, it, vi } from "vitest";
import { evalTS } from "../../../__mocks__/bolt";
import { SAVE_CONSENT_CANCELLED_ERROR } from "../../../../shared/documentSettings";
import { authorizeOriginalSave } from "../saveConsent";
import { confirmAction } from "../confirmAction";

vi.mock("../confirmAction", () => ({ confirmAction: vi.fn() }));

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
    vi.mocked(confirmAction).mockResolvedValue(true);
    await expect(authorizeOriginalSave("session-a", "preview")).resolves.toBe(
      false,
    );
    expect(confirmAction).not.toHaveBeenCalled();
    expect(evalTS).toHaveBeenCalledTimes(1);
  });

  it("requires file-specific consent and revalidates the same document after it", async () => {
    vi.mocked(confirmAction).mockResolvedValue(true);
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
    expect(confirmAction).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("map.ai"),
        confirmLabel: "Save original and export",
      }),
    );
    expect(evalTS).toHaveBeenNthCalledWith(
      1,
      "getDocumentSaveState",
      "session-a",
    );
  });

  it("does not authorize any save or preview copy after Cancel", async () => {
    vi.mocked(confirmAction).mockResolvedValue(false);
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
  });

  it("rejects a document switch while the confirmation is open", async () => {
    vi.mocked(confirmAction).mockResolvedValue(true);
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
  });
});
