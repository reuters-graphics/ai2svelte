// Manual text translations for the MCP server: the data the panel's Text tab
// reads and writes (TEXT_TRANSLATIONS_KEY in the document), through the same
// ExtendScript calls (fetchDocSelectors, fetchTextTranslationDocument,
// saveTextTranslations). Text is shown with the Text tab's <n>...</n> style
// marks, so a translation can keep bold or coloured runs.
import {
  escapeStyledText,
  parseStyledText,
  styleCloseTag,
  styleOpenTag,
} from "../shared/styledText";
import {
  allocateTranslationMessage,
  canonicalizeTextTranslationStore,
  cloneTextTranslationStore,
  findMessageBySignature,
  parseTextTranslationStore,
  type TextTranslationStore,
  type TranslationSegment,
} from "../shared/textTranslations";
import { canonicalizeLanguageTag } from "../js/main/utils/languages";
import { literal, type Run } from "./ai2svelte";

// The fields used here of fetchDocSelectors' DocTextData (src/jsx/ilst/
// fetchSelectors.ts; not imported, it needs the Illustrator types)
type DocTextData = {
  groups: {
    text: string;
    count: number;
    signature: string;
    styleKeys: string[];
  }[];
  styles: { id: number; key: string; font: string; size: number }[];
};

type Scan = DocTextData & {
  name: string;
  identity: string;
  store: unknown;
};

// all text (includeAllText), not only repeated text: every frame can be translated
async function scan(run: Run): Promise<Scan> {
  return run(
    `
if (!app.documents.length) throw new Error("No document is open in Illustrator.");
var data = A.fetchDocSelectors(false, true);
var t = A.fetchTextTranslationDocument();
return { name: String(app.activeDocument.name), groups: data.groups, styles: data.styles,
  identity: t.identity, store: t.data };`,
    300,
  );
}

const storeOf = (value: unknown) =>
  canonicalizeTextTranslationStore(
    parseTextTranslationStore(value),
    canonicalizeLanguageTag,
  );

/** Segments -> the Text tab's marked text. A style the document no longer has is dropped to plain text. */
export function toMarked(
  segments: TranslationSegment[],
  styles: DocTextData["styles"],
) {
  return segments
    .map((segment) => {
      const style =
        segment.styleKey === null
          ? undefined
          : styles.find((s) => s.key === segment.styleKey);
      const text = escapeStyledText(segment.text);
      return style
        ? styleOpenTag(style.id) + text + styleCloseTag(style.id)
        : text;
    })
    .join("");
}

/** Marked text -> segments, as the Text tab's editorToTranslation. */
export function fromMarked(text: string, styles: DocTextData["styles"]) {
  const parsed = parseStyledText(text);
  if (parsed.error) throw new Error(parsed.error);
  return parsed.segments.map((segment) => {
    if (segment.styleId === null) return { text: segment.text, styleKey: null };
    const style = styles.find((s) => s.id === segment.styleId);
    if (!style) {
      throw new Error(`style <${segment.styleId}> isn't in this document`);
    }
    return { text: segment.text, styleKey: style.key };
  });
}

/** Groups with no translation in each target language: they render blank in that language. */
export function missingByLanguage(
  store: TextTranslationStore,
  groups: DocTextData["groups"],
) {
  const missing: Record<string, number> = {};
  for (const language of store.languages) {
    if (language === store.sourceLanguage) continue;
    missing[language] = groups.filter(
      (g) =>
        !findMessageBySignature(store, g.signature)?.translations[language],
    ).length;
  }
  return missing;
}

export async function getText(run: Run) {
  const s = await scan(run);
  const store = storeOf(s.store);
  const targets = store.languages.filter((l) => l !== store.sourceLanguage);
  return {
    document: s.name,
    saved: !!s.identity,
    sourceLanguage: store.sourceLanguage,
    languages: store.languages,
    styles: s.styles.map(({ id, font, size }) => ({ id, font, size })),
    groups: s.groups.map((g) => {
      const message = findMessageBySignature(store, g.signature);
      const translations: Record<string, string | null> = {};
      for (const language of targets) {
        const segments = message?.translations[language];
        translations[language] = segments ? toMarked(segments, s.styles) : null;
      }
      return {
        signature: g.signature,
        text: g.text,
        copies: g.count,
        translations,
      };
    }),
    missing: missingByLanguage(store, s.groups),
  };
}

export type TranslationInput = {
  addLanguages?: string[];
  translations?: { signature: string; language: string; text: string }[];
};

/**
 * Applies translations the way the Text tab saves one row: message by
 * signature, source text and style keys refreshed from the scan, empty text
 * removes it. All or nothing: any invalid entry saves nothing.
 */
export function applyTranslations(
  current: TextTranslationStore,
  s: Pick<DocTextData, "groups" | "styles">,
  input: TranslationInput,
) {
  const next = cloneTextTranslationStore(current);
  const errors: string[] = [];
  for (const raw of input.addLanguages ?? []) {
    let tag: string;
    try {
      tag = canonicalizeLanguageTag(raw);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      continue;
    }
    if (!next.languages.some((l) => l.toLowerCase() === tag.toLowerCase())) {
      next.languages.push(tag);
    }
  }
  const styleKeys = s.styles.map((style) => style.key);
  (input.translations ?? []).forEach((item, i) => {
    const where = `translations[${i}]`;
    let language: string;
    try {
      language = canonicalizeLanguageTag(item.language);
    } catch (error) {
      errors.push(
        `${where}: ${error instanceof Error ? error.message : error}`,
      );
      return;
    }
    language =
      next.languages.find((l) => l.toLowerCase() === language.toLowerCase()) ??
      language;
    if (language === next.sourceLanguage) {
      errors.push(
        `${where}: ${language} is the source language; edit the Illustrator text instead`,
      );
      return;
    }
    if (!next.languages.includes(language)) {
      errors.push(`${where}: add ${language} with addLanguages first`);
      return;
    }
    const group = s.groups.find((g) => g.signature === item.signature);
    if (!group) {
      errors.push(
        `${where}: no text with that signature (re-read it with ai2svelte_get_text)`,
      );
      return;
    }
    let segments: TranslationSegment[] = [];
    if (item.text.trim() !== "") {
      try {
        segments = fromMarked(item.text, s.styles);
      } catch (error) {
        errors.push(
          `${where}: ${error instanceof Error ? error.message : error}`,
        );
        return;
      }
    }
    const message = allocateTranslationMessage(
      next,
      group.signature,
      group.text,
      group.styleKeys,
    );
    message.sourceText = group.text;
    message.styleKeys = [
      ...new Set([...message.styleKeys, ...group.styleKeys, ...styleKeys]),
    ];
    if (segments.length) message.translations[language] = segments;
    else delete message.translations[language];
  });
  if (errors.length) {
    throw new Error(`Nothing was saved:\n- ${errors.join("\n- ")}`);
  }
  return next;
}

export async function setTranslations(run: Run, input: TranslationInput) {
  const s = await scan(run);
  if (!s.identity) {
    throw new Error(
      `"${s.name}" isn't saved. Save it as .ai (ai2svelte_export with saveAs) before adding translations.`,
    );
  }
  const next = applyTranslations(storeOf(s.store), s, input);
  const result = (await run(
    `return A.saveTextTranslations(${literal(s.identity)}, ${literal(next)});`,
  )) as { ok: boolean; reason?: string };
  if (!result?.ok) {
    throw new Error(result?.reason || "The translations couldn't be saved.");
  }
  return {
    saved: (input.translations ?? []).length,
    languages: next.languages,
    missing: missingByLanguage(next, s.groups),
  };
}
