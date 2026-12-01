import { describe, expect, it } from "vitest";
import { createDefaultTextTranslationStore } from "../../shared/textTranslations";
import type { Run } from "../ai2svelte";
import {
  applyTranslations,
  fromMarked,
  getText,
  missingByLanguage,
  setTranslations,
  toMarked,
} from "../translations";

const styles = [
  { id: 1, key: "bold-key", font: "Arial-Bold", size: 12 },
  { id: 2, key: "red-key", font: "Arial", size: 12 },
];
const groups = [
  {
    text: "Power <1>demand</1>",
    count: 2,
    signature: "sig-a",
    styleKeys: ["bold-key"],
  },
  { text: "Europe", count: 1, signature: "sig-b", styleKeys: [] },
];
const scan = { groups, styles };

describe("style marks", () => {
  it("round-trip between marked text and segments", () => {
    const segments = fromMarked("Demande <1>électrique</1> \\<2>", styles);
    expect(segments).toEqual([
      { text: "Demande ", styleKey: null },
      { text: "électrique", styleKey: "bold-key" },
      { text: " <2>", styleKey: null },
    ]);
    expect(toMarked(segments, styles)).toBe("Demande <1>électrique</1> \\<2>");
  });

  it("rejects a style the document doesn't have, drops a stale one to plain text", () => {
    expect(() => fromMarked("<9>x</9>", styles)).toThrow(/<9>/);
    expect(toMarked([{ text: "x", styleKey: "gone" }], styles)).toBe("x");
  });
});

describe("applyTranslations", () => {
  it("adds a language and saves translations by signature, like the Text tab", () => {
    const next = applyTranslations(createDefaultTextTranslationStore(), scan, {
      addLanguages: ["FR"],
      translations: [
        {
          signature: "sig-a",
          language: "fr",
          text: "Demande <1>électrique</1>",
        },
        { signature: "sig-b", language: "fr", text: "Europe" },
      ],
    });
    expect(next.languages).toEqual(["en", "fr"]);
    expect(next.nextMessageId).toBe(3);
    expect(next.messages[0]).toEqual({
      id: "m1",
      signature: "sig-a",
      sourceText: "Power <1>demand</1>",
      styleKeys: ["bold-key", "red-key"],
      translations: {
        fr: [
          { text: "Demande ", styleKey: null },
          { text: "électrique", styleKey: "bold-key" },
        ],
      },
    });
    expect(missingByLanguage(next, groups)).toEqual({ fr: 0 });
  });

  it("updates an existing message, and empty text removes the translation", () => {
    const once = applyTranslations(createDefaultTextTranslationStore(), scan, {
      addLanguages: ["fr"],
      translations: [{ signature: "sig-b", language: "fr", text: "Europe" }],
    });
    const twice = applyTranslations(once, scan, {
      translations: [{ signature: "sig-b", language: "fr", text: " " }],
    });
    expect(twice.messages).toHaveLength(1);
    expect(twice.messages[0].translations).toEqual({});
    expect(missingByLanguage(twice, groups)).toEqual({ fr: 2 });
    expect(once.messages[0].translations.fr).toBeDefined(); // input not mutated
  });

  it("saves nothing if any entry is invalid, and says why for each", () => {
    const store = createDefaultTextTranslationStore();
    let message = "";
    try {
      applyTranslations(store, scan, {
        addLanguages: ["not a tag!"],
        translations: [
          { signature: "sig-a", language: "en", text: "x" },
          { signature: "sig-a", language: "de", text: "x" },
          { signature: "nope", language: "de", text: "x" },
          { signature: "sig-a", language: "es", text: "<9>x</9>" },
        ],
      });
    } catch (error) {
      message = (error as Error).message;
    }
    const reasons = message.split("\n- ");
    expect(reasons[0]).toBe("Nothing was saved:");
    expect(reasons.slice(1)).toEqual([
      expect.stringMatching(/not a valid BCP 47/),
      expect.stringMatching(/^translations\[0\]: en is the source language/),
      expect.stringMatching(/^translations\[1\]: add de with addLanguages/),
      expect.stringMatching(/^translations\[2\]: add de with addLanguages/),
      expect.stringMatching(/^translations\[3\]: add es with addLanguages/),
    ]);
    expect(store.languages).toEqual(["en"]);
  });
});

describe("applyTranslations: stale text", () => {
  it("rejects a signature that's no longer in the document", () => {
    expect(() =>
      applyTranslations(createDefaultTextTranslationStore(), scan, {
        addLanguages: ["fr"],
        translations: [{ signature: "gone", language: "fr", text: "x" }],
      }),
    ).toThrow(/translations\[0\]: no text with that signature/);
  });
});

describe("tools against a fake Illustrator", () => {
  const fake = (stored: unknown, identity = "id-1") => {
    const calls: string[] = [];
    const run: Run = async (body) => {
      calls.push(body);
      if (body.includes("saveTextTranslations")) return { ok: true, identity };
      return { name: "power.ai", groups, styles, identity, store: stored };
    };
    return { run, calls };
  };

  it("get_text lists groups with translations and what's missing", async () => {
    const stored = applyTranslations(
      createDefaultTextTranslationStore(),
      scan,
      {
        addLanguages: ["fr"],
        translations: [
          {
            signature: "sig-a",
            language: "fr",
            text: "Demande <1>électrique</1>",
          },
        ],
      },
    );
    const result = await getText(fake(stored).run);
    expect(result.languages).toEqual(["en", "fr"]);
    expect(result.groups).toEqual([
      {
        signature: "sig-a",
        text: "Power <1>demand</1>",
        copies: 2,
        translations: { fr: "Demande <1>électrique</1>" },
      },
      {
        signature: "sig-b",
        text: "Europe",
        copies: 1,
        translations: { fr: null },
      },
    ]);
    expect(result.missing).toEqual({ fr: 1 });
  });

  it("set_translations saves through saveTextTranslations with the document identity", async () => {
    const { run, calls } = fake({});
    const result = await setTranslations(run, {
      addLanguages: ["de"],
      translations: [{ signature: "sig-b", language: "de", text: "Europa" }],
    });
    expect(result).toEqual({
      saved: 1,
      languages: ["en", "de"],
      missing: { de: 1 },
    });
    expect(calls.at(-1)).toMatch(/^return A\.saveTextTranslations\("id-1", \{/);
  });

  it("set_translations refuses an unsaved document", async () => {
    await expect(
      setTranslations(fake({}, "").run, { addLanguages: ["de"] }),
    ).rejects.toThrow(/isn't saved/);
  });
});
