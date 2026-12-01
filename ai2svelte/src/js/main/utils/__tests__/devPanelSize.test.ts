import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { csi } from "../../../lib/utils/bolt";
import { resizeDocsPanel } from "../devPanelSize";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("cep", {});
  vi.stubGlobal("innerWidth", 300);
  vi.stubGlobal("innerHeight", 550);
  vi.mocked(csi.resizeContent).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("documentation panel size", () => {
  it("requests a 480x720 content viewport and verifies the actual size", async () => {
    vi.mocked(csi.resizeContent).mockImplementation(() => {
      setTimeout(() => {
        vi.stubGlobal("innerWidth", 480);
        vi.stubGlobal("innerHeight", 720);
      }, 100);
    });
    const resize = resizeDocsPanel();
    expect(csi.resizeContent).toHaveBeenCalledWith(480, 720);
    await vi.advanceTimersByTimeAsync(100);
    await expect(resize).resolves.toBeUndefined();
  });

  it("reports a blocked resize rather than claiming the requested dimensions", async () => {
    const result = expect(resizeDocsPanel()).rejects.toThrow(
      "Illustrator kept the panel at 300x550. Undock it into a floating panel and try again.",
    );
    await vi.advanceTimersByTimeAsync(2000);
    await result;
  });

  it("does not call the Illustrator bridge outside CEP", async () => {
    vi.stubGlobal("cep", undefined);
    await expect(resizeDocsPanel()).rejects.toThrow(
      "responsive viewport to 480x720",
    );
    expect(csi.resizeContent).not.toHaveBeenCalled();
  });
});
