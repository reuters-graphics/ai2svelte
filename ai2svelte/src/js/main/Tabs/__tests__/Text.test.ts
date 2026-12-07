import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { tick } from "svelte";
import { csi, evalTS } from "../../../__mocks__/bolt";

const { selectionListeners } = vi.hoisted(() => ({
  selectionListeners: [] as Array<() => Promise<void>>,
}));
vi.mock("../../../../public/BoltHostAdapter.js", () => ({
  AIEvent: { ART_SELECTION_CHANGED: "artSelectionChanged" },
  AIEventAdapter: {
    getInstance: () => ({
      addEventListener: (_type: string, fn: () => Promise<void>) =>
        selectionListeners.push(fn),
    }),
  },
}));

import Text from "../Text.svelte";
import {
  canonicalizeTextTranslationStore,
  parseTextTranslationStore,
  type TextTranslationStore,
} from "../../../../shared/textTranslations";
import { canonicalizeLanguageTag } from "../../utils/languages";
import { textPreview } from "../../utils/textPreview.svelte";

const nativeDialogMethods = {
  showModal: Object.getOwnPropertyDescriptor(
    HTMLDialogElement.prototype,
    "showModal",
  ),
  close: Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close"),
};

describe("Text tab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(textPreview, {
      active: false,
      busy: false,
      blocked: false,
      error: "",
      language: "",
      sourceIdentity: "",
      translated: 0,
      untranslated: 0,
      overflowed: 0,
    });
    vi.stubGlobal("cep", { fs: {} });
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.setAttribute("open", "");
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.removeAttribute("open");
        this.dispatchEvent(new Event("close"));
      },
    });
  });

  afterEach(() => {
    Object.assign(textPreview, {
      active: false,
      busy: false,
      blocked: false,
      error: "",
    });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const [method, descriptor] of Object.entries(nativeDialogMethods)) {
      if (descriptor) {
        Object.defineProperty(HTMLDialogElement.prototype, method, descriptor);
      } else {
        Reflect.deleteProperty(HTMLDialogElement.prototype, method);
      }
    }
  });

  async function chooseLanguage(language: string) {
    await userEvent.click(screen.getByRole("combobox", { name: "Language" }));
    await userEvent.click(
      await screen.findByText(new RegExp(`\\(${language}\\) —`)),
    );
  }

  function mockPreviewDocument() {
    let store: TextTranslationStore = {
      schemaVersion: 1,
      sourceLanguage: "en",
      languages: ["en", "fr"],
      nextMessageId: 2,
      messages: [
        {
          id: "m1",
          signature: "source",
          sourceText: "Label",
          styleKeys: [],
          translations: { fr: [{ text: "Etiquette", styleKey: null }] },
        },
      ],
    };
    const inactive = {
      active: false,
      sourceIdentity: "",
      language: "",
      translated: 0,
      untranslated: 0,
      overflowed: 0,
    };
    let status = inactive;
    evalTS.mockImplementation(async (name: string, ...args: unknown[]) => {
      if (name === "fetchDocSelectors")
        return {
          groups: [
            { text: "Label", count: 2, signature: "source", styleKeys: [] },
          ],
          styles: [],
          identity: "/project/map.ai",
        };
      if (name === "fetchTextTranslationDocument")
        return {
          identity: "/project/map.ai",
          saved: true,
          data: store,
        };
      if (name === "getActiveDocumentIdentity") return "/project/map.ai";
      if (name === "getDocumentSaveState")
        return {
          identity: "/project/map.ai",
          name: "map.ai",
          saved: true,
          fullPath: "/project/map.ai",
        };
      if (name === "getTextPreviewStatus") return status;
      if (name === "beginTextPreview") {
        status = {
          active: true,
          sourceIdentity: "/project/map.ai",
          language: String(args[1]),
          translated: 1,
          untranslated: 3,
          overflowed: 0,
        };
        return status;
      }
      if (name === "endTextPreview") {
        status = inactive;
        return status;
      }
      if (name === "saveTextTranslations") {
        store = args[1] as TextTranslationStore;
        return { ok: true, identity: "/project/map.ai" };
      }
      return undefined;
    });
  }

  async function choosePreviewLanguage(language: string) {
    await userEvent.click(
      await screen.findByRole("combobox", { name: "Preview language" }),
    );
    const option = document.querySelector<HTMLElement>(
      `[data-value="${language}"]`,
    );
    if (!option) throw new Error(`Missing preview option for ${language}`);
    await userEvent.click(option);
  }

  const manageOption = () => document.querySelector<HTMLElement>(".li-action")!;

  async function clickManage() {
    await userEvent.click(
      await screen.findByRole("combobox", { name: "Preview language" }),
    );
    await userEvent.click(manageOption());
  }

  it("shows an integrated preview picker and switches without passing display filters", async () => {
    mockPreviewDocument();
    render(Text);
    const picker = await screen.findByRole("combobox", {
      name: "Preview language",
    });
    expect(
      await screen.findByRole("combobox", { name: "Sort text" }),
    ).toBeInTheDocument();
    expect(picker).toHaveTextContent(/English \(en\).*Source/);
    expect(picker).toHaveTextContent("2");
    await userEvent.click(picker);
    expect(manageOption()).not.toHaveAttribute("data-disabled");
    await userEvent.keyboard("{Escape}");
    await choosePreviewLanguage("fr");
    await screen.findByText(/Temporary preview/);
    expect(evalTS).toHaveBeenCalledWith(
      "beginTextPreview",
      "/project/map.ai",
      "fr",
      false,
    );
    await userEvent.click(picker);
    expect(manageOption()).toHaveAttribute("data-disabled");
    await userEvent.keyboard("{Escape}");
    await choosePreviewLanguage("en");
    await waitFor(() => expect(textPreview.active).toBe(false));
    expect(evalTS).toHaveBeenCalledWith("endTextPreview");
  });

  it("allows saving translations during preview and refreshes only after Save", async () => {
    mockPreviewDocument();
    render(Text);
    await choosePreviewLanguage("fr");
    await screen.findByText(/Temporary preview/);
    await userEvent.click(
      screen.getByRole("button", { name: "Edit text: Label" }),
    );
    const input = screen.getByRole("textbox", { name: "New text" });
    expect(input).toHaveValue("Etiquette");
    await userEvent.clear(input);
    await userEvent.type(input, "Nouveau");
    expect(
      evalTS.mock.calls.filter(([name]) => name === "beginTextPreview"),
    ).toHaveLength(1);
    await userEvent.click(
      screen.getByRole("button", { name: "Save translation" }),
    );
    await waitFor(() =>
      expect(
        evalTS.mock.calls.filter(([name]) => name === "beginTextPreview"),
      ).toHaveLength(2),
    );
    expect(evalTS).toHaveBeenCalledWith(
      "saveTextTranslations",
      "/project/map.ai",
      expect.objectContaining({
        messages: [
          expect.objectContaining({
            translations: { fr: [{ text: "Nouveau", styleKey: null }] },
          }),
        ],
      }),
    );
    expect(evalTS.mock.calls.some(([name]) => name === "replaceDocText")).toBe(
      false,
    );
  });

  it.each(["picker", "button"])(
    "keeps source rows without rescanning when returning through the %s",
    async (control) => {
      mockPreviewDocument();
      render(Text);
      await screen.findByRole("combobox", { name: "Preview language" });
      await choosePreviewLanguage("fr");
      await screen.findByText(/Temporary preview/);
      const scans = evalTS.mock.calls.filter(
        ([name]) => name === "fetchDocSelectors",
      ).length;
      if (control === "picker") await choosePreviewLanguage("en");
      else
        await userEvent.click(
          screen.getByRole("button", { name: "Return to original" }),
        );
      await waitFor(() => expect(textPreview.active).toBe(false));
      const [, activate] = csi.addEventListener.mock.calls.find(
        ([name]) => name === "documentAfterActivate",
      )!;
      await activate();
      await tick();
      expect(
        evalTS.mock.calls.filter(([name]) => name === "fetchDocSelectors"),
      ).toHaveLength(scans);
      expect(
        screen.getByRole("button", { name: "Edit text: Label" }),
      ).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await screen.findByRole("button", { name: "Edit text: Label" });
      expect(
        evalTS.mock.calls.filter(([name]) => name === "fetchDocSelectors"),
      ).toHaveLength(scans + 1);
    },
  );

  it("still scans after switching to a different document session", async () => {
    mockPreviewDocument();
    render(Text);
    await screen.findByRole("button", { name: "Edit text: Label" });
    const previous = evalTS.getMockImplementation()!;
    evalTS.mockImplementation((name: string, ...args: unknown[]) => {
      if (name === "getActiveDocumentIdentity")
        return Promise.resolve("/other.ai#session-2");
      if (name === "fetchDocSelectors")
        return Promise.resolve({
          groups: [
            {
              text: "Other document",
              count: 2,
              signature: "other",
              styleKeys: [],
            },
          ],
          styles: [],
          identity: "/other.ai#session-2",
        });
      if (name === "fetchTextTranslationDocument")
        return Promise.resolve({
          identity: "/other.ai#session-2",
          data: {
            schemaVersion: 1,
            sourceLanguage: "en",
            languages: ["en"],
            nextMessageId: 1,
            messages: [],
          },
        });
      return previous(name, ...args);
    });
    const [, activate] = csi.addEventListener.mock.calls.find(
      ([name]) => name === "documentAfterActivate",
    )!;
    await activate();
    expect(
      await screen.findByRole("button", { name: "Edit text: Other document" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit text: Label" }),
    ).not.toBeInTheDocument();
  });

  it("shows a disabled preview picker and count for a one-language document", async () => {
    evalTS.mockImplementation(async (name: string) => {
      if (name === "fetchDocSelectors")
        return { groups: [], styles: [], identity: "/project/map.ai" };
      if (name === "getActiveDocumentIdentity") return "/project/map.ai";
      if (name === "fetchTextTranslationDocument")
        return {
          identity: "/project/map.ai",
          data: {
            schemaVersion: 1,
            sourceLanguage: "en",
            languages: ["en"],
            nextMessageId: 1,
            messages: [],
          },
        };
    });
    render(Text);
    const picker = await screen.findByRole("combobox", {
      name: "Preview language",
    });
    expect(picker).toBeEnabled();
    expect(picker).toHaveTextContent(/English \(en\).*Source/);
    expect(picker).toHaveTextContent("1");
    expect(
      screen.queryByLabelText("Translation progress by language"),
    ).not.toBeInTheDocument();
    await userEvent.click(picker);
    expect(manageOption()).not.toHaveAttribute("data-disabled");
  });

  it("shows per-language progress over repeated text only in the status tooltip", async () => {
    const message = (
      id: string,
      signature: string,
      translations: Record<string, string>,
    ) => ({
      id,
      signature,
      sourceText: signature,
      styleKeys: [],
      translations: Object.fromEntries(
        Object.entries(translations).map(([language, text]) => [
          language,
          [{ text, styleKey: null }],
        ]),
      ),
    });
    evalTS.mockImplementation(async (name: string) => {
      if (name === "fetchDocSelectors")
        return {
          groups: [
            { text: "A", count: 2, signature: "A", styleKeys: [] },
            { text: "B", count: 3, signature: "B", styleKeys: [] },
            { text: "C", count: 1, signature: "C", styleKeys: [] },
          ],
          styles: [],
          identity: "/project/map.ai",
        };
      if (name === "getActiveDocumentIdentity") return "/project/map.ai";
      if (name === "fetchTextTranslationDocument")
        return {
          identity: "/project/map.ai",
          data: {
            schemaVersion: 1,
            sourceLanguage: "en",
            languages: ["en", "fr", "de"],
            nextMessageId: 4,
            messages: [
              message("m1", "A", { fr: "a", de: "a" }),
              message("m2", "B", { fr: "b" }),
              message("m3", "C", { de: "c" }),
            ],
          },
        };
    });
    render(Text);
    const status = await screen.findByLabelText(
      "Translation progress by language",
    );
    await userEvent.hover(status);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent(/English \(en\)\s*Source/);
    expect(tooltip).toHaveTextContent(/\(fr\)\s*100%/);
    expect(tooltip).toHaveTextContent(/\(de\)\s*50%/);
    expect(tooltip).toHaveTextContent(/more than once/);
    expect(tooltip.querySelector("li")).toBeNull();
    expect(tooltip.querySelectorAll("svg.language-status-ring")).toHaveLength(
      2,
    );
    await userEvent.unhover(status);
    tooltip.dispatchEvent(new Event("animationend"));
    await waitFor(() =>
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument(),
    );
  });

  it("lists repeated text and applies a replacement from the dialog", async () => {
    let currentText = "Repeated label";
    evalTS.mockImplementation(
      async (functionName: string, ...args: unknown[]) => {
        if (functionName === "fetchDocSelectors") {
          return {
            groups: [
              { text: "One-off text", count: 1 },
              { text: currentText, count: 2 },
            ],
            styles: [],
          };
        }
        if (functionName === "replaceDocText") {
          currentText = args[1] as string;
          return { updated: 2, failed: 0, firstError: "" };
        }
        return undefined;
      },
    );

    render(Text);

    expect(
      await screen.findByRole("button", {
        name: "Edit text: Repeated label",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText("One-off text")).not.toBeInTheDocument();
    expect(
      screen.getByRole("list", { name: "Repeated text" }),
    ).toBeInTheDocument();
    expect(screen.getByText("2 matches")).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Edit text: Repeated label",
      }),
    ).toHaveAccessibleDescription("2 matches");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", {
        name: "Edit text: Repeated label",
      }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit text",
    });
    expect(dialog).toHaveAttribute("open");
    expect(dialog).toHaveTextContent("Repeated label");
    const replacement = screen.getByRole("textbox", {
      name: "New text",
    });
    expect(replacement).toHaveValue("Repeated label");
    await userEvent.clear(replacement);
    await userEvent.type(replacement, "Updated label");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply to 2 frames" }),
    );

    await waitFor(() => {
      expect(evalTS).toHaveBeenCalledWith(
        "replaceDocText",
        "Repeated label",
        "Updated label",
      );
    });
    expect(await screen.findByText("Updated label")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Updated 2 text frame(s).",
    );
  });

  it("warns when source text changes and keeps saved translations user-managed", async () => {
    let currentText = "Label";
    const store = {
      schemaVersion: 1,
      sourceLanguage: "en",
      languages: ["en", "fr"],
      nextMessageId: 2,
      messages: [
        {
          id: "m1",
          signature: "source",
          sourceText: "Label",
          reviewedSignature: "",
          styleKeys: [],
          translations: { fr: [{ text: "Etiquette", styleKey: null }] },
        },
      ],
    };
    evalTS.mockImplementation(
      async (functionName: string, ...args: unknown[]) => {
        if (functionName === "fetchDocSelectors") {
          return {
            groups: [
              {
                text: currentText,
                count: 2,
                signature: currentText === "Label" ? "source" : "updated",
                styleKeys: [],
              },
            ],
            styles: [],
            identity: "/project/map.ai",
          };
        }
        if (functionName === "fetchTextTranslationDocument") {
          return { identity: "/project/map.ai", saved: true, data: store };
        }
        if (functionName === "getActiveDocumentIdentity") {
          return "/project/map.ai";
        }
        if (functionName === "replaceDocText") {
          currentText = args[1] as string;
          return { updated: 2, failed: 0, firstError: "" };
        }
        return undefined;
      },
    );

    render(Text);
    expect(await screen.findByText("1 of 1 translations")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Edit text: Label" }),
    );
    const editor = screen.getByRole("textbox", { name: "New text" });
    await userEvent.clear(editor);
    await userEvent.type(editor, "Updated label");
    expect(
      screen.getByText("Saved translations may need updating."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Review source" }),
    ).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Apply to 2 frames" }),
    );
    expect(
      await screen.findByText(/Saved translations may need updating\./),
    ).toBeInTheDocument();
    expect(await screen.findByText("0 of 1 translations")).toBeInTheDocument();
  });

  it("shows singletons only when all-text scope is enabled", async () => {
    evalTS.mockImplementation(async (functionName: string) => {
      if (functionName === "fetchDocSelectors") {
        return {
          groups: [
            { text: "One-off text", count: 1 },
            { text: "Repeated label", count: 2 },
          ],
          styles: [],
        };
      }
      if (functionName === "replaceDocText") {
        return { updated: 1, failed: 0, firstError: "" };
      }
      return undefined;
    });

    render(Text);
    await screen.findByText("Repeated label");
    const showAll = screen.getByRole("button", { name: "Show all text" });
    expect(
      screen.getByRole("list", { name: "Repeated text" }).nextElementSibling,
    ).toBe(showAll);
    expect(screen.queryByText("One-off text")).not.toBeInTheDocument();

    await userEvent.click(showAll);
    expect(await screen.findByText("One-off text")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "All text" })).toBeInTheDocument();
    expect(evalTS).toHaveBeenCalledWith("fetchDocSelectors", true, true);

    await userEvent.click(
      screen.getByRole("button", {
        name: "Edit text: One-off text",
      }),
    );
    const replacement = screen.getByRole("textbox", {
      name: "New text",
    });
    await userEvent.clear(replacement);
    await userEvent.type(replacement, "Updated one-off");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply to 1 frames" }),
    );
    await waitFor(() =>
      expect(evalTS).toHaveBeenCalledWith(
        "replaceDocText",
        "One-off text",
        "Updated one-off",
        true,
      ),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Show repeated text only" }),
    );
    expect(
      await screen.findByRole("list", { name: "Repeated text" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("One-off text")).not.toBeInTheDocument();
  });

  it("can show all text when there are no repeated text cards", async () => {
    evalTS.mockImplementation(async (functionName: string) => {
      if (functionName === "fetchDocSelectors") {
        return {
          groups: [{ text: "One-off text", count: 1 }],
          styles: [],
        };
      }
      return undefined;
    });

    render(Text);
    expect(
      await screen.findByText(
        "No matching text found across multiple artboards.",
      ),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Show all text" }),
    );
    expect(await screen.findByText("One-off text")).toBeInTheDocument();
  });

  it("closes the dialog without changing text when cancelled", async () => {
    evalTS.mockResolvedValueOnce({
      groups: [{ text: "Repeated label", count: 2 }],
      styles: [],
    });

    render(Text);
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Edit text: Repeated label",
      }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit text",
    });
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(dialog).not.toHaveAttribute("open");
    expect(evalTS).toHaveBeenCalledTimes(4);
  });

  it("shows an empty state when all text occurs only once", async () => {
    evalTS.mockResolvedValueOnce({
      groups: [{ text: "One-off text", count: 1 }],
      styles: [],
    });

    render(Text);

    expect(
      await screen.findByText(
        "No matching text found across multiple artboards.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("One-off text")).not.toBeInTheDocument();
  });

  it("filters visible text across styles and lines and restores cards when cleared", async () => {
    const styled = "River <1>bank</1>\nFlood alert";
    evalTS.mockResolvedValueOnce({
      groups: [
        { text: styled, count: 3 },
        { text: "Bridge destroyed", count: 2 },
      ],
      styles: [{ id: 1, font: "Arial-BoldMT", size: 12 }],
    });

    render(Text);
    const otherCard = await screen.findByRole("button", {
      name: "Edit text: Bridge destroyed",
    });
    const search = screen.getByRole("searchbox", {
      name: "Search text",
    });
    await userEvent.type(search, "  RIVER bank FLOOD  ");
    expect(
      screen.getByRole("button", {
        name: `Edit text: ${styled}`,
      }),
    ).toBeInTheDocument();
    expect(otherCard).not.toBeInTheDocument();

    await userEvent.clear(search);
    await userEvent.type(search, "not in the document");
    expect(screen.getByRole("status")).toHaveTextContent(
      "No text matches your search.",
    );
    expect(screen.queryByRole("list")).not.toBeInTheDocument();

    await userEvent.clear(search);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(
      screen.queryByText("No text matches your search."),
    ).not.toBeInTheDocument();
    expect(evalTS).toHaveBeenCalledTimes(4);
  });

  it("highlights the card of text selected in Illustrator only when it is in the filtered list", async () => {
    let selected: string[] = [];
    evalTS.mockImplementation(async (name: string) => {
      if (name === "fetchSelectedText") return selected;
      if (name === "fetchDocSelectors")
        return {
          groups: [
            { text: "Bridge destroyed", count: 2 },
            { text: "River flood", count: 2 },
          ],
          styles: [],
        };
      return undefined;
    });

    render(Text);
    const card = await screen.findByRole("button", {
      name: "Edit text: Bridge destroyed",
    });
    expect(card).not.toHaveClass("highlighted");

    selected = ["bridge  destroyed"];
    await selectionListeners[0]();
    await waitFor(() => expect(card).toHaveClass("highlighted"));

    await userEvent.type(
      screen.getByRole("searchbox", { name: "Search text" }),
      "river",
    );
    expect(card).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Edit text: River flood" }),
    ).not.toHaveClass("highlighted");
  });

  it("highlights search matches across styles and line breaks", async () => {
    evalTS.mockResolvedValueOnce({
      groups: [{ text: "River <1>bank</1>\nFlood alert", count: 2 }],
      styles: [{ id: 1, font: "Arial-BoldMT", size: 12 }],
    });

    render(Text);
    await screen.findByRole("list", { name: "Repeated text" });
    expect(document.querySelectorAll("mark")).toHaveLength(0);

    await userEvent.type(
      screen.getByRole("searchbox", { name: "Search text" }),
      "river BANK flood",
    );
    const marks = [...document.querySelectorAll("mark")];
    expect(marks.map((mark) => mark.textContent)).toEqual([
      "River ",
      "bank",
      "\nFlood",
    ]);
    expect(marks[1].closest(".styled")).not.toBeNull();
  });

  it("sorts cards by document order, copies, or text", async () => {
    evalTS.mockResolvedValueOnce({
      groups: [
        { text: "Beta", count: 2 },
        { text: "alpha", count: 4 },
        { text: "Gamma", count: 3 },
      ],
      styles: [],
    });

    render(Text);
    await screen.findByRole("list", { name: "Repeated text" });
    const cardTexts = () =>
      [...document.querySelectorAll(".card-text")].map(
        (item) => item.textContent,
      );
    expect(cardTexts()).toEqual(["Beta", "alpha", "Gamma"]);

    const sort = document.getElementById("text-sort")!;
    await userEvent.click(sort);
    await userEvent.click(await screen.findByText("Most copies"));
    await waitFor(() =>
      expect(cardTexts()).toEqual(["alpha", "Gamma", "Beta"]),
    );

    await userEvent.click(sort);
    await userEvent.click(await screen.findByText("A–Z"));
    await waitFor(() =>
      expect(cardTexts()).toEqual(["alpha", "Beta", "Gamma"]),
    );
  });

  it("sorts by missing target translations and preserves document order for ties", async () => {
    const rows = [
      { text: "Complete", count: 2, signature: "complete", styleKeys: [] },
      { text: "Partial", count: 3, signature: "partial", styleKeys: [] },
      { text: "Missing", count: 2, signature: "missing", styleKeys: [] },
      {
        text: "Also missing",
        count: 4,
        signature: "also-missing",
        styleKeys: [],
      },
    ];
    evalTS.mockImplementation(async (name: string) => {
      if (name === "fetchDocSelectors") {
        return { groups: rows, styles: [], identity: "/project/map.ai" };
      }
      if (name === "getActiveDocumentIdentity") return "/project/map.ai";
      if (name === "fetchTextTranslationDocument") {
        return {
          identity: "/project/map.ai",
          saved: true,
          data: {
            schemaVersion: 1,
            sourceLanguage: "en",
            languages: ["en", "fr", "de"],
            nextMessageId: 4,
            messages: rows.slice(0, 3).map((row, index) => ({
              id: `m${index + 1}`,
              signature: row.signature,
              sourceText: row.text,
              styleKeys: [],
              translations:
                index === 0
                  ? {
                      fr: [{ text: "Complet", styleKey: null }],
                      de: [{ text: "Komplett", styleKey: null }],
                    }
                  : index === 1
                    ? { fr: [{ text: "Partiel", styleKey: null }] }
                    : { fr: [] },
            })),
          },
        };
      }
      return undefined;
    });

    render(Text);
    await userEvent.click(
      await screen.findByRole("combobox", { name: "Sort text" }),
    );
    await userEvent.click(await screen.findByText("Most untranslated"));
    const cardTexts = () =>
      [...document.querySelectorAll(".card-text")].map(
        (item) => item.textContent,
      );
    await waitFor(() =>
      expect(cardTexts()).toEqual([
        "Missing",
        "Also missing",
        "Partial",
        "Complete",
      ]),
    );
  });

  it("warns when replaced text no longer fits its text box", async () => {
    evalTS.mockImplementation(async (functionName: string) => {
      if (functionName === "fetchDocSelectors") {
        return { groups: [{ text: "Label", count: 3 }], styles: [] };
      }
      return { updated: 3, failed: 0, firstError: "", overflowed: 2 };
    });

    render(Text);
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Edit text: Label",
      }),
    );
    const replacement = screen.getByRole("textbox", {
      name: "New text",
    });
    await userEvent.type(replacement, " that is much longer");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply to 3 frames" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Updated 3 text frame(s). 2 frames no longer fit their text box. They are selected in Illustrator.",
    );
  });

  it("flags near-matching copies and lets them be unified unchanged", async () => {
    evalTS.mockImplementation(async (functionName: string) => {
      if (functionName === "fetchDocSelectors") {
        return {
          groups: [
            { text: "Rock ‘n’ roll", count: 3, inconsistent: true },
            { text: "Same everywhere", count: 2, inconsistent: false },
          ],
          styles: [],
        };
      }
      return { updated: 1, failed: 0, firstError: "", overflowed: 0 };
    });

    render(Text);
    const card = await screen.findByRole("button", {
      name: "Edit text: Rock ‘n’ roll",
    });
    expect(card).toHaveAccessibleDescription(
      "3 matches. Copies differ slightly",
    );
    expect(
      screen.getByRole("button", {
        name: "Edit text: Same everywhere",
      }),
    ).toHaveAccessibleDescription("2 matches");
    const warning = card.querySelector(".inconsistent-icon") as HTMLElement;
    expect(document.querySelectorAll(".inconsistent-icon")).toHaveLength(1);
    await userEvent.hover(warning);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent(
      "Applying makes all 3 copies match the replacement text.",
    );
    tooltip.dispatchEvent(new Event("animationend"));
    await userEvent.unhover(warning);
    tooltip.dispatchEvent(new Event("animationend"));
    await waitFor(() =>
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument(),
    );

    await userEvent.click(card);
    expect(
      screen.getByRole("button", {
        name: /Copies differ slightly\. .*Applying makes all 3 copies match/,
      }),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Apply to 3 frames" }),
    );
    await waitFor(() =>
      expect(evalTS).toHaveBeenCalledWith(
        "replaceDocText",
        "Rock ‘n’ roll",
        "Rock ‘n’ roll",
      ),
    );
  });

  it("keeps the dialog open when Escape is pressed during replacement", async () => {
    let finishReplacement!: () => void;
    const pending = new Promise<void>((resolve) => {
      finishReplacement = resolve;
    });
    evalTS.mockImplementation(async (functionName: string) => {
      if (functionName === "replaceDocText") {
        await pending;
        return { updated: 2, failed: 0, firstError: "" };
      }
      return {
        groups: [{ text: "Repeated label", count: 2 }],
        styles: [],
      };
    });

    render(Text);
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Edit text: Repeated label",
      }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit text",
    });
    expect(
      dialog.dispatchEvent(new Event("cancel", { cancelable: true })),
    ).toBe(true);
    await userEvent.type(
      screen.getByRole("textbox", { name: "New text" }),
      " updated",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply to 2 frames" }),
    );
    expect(dialog).toHaveAttribute("aria-busy", "true");
    expect(
      dialog.dispatchEvent(new Event("cancel", { cancelable: true })),
    ).toBe(false);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();

    finishReplacement();
    await waitFor(() => expect(dialog).not.toHaveAttribute("open"));
  });

  it("highlights styled runs and edits them with style tags", async () => {
    const styled = "Total: <1>$5</1>";
    evalTS.mockImplementation(async (functionName: string) => {
      if (functionName === "fetchDocSelectors") {
        return {
          groups: [{ text: styled, count: 3 }],
          styles: [
            { id: 1, font: "Arial-BoldMT", size: 12 },
            { id: 2, font: "Arial-ItalicMT", size: 12 },
          ],
        };
      }
      if (functionName === "replaceDocText") {
        return { updated: 3, failed: 0, firstError: "" };
      }
      return undefined;
    });

    render(Text);
    const trigger = await screen.findByRole("button", {
      name: `Edit text: ${styled}`,
    });
    expect(trigger.querySelector(".card-text")?.textContent).toBe("Total: 1$5");
    const highlight = trigger.querySelector(".styled");
    expect(highlight).toHaveTextContent("1$5");
    expect(highlight).toHaveAttribute("title", "Style 1: Arial-BoldMT, 12pt");

    await userEvent.click(trigger);
    const replacement = screen.getByRole("textbox", {
      name: "New text",
    }) as HTMLTextAreaElement;
    expect(replacement).toHaveValue(styled);
    const styleHelp = screen.getByRole("button", { name: "How to use styles" });
    expect(styleHelp.previousElementSibling).toHaveTextContent("New text");
    expect(styleHelp.previousElementSibling).toHaveAttribute(
      "for",
      "edit-text",
    );
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    await userEvent.hover(styleHelp);
    const tooltip = await screen.findByRole("tooltip");
    expect(styleHelp.closest("dialog")).toContainElement(tooltip);
    expect(tooltip).toHaveTextContent("Keep <1>…</1> around text");
    expect(tooltip).toHaveTextContent("literal tag such as \\<1>");
    await waitFor(() => expect(tooltip.style.left).not.toBe(""));
    tooltip.dispatchEvent(new Event("animationend"));
    await userEvent.unhover(styleHelp);
    tooltip.dispatchEvent(new Event("animationend"));
    await waitFor(() =>
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument(),
    );
    styleHelp.focus();
    const focusedTooltip = await screen.findByRole("tooltip");
    await waitFor(() => expect(focusedTooltip.style.left).not.toBe(""));
    focusedTooltip.dispatchEvent(new Event("animationend"));
    styleHelp.blur();
    focusedTooltip.dispatchEvent(new Event("animationend"));
    // Style 2 isn't used in this text but is offered from the document.
    expect(
      screen.getByRole("button", { name: /Apply Style 2/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Apply Style 1/ }).textContent?.trim(),
    ).toBe("1");
    expect(
      screen.getByRole("button", { name: /Apply Style 2/ }).textContent?.trim(),
    ).toBe("2");

    // Dropping the tags falls back to the normal style; then re-apply style 1
    // to "Grand" via the chip.
    await userEvent.clear(replacement);
    await userEvent.type(replacement, "Grand total: $5");
    replacement.setSelectionRange(0, 5);
    await userEvent.click(
      screen.getByRole("button", {
        name: "Apply Style 1: Arial-BoldMT, 12pt",
      }),
    );
    expect(replacement).toHaveValue("<1>Grand</1> total: $5");

    await userEvent.click(
      screen.getByRole("button", { name: "Apply to 3 frames" }),
    );
    await waitFor(() => {
      expect(evalTS).toHaveBeenCalledWith(
        "replaceDocText",
        styled,
        "<1>Grand</1> total: $5",
      );
    });
  });

  it("keeps white style numbers above 7:1 contrast across the palette", async () => {
    const styles = Array.from({ length: 13 }, (_, index) => ({
      id: index + 1,
      font: "Arial",
      size: 12,
    }));
    const text = styles.map(({ id }) => `<${id}>Sample</${id}>`).join(" ");
    evalTS.mockResolvedValueOnce({
      groups: [{ text, count: 2 }],
      styles,
    });

    render(Text);
    const trigger = await screen.findByRole("button", {
      name: `Edit text: ${text}`,
    });
    const colors = Array.from(
      trigger.querySelectorAll<HTMLElement>(".styled"),
      (highlight) => highlight.style.getPropertyValue("--style-color"),
    );
    for (const color of colors) {
      const channels = [1, 3, 5].map((offset) => {
        const channel = parseInt(color.slice(offset, offset + 2), 16) / 255;
        return channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4;
      });
      const luminance =
        0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
      expect(1.05 / (luminance + 0.05)).toBeGreaterThanOrEqual(7);
    }
    expect(colors[12]).toBe(colors[0]);

    const styledText = trigger.querySelector<HTMLElement>(".styled");
    const styleTag = trigger.querySelector<HTMLElement>(".style-tag");
    const styledContent = trigger.querySelector<HTMLElement>(".styled-content");
    expect(styledText).not.toBeNull();
    expect(styleTag).not.toBeNull();
    expect(styledContent).not.toBeNull();
    expect(styleTag).toHaveTextContent("1");
    expect(styleTag!.nextElementSibling).toBe(styledContent);
    expect(styledText!.style.getPropertyValue("--style-color")).toBe(colors[0]);

    await userEvent.click(trigger);
    for (const style of styles) {
      const chip = screen.getByRole("button", {
        name: `Apply Style ${style.id}: Arial, 12pt`,
      });
      expect(chip.style.getPropertyValue("--style-color")).toBe(
        colors[style.id - 1],
      );
    }
  });

  it("undoes and redoes replacement edits without passing the shortcut on", async () => {
    evalTS.mockResolvedValue({
      groups: [{ text: "Total", count: 2 }],
      styles: [{ id: 1, font: "Arial-BoldMT", size: 12 }],
    });
    const windowKeydown = vi.fn();
    window.addEventListener("keydown", windowKeydown);

    render(Text);
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Edit text: Total",
      }),
    );
    const replacement = screen.getByRole("textbox", {
      name: "New text",
    }) as HTMLTextAreaElement;
    await userEvent.type(replacement, " due now", {
      initialSelectionStart: 5,
      initialSelectionEnd: 5,
    });
    await userEvent.click(
      screen.getByRole("button", { name: /^Apply Style 1/ }),
    );
    expect(replacement).toHaveValue("Total due now<1></1>");

    await userEvent.keyboard("{Control>}z{/Control}");
    expect(replacement).toHaveValue("Total due now");
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(replacement).toHaveValue("Total due ");
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(replacement).toHaveValue("Total");
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(replacement).toHaveValue("Total");
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    expect(replacement).toHaveValue("Total due ");
    await userEvent.keyboard("{Control>}y{/Control}");
    expect(replacement).toHaveValue("Total due now");

    const historyKeys = windowKeydown.mock.calls.filter(([event]) =>
      ["z", "Z", "y"].includes((event as KeyboardEvent).key),
    );
    expect(historyKeys).toHaveLength(0);
    window.removeEventListener("keydown", windowKeydown);
  });

  it("blocks applying malformed or unknown style tags", async () => {
    evalTS.mockResolvedValueOnce({
      groups: [{ text: "Repeated label", count: 2 }],
      styles: [{ id: 1, font: "Arial-BoldMT", size: 12 }],
    });

    render(Text);
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Edit text: Repeated label",
      }),
    );
    const replacement = screen.getByRole("textbox", {
      name: "New text",
    });
    const apply = screen.getByRole("button", { name: "Apply to 2 frames" });

    await userEvent.clear(replacement);
    await userEvent.type(replacement, "<1>Open");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Style <1> is missing its closing tag.",
    );
    expect(apply).toBeDisabled();

    await userEvent.clear(replacement);
    await userEvent.type(replacement, "<2>x</2>");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Style 2 doesn't exist in this document.",
    );
    expect(apply).toBeDisabled();
  });

  it("allows a paint between showing the loading state and starting the scan", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => frames.push(callback)),
    );
    evalTS.mockResolvedValueOnce({ groups: [], styles: [] });

    render(Text);
    await waitFor(() => expect(frames).toHaveLength(1));

    expect(screen.getByRole("status")).toHaveTextContent(
      "Scanning Illustrator text…",
    );
    expect(
      screen.queryByRole("button", { name: "Refresh" }),
    ).not.toBeInTheDocument();
    expect(evalTS).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);

    frames[0](0);
    await tick();

    expect(evalTS).not.toHaveBeenCalled();
    expect(frames).toHaveLength(2);
    frames[1](16);

    await waitFor(() =>
      expect(evalTS).toHaveBeenCalledWith("fetchDocSelectors", true),
    );
    expect(evalTS).toHaveBeenCalledTimes(4);
    expect(
      await screen.findByText(
        "No matching text found across multiple artboards.",
      ),
    ).toBeInTheDocument();
  });

  it("does not start a deferred scan after leaving the tab", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => frames.push(callback)),
    );
    const { unmount } = render(Text);
    await waitFor(() => expect(frames).toHaveLength(1));

    await unmount();
    frames[0](0);
    expect(frames).toHaveLength(2);
    frames[1](16);
    await tick();

    expect(evalTS).not.toHaveBeenCalled();
  });

  it("shows a loading message until the text has loaded", async () => {
    let resolveLoad: (value: unknown) => void = () => {};
    evalTS.mockImplementation((functionName: string) => {
      if (functionName === "fetchDocSelectors") {
        return new Promise((resolve) => (resolveLoad = resolve));
      }
      if (functionName === "fetchTextTranslationDocument") {
        return Promise.resolve({ identity: "", saved: false, data: {} });
      }
      if (functionName === "getActiveDocumentIdentity") {
        return Promise.resolve("");
      }
      return Promise.resolve(undefined);
    });

    render(Text);

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Scanning Illustrator text…",
    );
    expect(document.querySelector(".spinner")).not.toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(
      screen.queryByText("No matching text found across multiple artboards."),
    ).not.toBeInTheDocument();

    await waitFor(() => expect(evalTS).toHaveBeenCalled());
    resolveLoad({ groups: [{ text: "Label", count: 2 }], styles: [] });
    expect(
      await screen.findByRole("button", {
        name: "Edit text: Label",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Scanning Illustrator text…"),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox")).toBeInTheDocument();
  });

  it("cycles plain text instances in both directions and resets on reopen", async () => {
    evalTS.mockImplementation(async (name: string) =>
      name === "fetchDocSelectors"
        ? { groups: [{ text: "Label", count: 2 }], styles: [] }
        : true,
    );
    render(Text);
    const card = await screen.findByRole("button", {
      name: "Edit text: Label",
    });
    await userEvent.click(card);
    evalTS.mockClear();
    const next = screen.getByRole("button", { name: "Next text instance" });
    const previous = screen.getByRole("button", {
      name: "Previous text instance",
    });
    await userEvent.click(previous);
    expect(evalTS).toHaveBeenLastCalledWith("revealDocText", "Label", 1);
    expect(screen.getByText("2/2")).toBeInTheDocument();
    await userEvent.click(next);
    expect(evalTS).toHaveBeenLastCalledWith("revealDocText", "Label", 0);
    await userEvent.click(previous);
    expect(evalTS).toHaveBeenLastCalledWith("revealDocText", "Label", 1);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(card);
    await userEvent.click(
      screen.getByRole("button", { name: "Next text instance" }),
    );
    expect(evalTS).toHaveBeenLastCalledWith("revealDocText", "Label", 0);
  });

  it("reports failed reveals without advancing the instance", async () => {
    evalTS.mockImplementation(async (name: string) =>
      name === "fetchDocSelectors"
        ? { groups: [{ text: "Label", count: 2 }], styles: [] }
        : false,
    );
    render(Text);
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit text: Label" }),
    );
    evalTS.mockClear();
    const next = screen.getByRole("button", { name: "Next text instance" });
    await userEvent.click(next);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This text could not be found",
    );
    await userEvent.click(next);
    expect(evalTS).toHaveBeenNthCalledWith(2, "revealDocText", "Label", 0);
  });

  it("pans Illustrator to the text when styled original text is clicked", async () => {
    const styled = "Total: <1>$5</1>";
    evalTS.mockImplementation(async (functionName: string) => {
      if (functionName === "fetchDocSelectors") {
        return {
          groups: [{ text: styled, count: 2 }],
          styles: [{ id: 1, font: "Arial-BoldMT", size: 12 }],
        };
      }
      return true;
    });

    render(Text);
    const card = await screen.findByRole("button", {
      name: `Edit text: ${styled}`,
    });
    await userEvent.click(card);
    evalTS.mockClear();

    const dialog = screen.getByRole("dialog", {
      name: "Edit text",
    });
    const original = dialog.querySelector(".original-text .styled");
    expect(original).not.toBeNull();
    await userEvent.click(original as Element);
    await userEvent.click(original as Element);

    expect(evalTS).toHaveBeenNthCalledWith(1, "revealDocText", styled, 0);
    expect(evalTS).toHaveBeenNthCalledWith(2, "revealDocText", styled, 1);

    // Plain text and the live preview don't trigger a reveal.
    evalTS.mockClear();
    await userEvent.click(
      screen.getByText(/^Total:/, { selector: ".original-text" }),
    );
    const replacement = screen.getByRole("textbox", {
      name: "New text",
    });
    await userEvent.type(replacement, "!");
    const preview = dialog.querySelector(".preview .styled");
    expect(preview).not.toBeNull();
    await userEvent.click(preview as Element);
    expect(evalTS).not.toHaveBeenCalled();
  });

  it("saves canonical document languages immediately and keeps removal atomic on cancel", async () => {
    const savedStore = {
      schemaVersion: 1,
      sourceLanguage: "en",
      languages: ["en"],
      nextMessageId: 1,
      messages: [],
    };
    evalTS.mockImplementation(
      async (functionName: string, ...params: unknown[]) => {
        if (functionName === "fetchDocSelectors") {
          return {
            groups: [
              { text: "Label", count: 2, signature: "source", styleKeys: [] },
            ],
            styles: [],
            identity: "/project/map.ai",
          };
        }
        if (functionName === "fetchTextTranslationDocument") {
          return {
            identity: "/project/map.ai",
            saved: true,
            data: savedStore,
          };
        }
        if (functionName === "getActiveDocumentIdentity") {
          return "/project/map.ai";
        }
        if (functionName === "saveTextTranslations") {
          Object.assign(savedStore, params[1]);
          return { ok: true, identity: "/project/map.ai" };
        }
        return undefined;
      },
    );

    render(Text);
    await screen.findByRole("button", { name: "Edit text: Label" });
    await clickManage();
    const languagePicker = screen.getByRole("combobox", {
      name: "Add document language",
    });
    expect(screen.getByRole("option", { name: "French" })).toBeInTheDocument();
    await userEvent.selectOptions(languagePicker, "__custom__");
    await userEvent.type(
      screen.getByRole("textbox", { name: "Custom language tag" }),
      "fr-ca",
    );
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(savedStore.languages).toEqual(["en", "fr-CA"]);
    });
    expect(evalTS).toHaveBeenCalledWith(
      "saveTextTranslations",
      "/project/map.ai",
      expect.objectContaining({ languages: ["en", "fr-CA"] }),
    );

    expect(
      screen.queryByRole("button", { name: "Remove en" }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Change source language en" }),
    );
    expect(screen.getByText(/only relabels the/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(savedStore.sourceLanguage).toBe("en");
    expect(savedStore.languages).toEqual(["en", "fr-CA"]);
  });

  it("retains target drafts and saves structured translations without changing source text", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const store = {
      schemaVersion: 1,
      sourceLanguage: "en",
      languages: ["en", "fr", "de"],
      nextMessageId: 1,
      messages: [],
    };
    evalTS.mockImplementation(async (functionName: string) => {
      if (functionName === "fetchDocSelectors") {
        return {
          groups: [
            { text: "Label", count: 2, signature: "source", styleKeys: [] },
          ],
          styles: [],
          identity: "/project/map.ai",
        };
      }
      if (functionName === "fetchTextTranslationDocument") {
        return { identity: "/project/map.ai", saved: true, data: store };
      }
      if (functionName === "getActiveDocumentIdentity") {
        return "/project/map.ai";
      }
      if (functionName === "saveTextTranslations") {
        return { ok: true, identity: "/project/map.ai" };
      }
      if (functionName === "replaceDocText") {
        throw new Error("translation saving must not replace Illustrator text");
      }
      return undefined;
    });

    render(Text);
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit text: Label" }),
    );
    const target = screen.getByRole("combobox", { name: "Language" });
    expect(target).toHaveTextContent(/\(en\) — Source/);
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Translations use the original layout/),
    ).not.toBeInTheDocument();
    const sourceEditor = screen.getByRole("textbox", { name: "New text" });
    expect(sourceEditor).toHaveValue("Label");
    await userEvent.type(sourceEditor, " updated");
    await chooseLanguage("fr");
    const editor = screen.getByRole("textbox", { name: "New text" });
    expect(editor).toHaveValue("");
    await userEvent.type(editor, "Salut");
    await chooseLanguage("en");
    expect(screen.getByRole("textbox", { name: "New text" })).toHaveValue(
      "Label updated",
    );
    expect(
      screen.getByRole("button", { name: "Apply to 2 frames" }),
    ).toBeEnabled();
    await chooseLanguage("fr");
    expect(screen.getByRole("textbox", { name: "New text" })).toHaveValue(
      "Salut",
    );
    await chooseLanguage("de");
    await userEvent.type(
      screen.getByRole("textbox", { name: "New text" }),
      "Hallo",
    );
    await chooseLanguage("fr");
    expect(screen.getByRole("textbox", { name: "New text" })).toHaveValue(
      "Salut",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Save translation" }),
    );
    expect(confirm).toHaveBeenCalledWith(
      "Saving this translation will discard the unsaved source text change. Continue?",
    );

    await waitFor(() => {
      expect(evalTS).toHaveBeenCalledWith(
        "saveTextTranslations",
        "/project/map.ai",
        expect.objectContaining({
          messages: [
            expect.objectContaining({
              id: "m1",
              sourceText: "Label",
              translations: {
                fr: [{ text: "Salut", styleKey: null }],
                de: [{ text: "Hallo", styleKey: null }],
              },
            }),
          ],
        }),
      );
    });
    expect(evalTS).not.toHaveBeenCalledWith(
      "replaceDocText",
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  it("retains drafts after a failed save and retries unchanged data", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    let saveCount = 0;
    evalTS.mockImplementation(async (functionName: string) => {
      if (functionName === "fetchDocSelectors") {
        return {
          groups: [
            { text: "Label", count: 2, signature: "source", styleKeys: [] },
          ],
          styles: [],
          identity: "/project/map.ai",
        };
      }
      if (functionName === "fetchTextTranslationDocument") {
        return {
          identity: "/project/map.ai",
          saved: true,
          data: {
            schemaVersion: 1,
            sourceLanguage: "en",
            languages: ["en", "fr"],
            nextMessageId: 1,
            messages: [],
          },
        };
      }
      if (functionName === "getActiveDocumentIdentity") {
        return "/project/map.ai";
      }
      if (functionName === "saveTextTranslations") {
        saveCount++;
        return saveCount === 1
          ? { ok: false, reason: "Document could not be saved." }
          : { ok: true, identity: "/project/map.ai" };
      }
      return undefined;
    });

    render(Text);
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit text: Label" }),
    );
    await chooseLanguage("fr");
    const editor = screen.getByRole("textbox", { name: "New text" });
    await userEvent.type(editor, "Bonjour");
    await userEvent.click(
      screen.getByRole("button", { name: "Save translation" }),
    );

    expect(
      await screen.findAllByText("Document could not be saved.", {
        selector: '[role="alert"]',
      }),
    ).toHaveLength(2);
    expect(editor).toHaveValue("Bonjour");
    expect(
      screen.getByRole("dialog", { name: "Edit text" }),
    ).toBeInTheDocument();
    expect(evalTS).not.toHaveBeenCalledWith(
      "replaceDocText",
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Save translation" }),
    );
    await waitFor(() => {
      expect(saveCount).toBe(2);
      expect(
        screen.queryByRole("dialog", { name: "Edit text" }),
      ).not.toBeInTheDocument();
    });
    consoleError.mockRestore();
  });

  it("round-trips literal style-like text and applies document styles to translations", async () => {
    const literal = "literal <1> and \\<1> and \\\\ path";
    const store = {
      schemaVersion: 1,
      sourceLanguage: "en",
      languages: ["en", "fr"],
      nextMessageId: 2,
      messages: [
        {
          id: "m1",
          signature: "source",
          sourceText: "Label",
          reviewedSignature: "",
          styleKeys: ["bold"],
          translations: {
            fr: [{ text: literal, styleKey: null }],
          },
        },
      ],
    };
    let savedStore: unknown;
    let saveCount = 0;
    evalTS.mockImplementation(
      async (functionName: string, ...args: unknown[]) => {
        if (functionName === "fetchDocSelectors") {
          return {
            groups: [
              {
                text: "Label",
                count: 2,
                signature: "source",
                styleKeys: ["bold"],
              },
            ],
            styles: [
              { id: 1, key: "bold", font: "Arial-BoldMT", size: 12 },
              { id: 2, key: "other", font: "Arial-ItalicMT", size: 12 },
            ],
            identity: "/project/map.ai",
          };
        }
        if (functionName === "fetchTextTranslationDocument") {
          return { identity: "/project/map.ai", saved: true, data: store };
        }
        if (functionName === "getActiveDocumentIdentity") {
          return "/project/map.ai";
        }
        if (functionName === "saveTextTranslations") {
          saveCount++;
          savedStore = args[1];
          return { ok: true, identity: "/project/map.ai" };
        }
        return undefined;
      },
    );

    render(Text);
    expect(await screen.findByText("1 of 1 translations")).toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit text: Label" }),
    );
    await chooseLanguage("fr");
    const editor = screen.getByRole("textbox", {
      name: "New text",
    }) as HTMLTextAreaElement;
    expect(editor.value).toContain("\\<1>");
    expect(
      screen.getByRole("button", {
        name: /Apply Style 2.*to translation/,
      }),
    ).toBeInTheDocument();

    await userEvent.type(editor, "!");
    await userEvent.keyboard("{Backspace}");
    await userEvent.click(
      screen.getByRole("button", { name: "Save translation" }),
    );
    await waitFor(() => expect(savedStore).toBeDefined());
    const savedMessage = (savedStore as typeof store).messages[0];
    expect(savedMessage.translations.fr).toEqual([
      { text: literal, styleKey: null },
    ]);
    expect(savedMessage).not.toHaveProperty("reviewedSignature");

    await userEvent.click(
      await screen.findByRole("button", { name: "Edit text: Label" }),
    );
    await chooseLanguage("fr");
    const invalidEditor = screen.getByRole("textbox", {
      name: "New text",
    }) as HTMLTextAreaElement;
    await userEvent.clear(invalidEditor);
    await userEvent.type(invalidEditor, "not source-styled");
    invalidEditor.setSelectionRange(0, invalidEditor.value.length);
    await userEvent.click(
      screen.getByRole("button", {
        name: /Apply Style 2.*to translation/,
      }),
    );
    expect(invalidEditor).toHaveValue("<2>not source-styled</2>");
    await userEvent.click(
      screen.getByRole("button", { name: "Save translation" }),
    );
    await waitFor(() => expect(saveCount).toBe(2));
    const savedMessageAfterStyling = (savedStore as typeof store).messages[0];
    expect(savedMessageAfterStyling.translations.fr).toEqual([
      { text: "not source-styled", styleKey: "other" },
    ]);
    expect(savedMessageAfterStyling.styleKeys).toContain("other");
  });

  it("does not call hidden singletons orphaned in repeated-only scope", async () => {
    const store = {
      schemaVersion: 1,
      sourceLanguage: "en",
      languages: ["en", "fr"],
      nextMessageId: 2,
      messages: [
        {
          id: "m1",
          signature: "singleton",
          sourceText: "Only here",
          styleKeys: [],
          translations: { fr: [{ text: "Ici", styleKey: null }] },
        },
      ],
    };
    evalTS.mockImplementation(
      async (functionName: string, ...args: unknown[]) => {
        if (functionName === "fetchDocSelectors") {
          return {
            groups:
              args[1] === true
                ? [
                    {
                      text: "Repeated",
                      count: 2,
                      signature: "repeated",
                      styleKeys: [],
                    },
                    {
                      text: "Only here",
                      count: 1,
                      signature: "singleton",
                      styleKeys: [],
                    },
                  ]
                : [
                    {
                      text: "Repeated",
                      count: 2,
                      signature: "repeated",
                      styleKeys: [],
                    },
                  ],
            styles: [],
            identity: "/project/map.ai",
          };
        }
        if (functionName === "fetchTextTranslationDocument") {
          return { identity: "/project/map.ai", saved: true, data: store };
        }
        if (functionName === "getActiveDocumentIdentity") {
          return "/project/map.ai";
        }
        return undefined;
      },
    );

    render(Text);
    await screen.findByText("Repeated");
    expect(
      screen.queryByText(/saved translation group\(s\) no longer match/),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Show all text" }),
    );
    await screen.findByText("Only here");
    expect(
      screen.queryByText(/saved translation group\(s\) no longer match/),
    ).not.toBeInTheDocument();
  });

  it("preserves current translations when an orphan conflicts during reassignment", async () => {
    const store = {
      schemaVersion: 1,
      sourceLanguage: "en",
      languages: ["en", "fr"],
      nextMessageId: 3,
      messages: [
        {
          id: "m1",
          signature: "current",
          sourceText: "Label",
          styleKeys: [],
          translations: { fr: [{ text: "Current", styleKey: null }] },
        },
        {
          id: "m2",
          signature: "orphan",
          sourceText: "Old label",
          styleKeys: [],
          translations: { fr: [{ text: "Old translation", styleKey: null }] },
        },
      ],
    };
    evalTS.mockImplementation(
      async (functionName: string, ...args: unknown[]) => {
        if (functionName === "fetchDocSelectors") {
          return {
            groups: [
              { text: "Label", count: 1, signature: "current", styleKeys: [] },
            ],
            styles: [],
            identity: "/project/map.ai",
          };
        }
        if (functionName === "fetchTextTranslationDocument") {
          return { identity: "/project/map.ai", saved: true, data: store };
        }
        if (functionName === "getActiveDocumentIdentity") {
          return "/project/map.ai";
        }
        if (functionName === "saveTextTranslations") {
          return { ok: true, identity: args[0] };
        }
        return undefined;
      },
    );

    render(Text);
    await userEvent.click(
      await screen.findByRole("button", { name: "Show all text" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit text: Label" }),
    );
    await chooseLanguage("fr");
    await userEvent.selectOptions(
      screen.getByLabelText("Reassign saved translations"),
      "m2",
    );
    await userEvent.click(screen.getByRole("button", { name: "Reassign" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "already has a different fr translation",
    );
    expect(evalTS).not.toHaveBeenCalledWith(
      "saveTextTranslations",
      expect.anything(),
      expect.anything(),
    );
  });

  it("isolates translation metadata between same-named Illustrator documents", async () => {
    let activeDocument = 0;
    const savedIdentities: string[] = [];
    evalTS.mockImplementation(
      async (functionName: string, ...params: unknown[]) => {
        if (functionName === "fetchDocSelectors") {
          activeDocument++;
          return {
            groups: [
              {
                text:
                  activeDocument === 1 ? "First document" : "Second document",
                count: 2,
                signature: `source-${activeDocument}`,
                styleKeys: [],
              },
            ],
            styles: [],
            identity:
              activeDocument === 1 ? "/folder-a/map.ai" : "/folder-b/map.ai",
          };
        }
        if (functionName === "fetchTextTranslationDocument") {
          return {
            identity:
              activeDocument === 1 ? "/folder-a/map.ai" : "/folder-b/map.ai",
            saved: true,
            data: {
              schemaVersion: 1,
              sourceLanguage: "en",
              languages: ["en"],
              nextMessageId: 1,
              messages: [],
            },
          };
        }
        if (functionName === "getActiveDocumentIdentity") {
          return activeDocument === 1 ? "/folder-a/map.ai" : "/folder-b/map.ai";
        }
        if (functionName === "saveTextTranslations") {
          savedIdentities.push(params[0] as string);
          return { ok: true, identity: params[0] };
        }
        return undefined;
      },
    );

    render(Text);
    await screen.findByRole("button", { name: "Edit text: First document" });
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByRole("button", { name: "Edit text: Second document" });
    expect(
      screen.queryByRole("button", { name: "Edit text: First document" }),
    ).not.toBeInTheDocument();

    await clickManage();
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Add document language" }),
      "fr",
    );
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(savedIdentities).toEqual(["/folder-b/map.ai"]);
    });
  });

  it("surfaces bridge failures when text cannot be loaded", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    evalTS.mockRejectedValueOnce(new Error("No active document"));

    render(Text);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load Illustrator text: No active document",
    );
    consoleError.mockRestore();
  });

  describe("language removal deletes saved translations", () => {
    const seg = (text: string) => [{ text, styleKey: null }];
    const makeStore = (): TextTranslationStore => ({
      schemaVersion: 1,
      sourceLanguage: "en",
      languages: ["en", "fr", "de"],
      nextMessageId: 3,
      messages: [
        {
          id: "m1",
          signature: "source",
          sourceText: "Label",
          styleKeys: [],
          translations: { fr: seg("Etiquette"), de: seg("Beschriftung") },
        },
        {
          id: "m2",
          signature: "gone",
          sourceText: "Unmatched",
          styleKeys: [],
          translations: { fr: seg("Orphelin"), de: seg("Waise") },
        },
      ],
    });

    function setup(failSaves = { count: 0 }) {
      let saved: TextTranslationStore = makeStore();
      const attempts: unknown[] = [];
      evalTS.mockImplementation(
        async (functionName: string, ...params: unknown[]) => {
          if (functionName === "fetchDocSelectors") {
            return {
              groups: [
                { text: "Label", count: 2, signature: "source", styleKeys: [] },
              ],
              styles: [],
              identity: "/project/map.ai",
            };
          }
          if (functionName === "fetchTextTranslationDocument") {
            return { identity: "/project/map.ai", saved: true, data: saved };
          }
          if (functionName === "getActiveDocumentIdentity") {
            return "/project/map.ai";
          }
          if (functionName === "saveTextTranslations") {
            attempts.push(params[1]);
            if (failSaves.count > 0) {
              failSaves.count--;
              return { ok: false, reason: "Disk full" };
            }
            try {
              saved = canonicalizeTextTranslationStore(
                parseTextTranslationStore(params[1]),
                canonicalizeLanguageTag,
              );
              parseTextTranslationStore(saved);
            } catch (error) {
              return { ok: false, reason: (error as Error).message };
            }
            return { ok: true, identity: "/project/map.ai" };
          }
          return undefined;
        },
      );
      return {
        get saved() {
          return saved;
        },
        attempts,
      };
    }

    async function openManage() {
      render(Text);
      await screen.findByRole("button", { name: "Edit text: Label" });
      await clickManage();
    }

    it("removes a target from every message, keeps others, and re-add starts empty", async () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const db = setup();
      await openManage();
      await userEvent.click(screen.getByRole("button", { name: "Remove fr" }));
      await waitFor(() => {
        expect(db.saved.languages).toEqual(["en", "de"]);
      });
      expect(window.confirm).toHaveBeenCalledWith(
        expect.stringMatching(/permanently deleted/),
      );
      expect(db.saved.messages.map((m) => Object.keys(m.translations))).toEqual(
        [["de"], ["de"]],
      );
      expect(db.saved.messages[1]).toMatchObject({
        id: "m2",
        signature: "gone",
        sourceText: "Unmatched",
      });
      expect(db.saved.messages[0].translations.de).toEqual(seg("Beschriftung"));

      await userEvent.selectOptions(
        screen.getByRole("combobox", { name: "Add document language" }),
        "fr",
      );
      await userEvent.click(screen.getByRole("button", { name: "Add" }));
      await waitFor(() => {
        expect(db.saved.languages).toEqual(["en", "de", "fr"]);
      });
      for (const message of db.saved.messages) {
        expect(message.translations.fr).toBeUndefined();
      }
    });

    it("does nothing when the removal confirmation is declined", async () => {
      vi.spyOn(window, "confirm").mockReturnValue(false);
      const db = setup();
      await openManage();
      await userEvent.click(screen.getByRole("button", { name: "Remove fr" }));
      expect(db.attempts).toHaveLength(0);
      expect(db.saved.languages).toEqual(["en", "fr", "de"]);
    });

    it("relabels the source to an unadded language and keeps target translations", async () => {
      const db = setup();
      db.saved.messages[0].translations.en = seg("Label");
      await openManage();
      await userEvent.click(
        screen.getByRole("button", { name: "Change source language en" }),
      );
      await userEvent.click(
        screen.getByRole("combobox", { name: "Source language" }),
      );
      expect(screen.queryByText(/\(fr\)/)).not.toBeInTheDocument();
      await userEvent.click(await screen.findByText("Spanish (es)"));
      await userEvent.click(
        screen.getByRole("button", { name: "Change source" }),
      );
      await waitFor(() => {
        expect(db.saved.sourceLanguage).toBe("es");
      });
      expect(db.saved.languages).toEqual(["es", "fr", "de"]);
      for (const message of db.saved.messages) {
        expect(message.translations.en).toBeUndefined();
      }
      expect(db.saved.messages[0].translations.de).toEqual(seg("Beschriftung"));
    });

    it("keeps the store and offers retry after a failed removal save", async () => {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const db = setup({ count: 1 });
      await openManage();
      await userEvent.click(screen.getByRole("button", { name: "Remove fr" }));
      expect(await screen.findAllByText(/Disk full/)).not.toHaveLength(0);
      expect(db.saved.languages).toEqual(["en", "fr", "de"]);
      expect(db.saved.messages[1].translations.fr).toEqual(seg("Orphelin"));
      expect(
        screen.getByRole("button", { name: "Remove fr" }),
      ).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Remove fr" }));
      await waitFor(() => {
        expect(db.saved.languages).toEqual(["en", "de"]);
      });
      expect(db.saved.messages[1].translations.fr).toBeUndefined();
    });
  });
});
