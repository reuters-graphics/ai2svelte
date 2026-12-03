import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { undo, redo, insertNewlineAndIndent } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { EditorState, Transaction } from "@codemirror/state";
import CMTextArea from "../CMTextArea.svelte";

const emptyRectList = Object.assign(new Array<DOMRect>(), {
  item: (_index: number) => null,
});
Range.prototype.getClientRects = () => emptyRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

describe("CMTextArea", () => {
  it("readonly rejects commands and raw edits, and never emits a callback even if transaction filters are bypassed", async () => {
    const update = vi.fn();
    const view = render(CMTextArea, {
      textValue: "owned draft",
      ownerKey: "a",
      type: "yaml",
      readonly: true,
      onUpdate: update,
    });
    const editor = EditorView.findFromDOM(
      view.container.querySelector(".cm-editor") as HTMLElement,
    )!;
    expect(editor.state.facet(EditorState.readOnly)).toBe(true);
    expect(insertNewlineAndIndent(editor)).toBe(false);
    editor.dispatch({
      changes: { from: 0, insert: "blocked" },
      annotations: Transaction.userEvent.of("input.type"),
    });
    expect(editor.state.doc.toString()).toBe("owned draft");
    editor.dispatch({
      changes: { from: 0, insert: "unfiltered" },
      filter: false,
      annotations: Transaction.userEvent.of("input.type"),
    });
    expect(update).not.toHaveBeenCalled();
    await view.rerender({
      textValue: "owned draft",
      ownerKey: "a",
      type: "yaml",
      readonly: false,
      onUpdate: update,
    });
    await waitFor(() => {
      const next = EditorView.findFromDOM(
        view.container.querySelector(".cm-editor") as HTMLElement,
      )!;
      expect(next.state.doc.toString()).toBe("owned draft");
      expect(next.state.readOnly).toBe(false);
    });
  });
  it("shows a setting's default in its autocomplete info", async () => {
    const user = userEvent.setup();
    const { container } = render(CMTextArea, {
      textValue: "",
      type: "yaml",
      autoCompletionTokens: [
        {
          label: "namespace",
          type: "variable",
          info: "Prefix for HTML elements.",
          default: "g-",
        },
      ],
    });

    await user.type(container.querySelector(".cm-content")!, "namespace");

    expect(await screen.findByText(/Default: g-/)).toBeInTheDocument();
  });

  it.each([true, false])(
    "replaces the full editor and history when the document changes (focus retained: %s)",
    async (retainFocus) => {
      const updates: string[] = [];
      const rendered = render(CMTextArea, {
        textValue: "settings-a",
        ownerKey: "document-a",
        type: "yaml",
        onUpdate: (value: string) => updates.push(value),
      });
      const oldEditor = rendered.container.querySelector(".cm-editor")!;
      const oldView = EditorView.findFromDOM(oldEditor as HTMLElement)!;
      if (!retainFocus) oldView.contentDOM.blur();

      await rendered.rerender({
        textValue: "settings-b",
        ownerKey: "document-b",
        type: "yaml",
        onUpdate: (value: string) => updates.push(value),
      });

      let newView: EditorView | null = null;
      await waitFor(() => {
        const editor = rendered.container.querySelector(".cm-editor");
        newView = editor ? EditorView.findFromDOM(editor as HTMLElement) : null;
        expect(newView?.state.doc.toString()).toBe("settings-b");
      });
      expect(undo(newView!)).toBe(false);
      expect(newView!.state.doc.toString()).toBe("settings-b");

      newView!.dispatch({
        changes: { from: newView!.state.doc.length, insert: "-edited" },
        annotations: Transaction.userEvent.of("input.type"),
      });
      expect(updates.at(-1)).toBe("settings-b-edited");

      const count = updates.length;
      try {
        oldView.dispatch({
          changes: { from: oldView.state.doc.length, insert: "-late" },
          annotations: Transaction.userEvent.of("input.type"),
        });
      } catch {
        // Destroyed views may reject dispatch; neither path may call A's handler.
      }
      expect(updates).toHaveLength(count);
    },
  );

  it("propagates ordinary same-document undo and redo edits", async () => {
    const update = vi.fn();
    const { container } = render(CMTextArea, {
      textValue: "before",
      ownerKey: "same-document",
      type: "yaml",
      onUpdate: update,
    });
    const view = EditorView.findFromDOM(
      container.querySelector(".cm-editor") as HTMLElement,
    )!;
    view.dispatch({
      changes: { from: view.state.doc.length, insert: "-edit" },
      annotations: Transaction.userEvent.of("input.type"),
    });
    expect(update).toHaveBeenLastCalledWith("before-edit");

    expect(undo(view)).toBe(true);
    expect(update).toHaveBeenLastCalledWith("before");

    expect(redo(view)).toBe(true);
    expect(update).toHaveBeenLastCalledWith("before-edit");
  });

  it("destroys the editor when the component is torn down", () => {
    const { container, unmount } = render(CMTextArea, {
      textValue: "bye",
      ownerKey: "document-a",
      type: "yaml",
    });
    const dom = container.querySelector(".cm-editor") as HTMLElement;
    expect(EditorView.findFromDOM(dom)).not.toBeNull();
    unmount();
    expect(document.querySelector(".cm-editor")).toBeNull();
  });
});
