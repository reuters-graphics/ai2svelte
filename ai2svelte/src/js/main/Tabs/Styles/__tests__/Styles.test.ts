import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { render, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { Transaction } from "@codemirror/state";
import {
  recordStyleDraft,
  settingsDocumentIdentity,
  styleDrafts,
  styleText,
  styles,
  updateInProgress,
} from "../../../stores";
import { stringToStyles } from "../utils";

const addEventListener = vi.fn();
vi.mock("../../../../../public/BoltHostAdapter.js", () => ({
  AIEvent: { ART_SELECTION_CHANGED: "artSelectionChanged" },
  AIEventAdapter: { getInstance: () => ({ addEventListener }) },
}));

vi.mock("../../../../lib/cep/node", async (orig) => ({
  ...(await orig<object>()),
  os: { platform: () => "linux" },
}));

import Styles from "../Styles.svelte";

describe("Styles selection listener", () => {
  it("registers one ART_SELECTION_CHANGED listener across remounts", async () => {
    Object.assign(window, { cep: {} });
    for (let i = 0; i < 3; i++) {
      const view = render(Styles);
      await waitFor(() => expect(addEventListener).toHaveBeenCalled());
      view.unmount();
    }
    expect(addEventListener).toHaveBeenCalledTimes(1);
  });
});

describe("Styles tab ownership of pending edits", () => {
  const css = ".pending { color: red; }";

  beforeEach(async () => {
    Object.assign(window, { cep: {} });
    for (const key of Object.keys(styleDrafts)) delete styleDrafts[key];
    updateInProgress.set(false);
    settingsDocumentIdentity.set("session-a");
    styles.set(await stringToStyles(".saved { color: blue; }"));
  });

  async function showCode() {
    await userEvent.click(
      document.querySelector("[data-selector-value='Code']") as HTMLElement,
    );
    return waitFor(() => {
      const content = document.querySelector(".cm-content");
      expect(content).toBeTruthy();
      return content as HTMLElement;
    });
  }

  it("shows the owned pending draft, not the old AST, after a remount", async () => {
    recordStyleDraft("session-a", css);
    const view = render(Styles);
    const content = await showCode();
    expect(content.textContent).toContain(".pending");
    expect(content.textContent).not.toContain(".saved");
    view.unmount();
  });

  it("commits a pending edit when the tab unmounts instead of discarding it", async () => {
    recordStyleDraft("session-a", css);
    const view = render(Styles);
    view.unmount();
    await waitFor(() => expect(styleDrafts["session-a"]).toBeUndefined());
    expect(styleText(get(styles))).toContain(".pending");
  });

  it("keeps the draft with its own document when another is active at unmount", async () => {
    recordStyleDraft("session-a", css);
    const view = render(Styles);
    const other = await stringToStyles(".b { color: green; }");
    settingsDocumentIdentity.set("session-b");
    styles.set(other);
    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(styleText(get(styles))).toContain(".b ");
    expect(styleText(get(styles))).not.toContain(".pending");
    expect(styleDrafts["session-a"]?.text).toBe(css);
  });

  it("mounted A -> loaded B -> queued B edit -> unmount flushes B and retains inactive A's draft", async () => {
    const view = render(Styles);
    await showCode();
    recordStyleDraft("session-a", ".a-draft { color: red; }");
    updateInProgress.set(true);
    settingsDocumentIdentity.set("session-b");
    styles.set(await stringToStyles(".b { color: green; }"));
    updateInProgress.set(false);
    const editor = await waitFor(() => {
      const next = EditorView.findFromDOM(
        view.container.querySelector(".cm-editor") as HTMLElement,
      )!;
      expect(next.state.doc.toString()).toContain(".b ");
      expect(next.state.readOnly).toBe(false);
      return next;
    });
    editor.dispatch({
      changes: { from: 0, insert: ".b-draft { color: blue; }\n" },
      annotations: Transaction.userEvent.of("input.type"),
    });
    expect(styleDrafts["session-b"].text).toContain(".b-draft");
    view.unmount();
    await waitFor(() => expect(styleDrafts["session-b"]).toBeUndefined());
    expect(styleText(get(styles))).toContain(".b-draft");
    expect(styleDrafts["session-a"].text).toBe(".a-draft { color: red; }");
  });
});
