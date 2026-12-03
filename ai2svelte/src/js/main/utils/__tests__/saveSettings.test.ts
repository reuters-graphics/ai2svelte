import { beforeEach, describe, expect, it, vi } from "vitest";
import { evalTS } from "../../../__mocks__/bolt";
import { saveSettings } from "../utils";

describe("settings persistence transaction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("cep", { fs: {} });
  });

  it("writes the complete tuple in one document- and revision-bound call", async () => {
    vi.mocked(evalTS).mockResolvedValue({ state: "committed" } as never);
    const result = await saveSettings(
      { image_format: "webp" },
      { styleText: ".saved {}" },
      "1.0.10",
      "session-4",
      "revision-4",
      "/project/map.ai",
      { schemaVersion: 1, files: ["out/map.svelte"] },
    );

    expect(result.state).toBe("committed");
    expect(evalTS).toHaveBeenCalledTimes(1);
    expect(evalTS).toHaveBeenCalledWith(
      "setSettingsTransaction",
      {
        "ai-settings": { image_format: "webp" },
        "css-settings": { styleText: ".saved {}" },
        version: { version: "1.0.10" },
        lastSaved: expect.objectContaining({ time: expect.any(Number) }),
        "ai2svelte-export-manifest": {
          schemaVersion: 1,
          files: ["out/map.svelte"],
        },
      },
      "session-4",
      "revision-4",
      "/project/map.ai",
    );
    vi.unstubAllGlobals();
  });

  it("reports transaction errors as unknown rather than claiming rollback", async () => {
    vi.mocked(evalTS).mockRejectedValue(new Error("host disconnected"));
    await expect(
      saveSettings({}, { styleText: "" }, "1.0.10", "session-a", "r", "/a.ai"),
    ).resolves.toEqual({
      state: "unknown",
      reason: "host disconnected",
    });
    vi.unstubAllGlobals();
  });
});
