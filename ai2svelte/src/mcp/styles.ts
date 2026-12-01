// Styles for the MCP server: the shadow/animation presets, checks on the SCSS an
// assistant writes, merging it into the document's styles, and a check that the
// selectors it used exist in the exported component. The panel's Styles tab
// writes the same `@include shadow-<name>(#hex)` / `@include animation-<name>()`
// lines (Shadows.svelte, Animations.svelte); the mixins behind them are
// generated at export from the library (cssUtils generateAllMixins).
import type {
  AtRule,
  ChildNode,
  Container,
  Declaration,
  Root,
  Rule,
} from "postcss";
import scss from "postcss-scss";
import { getStyleLibrary, toCamelCase } from "../js/main/utils/cssUtils";

export function listPresets() {
  const { shadows, animations } = getStyleLibrary();
  return {
    shadows: shadows.map((s) => {
      const name = toCamelCase(s.id);
      return {
        name,
        // every bundled shadow is a text-shadow
        kind: s.shadow.split(":")[0].trim(),
        usage: `@include shadow-${name}(#000000);`,
      };
    }),
    animations: animations.map((a) => ({
      name: a.name,
      appliesTo: a.candidate,
      arguments: a.arguments,
      usage: `@include animation-${a.name}();`,
      // the Animations tab also adds this declaration next to the include
      animation: a.animationRule,
    })),
  };
}

const parse = (text: string): Root => scss.parse(text);

const closest = (name: string, names: string[]) =>
  names.find((n) => n.toLowerCase() === name.toLowerCase());

/**
 * Problems in agent-written SCSS that would break the user's build or silently
 * drop a style: SCSS that doesn't parse, and shadow/animation includes the
 * export can't generate a mixin for (unknown or wrongly-cased names; a shadow
 * colour that isn't hex; missing parentheses).
 */
export function validateStyles(text: string): string[] {
  let root: Root;
  try {
    root = parse(text);
  } catch (error) {
    return [
      `The SCSS doesn't parse: ${error instanceof Error ? error.message : error}`,
    ];
  }
  const { shadows, animations } = listPresets();
  const shadowNames = shadows.map((s) => s.name);
  const animationNames = animations.map((a) => a.name);
  const problems: string[] = [];
  root.walkAtRules("include", (rule) => {
    const params = rule.params.trim();
    const shadow = /^shadow-([^\s(]+)\s*(?:\((.*)\))?$/s.exec(params);
    if (shadow) {
      const [, name, color] = shadow;
      if (!shadowNames.includes(name)) {
        const hint = closest(name, shadowNames);
        problems.push(
          `@include ${params}: no shadow named "${name}"${hint ? ` (names are case-sensitive: "${hint}")` : ""}. See ai2svelte_get_styles.`,
        );
      } else if (
        color === undefined ||
        !/^#[0-9a-fA-F]{3,8}$/.test(color.trim())
      ) {
        problems.push(
          `@include ${params}: a shadow takes a hex colour, e.g. shadow-${name}(#000000).`,
        );
      }
      return;
    }
    const animation = /^animation-([^\s(]+)\s*(\(.*\))?$/s.exec(params);
    if (animation) {
      const [, name, args] = animation;
      if (!animationNames.includes(name)) {
        const hint = closest(name, animationNames);
        problems.push(
          `@include ${params}: no animation named "${name}"${hint ? ` (names are case-sensitive: "${hint}")` : ""}. See ai2svelte_get_styles.`,
        );
      } else if (args === undefined) {
        problems.push(
          `@include ${params}: write the parentheses, e.g. animation-${name}().`,
        );
      }
    }
  });
  return problems;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

// "a 1s, b 2s" -> ["a 1s", "b 2s"], not splitting inside parentheses
function splitTopLevel(value: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") depth--;
    else if (value[i] === "," && depth === 0) {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts.filter(Boolean);
}

// A node copied from the added text keeps that text's spacing ("a { b: c }"
// on one line, nothing before it): give it line breaks that fit where it lands.
function appendTidy(target: Container, node: ChildNode) {
  const copy = node.clone();
  if (target.type === "root") {
    copy.raws.before = target.nodes?.length ? "\n\n" : "";
  } else {
    const first = target.nodes?.[0];
    copy.raws.before = first?.raws.before?.includes("\n")
      ? first.raws.before
      : "\n  ";
    if (!target.raws.after?.includes("\n")) target.raws.after = "\n";
  }
  target.append(copy);
}

function mergeInto(target: Container, node: ChildNode) {
  const same = (other: ChildNode) =>
    other.type === node.type &&
    squash(other.toString(scss)) === squash(node.toString(scss));
  if (node.type === "decl") {
    const existing = (target.nodes ?? []).filter(
      (n): n is Declaration => n.type === "decl" && n.prop === node.prop,
    );
    const last = existing[existing.length - 1];
    if (!last) return appendTidy(target, node);
    if (node.prop === "animation") {
      // a second "animation:" would override the first: combine, as the panel does
      const have = splitTopLevel(last.value).map(squash);
      const add = splitTopLevel(node.value).filter(
        (v) => !have.includes(squash(v)),
      );
      if (add.length)
        last.value = [...splitTopLevel(last.value), ...add].join(", ");
    } else {
      last.value = node.value;
      last.important = node.important;
    }
    return;
  }
  if (!(target.nodes ?? []).some(same)) appendTidy(target, node);
}

/**
 * Adds `added` to the document's existing styles, the way the Styles tab does
 * when you tick a shadow or animation: a rule with an existing selector gets
 * the new lines, anything already there is skipped, and an `animation:` value
 * is extended instead of overridden. Everything else in `existing` is kept.
 */
export function mergeStyles(existing: string, added: string): string {
  const base = parse(existing);
  const incoming = parse(added);
  incoming.each((node) => {
    if (node.type === "rule") {
      const target = (base.nodes ?? []).find(
        (n): n is Rule =>
          n.type === "rule" && squash(n.selector) === squash(node.selector),
      );
      if (!target) {
        appendTidy(base, node);
      } else {
        node.each((child) => {
          mergeInto(target, child);
        });
      }
      return;
    }
    mergeInto(base, node);
  });
  return base.toString(scss);
}

/**
 * Class and id names in the styles' selectors that appear nowhere in the
 * exported component's markup (outside its own <style> block): the rule
 * matches nothing. Conservative: a name found anywhere in the markup counts
 * as a match, so this flags wrong guesses, not near-misses.
 */
export function unmatchedSelectors(
  styleText: string,
  svelte: string[],
): string[] {
  let root: Root;
  try {
    root = parse(styleText);
  } catch {
    return [];
  }
  const markup = svelte
    .map((s) => s.replace(/<style[\s\S]*?<\/style>/g, ""))
    .join("\n");
  const missing = new Set<string>();
  root.walkRules((rule) => {
    // keyframe steps and nested selectors aren't ours to judge
    if (
      rule.parent?.type === "atrule" &&
      /keyframes$/i.test((rule.parent as AtRule).name)
    )
      return;
    for (const selector of rule.selectors) {
      if (selector.includes("&")) continue;
      const bare = selector
        .replace(/\[[^\]]*\]/g, "")
        .replace(/:{1,2}[\w-]+(\([^)]*\))?/g, "");
      for (const [, token] of bare.matchAll(/([#.][\w-]+)/g)) {
        if (!markup.includes(token.slice(1))) missing.add(token);
      }
    }
  });
  return [...missing];
}
