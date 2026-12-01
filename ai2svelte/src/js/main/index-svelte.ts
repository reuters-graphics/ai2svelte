// Polyfills must load before any bits-ui code to patch Array.prototype.at
// and other APIs missing in CEP's embedded Chromium (Chrome 73–88).
import "./polyfills";

import App from "./main.svelte";
import { initBolt } from "../lib/utils/bolt";
import { initDebugLog } from "./utils/debugLog";
import { mount } from "svelte";

initBolt();
initDebugLog();

mount(App, {
  target: document.getElementById("app")!,
});

if (import.meta.env.DEV) {
  const screenshot = import("./utils/devScreenshot").then(
    ({ installDevScreenshot }) => installDevScreenshot(),
  );
  import.meta.hot?.dispose(() => {
    void screenshot.then((dispose) => dispose());
  });
}
