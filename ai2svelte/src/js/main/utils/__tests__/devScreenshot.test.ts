import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { snapshot, type Snapshot } from "../../lib/distortion-waves/capture";
import { mount } from "svelte";
import { installDevScreenshot } from "../devScreenshot";
import { resizeDocsPanel } from "../devPanelSize";

vi.mock("../../lib/distortion-waves/capture", () => ({ snapshot: vi.fn() }));
vi.mock("svelte", () => ({ mount: vi.fn(), unmount: vi.fn() }));
vi.mock("../devPanelSize", () => ({ resizeDocsPanel: vi.fn() }));

const write = vi.fn();
const image = new Blob(["png"], { type: "image/png" });
const canvas = document.createElement("canvas");
const picture: Snapshot = { canvas, walk: 0, raster: 0, nodes: 0, size: 0 };
let dispose: () => void;

function shortcut(options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    code: "KeyS",
    ctrlKey: true,
    shiftKey: true,
    cancelable: true,
    ...options,
  });
  window.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("cep", undefined);
  vi.stubGlobal(
    "ClipboardItem",
    class {
      constructor(public data: Record<string, Promise<Blob>>) {}
    },
  );
  vi.stubGlobal("scrollY", 120);
  vi.stubGlobal("scrollX", 0);
  vi.stubGlobal("innerWidth", 300);
  vi.stubGlobal("innerHeight", 550);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { write },
  });
  vi.spyOn(canvas, "toBlob").mockImplementation((callback) => callback(image));
  vi.mocked(snapshot).mockResolvedValue(picture);
  vi.mocked(resizeDocsPanel).mockResolvedValue(undefined);
  write.mockImplementation(async (items) => {
    await items[0].data["image/png"];
  });
  dispose = installDevScreenshot();
});

afterEach(() => {
  dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("development screenshot shortcut", () => {
  it("resizes with Cmd/Ctrl+Shift+R without capturing an image", async () => {
    expect(shortcut({ code: "KeyR" }).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(mount).toHaveBeenCalled());
    expect(resizeDocsPanel).toHaveBeenCalledOnce();
    expect(snapshot).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("requests the documentation size automatically only in opt-in CEP mode", () => {
    expect(resizeDocsPanel).not.toHaveBeenCalled();
    dispose();
    vi.stubGlobal("cep", {});
    vi.stubEnv("VITE_DOCS_PANEL", "true");
    dispose = installDevScreenshot();
    expect(resizeDocsPanel).toHaveBeenCalledOnce();
  });

  it("copies a viewport-sized 4x PNG and excludes its notification", async () => {
    expect(shortcut({ ctrlKey: false, metaKey: true }).defaultPrevented).toBe(
      true,
    );
    expect(write).toHaveBeenCalledOnce();
    expect(snapshot).toHaveBeenCalledWith(
      document.body,
      expect.objectContaining({
        width: 300,
        height: 550,
        scale: 4,
      }),
    );
    const options = vi.mocked(snapshot).mock.calls[0][1];
    expect(options.force!(document.body)).toEqual({
      transform: "translate(0px, -120px)",
      "transform-origin": "top left",
      zoom: "1",
    });
    const notification = document.createElement("div");
    notification.setAttribute("data-dev-screenshot", "");
    expect(options.skip!(notification)).toBe(true);
    expect(options.skip!(document.body)).toBe(false);
    await vi.waitFor(() => expect(mount).toHaveBeenCalled());
  });

  it("ignores other shortcuts, repeat presses, and removes the listener", () => {
    shortcut({ shiftKey: false });
    shortcut({ altKey: true });
    shortcut({ repeat: true });
    expect(write).not.toHaveBeenCalled();
    dispose();
    shortcut();
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps single-line labels from rewrapping at the capture scale", () => {
    shortcut();
    const force = vi.mocked(snapshot).mock.calls[0][1].force!;
    const label = document.createElement("p");
    label.textContent = "Read documentation";
    const rects = vi.fn().mockReturnValue({ length: 1 });
    const range = document.createRange();
    Object.defineProperty(range, "getClientRects", { value: rects });
    vi.spyOn(document, "createRange").mockReturnValue(range);
    expect(force(label)).toEqual({ "white-space": "nowrap" });
    rects.mockReturnValue({ length: 2 });
    expect(force(label)).toBeUndefined();
  });

  it("does not overlap captures and starts writing before rendering completes", async () => {
    let finish!: (picture: Snapshot) => void;
    vi.mocked(snapshot).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    write.mockImplementation(async (items) => {
      await items[0].data["image/png"];
    });
    shortcut();
    shortcut();
    expect(write).toHaveBeenCalledOnce();
    expect(mount).not.toHaveBeenCalled();
    finish(picture);
    await vi.waitFor(() => expect(mount).toHaveBeenCalled());
  });

  it("reports clipboard failures and allows another attempt", async () => {
    const error = new Error("Clipboard denied");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    write.mockRejectedValueOnce(error);
    shortcut();
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith("[ai2svelte] Screenshot failed:", error),
    );
    expect(mount).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        props: expect.objectContaining({
          message: "Screenshot failed: Clipboard denied",
        }),
      }),
    );
    shortcut();
    expect(write).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it("reports an empty rendered image instead of claiming success", async () => {
    vi.mocked(canvas.toBlob).mockImplementation((callback) => callback(null));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    shortcut();
    await vi.waitFor(() => expect(log).toHaveBeenCalled());
    expect(mount).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        props: expect.objectContaining({
          message:
            "Screenshot failed: Screenshot rendering returned an empty image.",
        }),
      }),
    );
  });
});
