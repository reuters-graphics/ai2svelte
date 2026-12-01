import { snapshot } from "../lib/distortion-waves/capture";
import { mount, unmount } from "svelte";
import Toast from "../Components/Toast.svelte";
import { resizeDocsPanel } from "./devPanelSize";
import {
  buffer,
  child_process,
  fs,
  os,
  path,
  process,
} from "../../lib/cep/node";

async function copyNativeImage(image: Blob): Promise<void> {
  const platform = os.platform();
  if (platform !== "darwin" && platform !== "win32") {
    throw new Error(`Image clipboard is not supported on ${platform}.`);
  }

  const folder = fs.mkdtempSync(
    path.join(os.tmpdir(), "ai2svelte-screenshot-"),
  );
  const file = path.join(folder, "panel.png");
  try {
    fs.writeFileSync(file, buffer.Buffer.from(await image.arrayBuffer()));
    await new Promise<void>((resolve, reject) => {
      const command = platform === "darwin" ? "osascript" : "powershell.exe";
      const args =
        platform === "darwin"
          ? [
              "-e",
              "on run argv",
              "-e",
              "set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)",
              "-e",
              "end run",
              file,
            ]
          : [
              "-NoProfile",
              "-NonInteractive",
              "-STA",
              "-Command",
              "$ErrorActionPreference = 'Stop'; " +
                "Add-Type -AssemblyName System.Windows.Forms; " +
                "Add-Type -AssemblyName System.Drawing; " +
                "$image = [System.Drawing.Image]::FromFile($env:AI2SVELTE_SCREENSHOT); " +
                "try { [System.Windows.Forms.Clipboard]::SetImage($image) } " +
                "finally { $image.Dispose() }",
            ];
      child_process.execFile(
        command,
        args,
        {
          timeout: 15000,
          env: { ...process.env, AI2SVELTE_SCREENSHOT: file },
        },
        (error) => (error ? reject(error) : resolve()),
      );
    });
  } finally {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(folder);
  }
}

async function captureViewport(): Promise<Blob> {
  const { canvas } = await snapshot(document.body, {
    width: window.innerWidth,
    height: window.innerHeight,
    scale: 4,
    background: getComputedStyle(document.body).backgroundColor,
    force: (element): Record<string, string> | undefined => {
      if (element === document.body) {
        return {
          transform: `translate(${-window.scrollX}px, ${-window.scrollY}px)`,
          "transform-origin": "top left",
          zoom: "1",
        };
      }
      // The snapshot flattens the top layer: lift open dialogs above the page
      // and fake their ::backdrop, which is not part of the DOM. The panel only
      // opens dialogs with showModal(); CEP's Chromium 99 has no :modal selector.
      if (element instanceof HTMLDialogElement && element.open) {
        const shadow = getComputedStyle(element).boxShadow;
        return {
          "z-index": "2147483647",
          // Body is translated by the scroll offset, which fixed children inherit.
          transform: `translate(${window.scrollX}px, ${window.scrollY}px)`,
          "box-shadow": `0 0 0 100vmax rgba(0, 0, 0, 0.6)${shadow && shadow !== "none" ? `, ${shadow}` : ""}`,
        };
      }
      // Prevent backing-scale font rounding from wrapping a live single-line label.
      if (!element.children.length && element.textContent?.trim()) {
        const range = document.createRange();
        range.selectNodeContents(element);
        if (range.getClientRects().length === 1)
          return { "white-space": "nowrap" };
      }
      return undefined;
    },
    skip: (element) => element.hasAttribute("data-dev-screenshot"),
  });
  return new Promise((resolve, reject) => {
    canvas.toBlob((image) => {
      if (image) resolve(image);
      else reject(new Error("Screenshot rendering returned an empty image."));
    }, "image/png");
  });
}

export function installDevScreenshot(): () => void {
  let busy = false;
  let notification: HTMLDivElement | undefined;
  let toast: ReturnType<typeof mount> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function clearNotification() {
    clearTimeout(timer);
    if (toast) void unmount(toast);
    notification?.remove();
    toast = undefined;
    notification = undefined;
  }

  function notify(message: string) {
    if (disposed) return;
    clearNotification();
    notification = document.createElement("div");
    notification.setAttribute("data-dev-screenshot", "");
    document.body.appendChild(notification);
    toast = mount(Toast, {
      target: notification,
      props: { message, duration: 4000 },
    });
    timer = setTimeout(clearNotification, 5000);
  }

  async function copyScreenshot() {
    busy = true;
    clearNotification();
    try {
      if (window.cep) {
        await copyNativeImage(await captureViewport());
      } else {
        if (
          !navigator.clipboard?.write ||
          typeof ClipboardItem === "undefined"
        ) {
          throw new Error(
            "Image clipboard requires a secure browser context (localhost or HTTPS).",
          );
        }
        // Start the clipboard write during the key gesture, before rendering finishes.
        await navigator.clipboard.write([
          new ClipboardItem({ "image/png": captureViewport() }),
        ]);
      }
      notify("4x screenshot copied to clipboard.");
    } catch (error) {
      console.error("[ai2svelte] Screenshot failed:", error);
      notify(
        `Screenshot failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      busy = false;
    }
  }

  async function resizePanel() {
    busy = true;
    clearNotification();
    try {
      await resizeDocsPanel();
      notify("Panel resized to 480x720. Screenshots will be 1920x2880.");
    } catch (error) {
      console.error("[ai2svelte] Panel resize failed:", error);
      notify(
        `Panel resize failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      busy = false;
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (
      !(event.metaKey || event.ctrlKey) ||
      !event.shiftKey ||
      event.altKey ||
      (event.code !== "KeyS" && event.code !== "KeyR")
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat && !busy) {
      if (event.code === "KeyR") void resizePanel();
      else void copyScreenshot();
    }
  }

  window.addEventListener("keydown", onKeyDown, true);
  if (window.cep && import.meta.env.VITE_DOCS_PANEL === "true") {
    void resizePanel();
  }
  return () => {
    disposed = true;
    window.removeEventListener("keydown", onKeyDown, true);
    clearNotification();
  };
}
