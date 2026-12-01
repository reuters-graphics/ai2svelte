import { afterEach, describe, it, expect, vi } from "vitest";
import { render, waitFor } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import Dialog from "../Dialog.svelte";

function setup() {
  const { container } = render(Dialog, {
    title: "Save profile",
    titleId: "save-profile-title",
    children: createRawSnippet(() => ({
      render: () => '<input id="name" />',
    })),
    actions: createRawSnippet(() => ({
      render: () => '<button id="cancel">Cancel</button>',
    })),
  });
  const dialog = container.querySelector("dialog")!;
  dialog.setAttribute("open", "");
  return {
    input: container.querySelector<HTMLInputElement>("#name")!,
    button: container.querySelector<HTMLButtonElement>("#cancel")!,
  };
}

describe("Dialog focus ring", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps the field marked when the window loses focus", () => {
    vi.useFakeTimers();
    const { input } = setup();
    input.focus();
    expect(input).toHaveClass("is-focused");

    // CEP: Illustrator takes window focus; the field blurs but stays active.
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    vi.runAllTimers();
    expect(input).toHaveClass("is-focused");
    vi.useRealTimers();
  });

  it("clears the mark when focus moves to another element", () => {
    const { input, button } = setup();
    input.focus();
    button.focus();
    expect(input).not.toHaveClass("is-focused");
  });

  it("clears the mark when the field is no longer active", () => {
    vi.useFakeTimers();
    const { input } = setup();
    input.focus();
    input.blur();
    vi.runAllTimers();
    expect(input).not.toHaveClass("is-focused");
    vi.useRealTimers();
  });

  it("marks the field focused on open even without focus events", async () => {
    const { container } = render(Dialog, {
      title: "Save profile",
      titleId: "save-profile-title",
      children: createRawSnippet(() => ({
        render: () => '<input id="name" />',
      })),
      actions: createRawSnippet(() => ({
        render: () => "<button>Cancel</button>",
      })),
    });
    const dialog = container.querySelector("dialog")!;
    const input = container.querySelector<HTMLInputElement>("#name")!;
    // An unfocused CEP window moves activeElement without firing focusin.
    vi.spyOn(document, "activeElement", "get").mockReturnValue(input);
    dialog.setAttribute("open", "");
    await waitFor(() => expect(input).toHaveClass("is-focused"));
  });

  it("marks the field when the user types into it", () => {
    const { input } = setup();
    vi.spyOn(document, "activeElement", "get").mockReturnValue(input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input).toHaveClass("is-focused");
  });

  it("focuses the dialog instead of its first control by default", async () => {
    const { container } = render(Dialog, {
      title: "Load profile",
      titleId: "load-profile-title",
      children: createRawSnippet(() => ({
        render: () => '<input id="name" />',
      })),
      actions: createRawSnippet(() => ({
        render: () => "<button>Cancel</button>",
      })),
    });
    const dialog = container.querySelector("dialog")!;
    const input = container.querySelector<HTMLInputElement>("#name")!;
    input.focus();
    dialog.setAttribute("open", "");
    await waitFor(() => expect(document.activeElement).toBe(dialog));
    expect(input).not.toHaveClass("is-focused");
  });
});

describe("Dialog page scroll lock", () => {
  it("locks page scroll while open and restores it on close or unmount", async () => {
    const root = document.documentElement;
    const { container, unmount } = render(Dialog, {
      title: "Languages",
      titleId: "languages-title",
      children: createRawSnippet(() => ({ render: () => "<p>Body</p>" })),
      actions: createRawSnippet(() => ({ render: () => "<span></span>" })),
    });
    const dialog = container.querySelector("dialog")!;
    dialog.setAttribute("open", "");
    await waitFor(() => expect(root.style.overflow).toBe("hidden"));
    dialog.removeAttribute("open");
    await waitFor(() => expect(root.style.overflow).toBe(""));
    dialog.setAttribute("open", "");
    await waitFor(() => expect(root.style.overflow).toBe("hidden"));
    unmount();
    expect(root.style.overflow).toBe("");
  });
});
