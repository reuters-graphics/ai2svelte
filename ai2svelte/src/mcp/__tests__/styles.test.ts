import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";

// outside CEP lib/cep/node exports empty objects; the MCP build swaps in Node
vi.mock("../../js/lib/cep/node", async () => ({
  fs: await import("node:fs"),
  path: await import("node:path"),
  zlib: await import("node:zlib"),
}));
vi.mock("../userData", () => ({ readFile: () => null, writeFile: () => {} }));

import type { Run } from "../ai2svelte";
import { exportDocument, getSelector, getStyles } from "../ai2svelte";
import {
  listPresets,
  mergeStyles,
  unmatchedSelectors,
  validateStyles,
} from "../styles";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});

const presets = listPresets();

describe("presets", () => {
  it("lists the bundled shadows and animations with exact usage", () => {
    expect(presets.shadows).toHaveLength(29);
    expect(presets.shadows[0]).toEqual({
      name: "veganCheese",
      kind: "text-shadow",
      usage: "@include shadow-veganCheese(#000000);",
    });
    const pulse = presets.animations.find((a) => a.name === "pulse");
    expect(pulse).toEqual({
      name: "pulse",
      appliesTo: "shape",
      arguments: "($scale: 0.8)",
      usage: "@include animation-pulse();",
      animation: "pulse 1s ease-in-out 0s infinite",
    });
  });
});

describe("validateStyles", () => {
  it("accepts what the Styles tab writes", () => {
    expect(
      validateStyles(`#g-a {
        @include shadow-gouda(#ff0000);
        @include animation-pulse();
        animation: pulse 1s ease-in-out 0s infinite;
        color: red;
      }
      .g-b { @include animation-heartBeat($scale: 2); }
      // a scss comment
      #g-c { @include some-own-mixin(red); }`),
    ).toEqual([]);
  });

  it("catches an unknown or wrongly cased preset name, which the build would reject", () => {
    const problems = validateStyles(`#a { @include shadow-nope(#000); }
      #b { @include animation-heartbeat(); }
      #c { @include shadow-VEGANCHEESE(#000); }`);
    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatch(/no shadow named "nope"/);
    expect(problems[1]).toMatch(/no animation named "heartbeat".*"heartBeat"/);
    expect(problems[2]).toMatch(/"veganCheese"/);
  });

  it("catches a shadow colour the export can't build a mixin for, and missing parentheses", () => {
    const problems = validateStyles(`#a { @include shadow-gouda(red); }
      #b { @include shadow-gouda; }
      #c { @include shadow-gouda(rgba(0,0,0,.5)); }
      #d { @include animation-pulse; }`);
    expect(problems).toHaveLength(4);
    expect(problems[0]).toMatch(/hex colour/);
    expect(problems[3]).toMatch(/parentheses/);
  });

  it("reports SCSS that doesn't parse", () => {
    expect(validateStyles("#a { color: red;")).toEqual([
      expect.stringMatching(/doesn't parse/),
    ]);
  });
});

describe("mergeStyles", () => {
  const existing = `// kept
#g-a {
  color: red;
  @include shadow-gouda(#000000);
  animation: pulse 1s ease-in-out 0s infinite;
}

.g-b { margin: 0 }
`;

  it("keeps everything already there and appends a new selector", () => {
    const merged = mergeStyles(existing, "#g-new { opacity: .5 }");
    expect(merged).toContain("// kept");
    expect(merged).toContain(".g-b { margin: 0 }");
    expect(merged).toMatch(/#g-new \{\s*opacity: \.5\s*\}/);
    expect(merged.indexOf("#g-new")).toBeGreaterThan(merged.indexOf(".g-b"));
  });

  it("merges into a rule with the same selector and skips what's already there", () => {
    const merged = mergeStyles(
      existing,
      "#g-a { @include shadow-gouda(#000000); @include shadow-brie(#fff); letter-spacing: 1px }",
    );
    expect(merged.match(/shadow-gouda/g)).toHaveLength(1);
    expect(merged).toContain("shadow-brie(#fff)");
    expect(merged).toContain("letter-spacing: 1px");
    expect(merged.match(/#g-a/g)).toHaveLength(1);
  });

  it("extends an animation: value instead of overriding it", () => {
    const merged = mergeStyles(
      existing,
      "#g-a { @include animation-spin(); animation: spin 2s linear 0s infinite; }",
    );
    expect(merged.match(/animation:/g)).toHaveLength(1);
    expect(merged).toContain(
      "animation: pulse 1s ease-in-out 0s infinite, spin 2s linear 0s infinite",
    );
    // the same value twice isn't doubled
    const again = mergeStyles(
      merged,
      "#g-a { animation: spin 2s linear 0s infinite }",
    );
    expect(again).toBe(merged);
  });

  it("replaces a plain property the new text sets again", () => {
    const merged = mergeStyles(existing, "#g-a { color: blue }");
    expect(merged).toContain("color: blue");
    expect(merged).not.toContain("color: red");
  });

  it("separates a new rule from the last one, and what it adds to a rule is on its own line", async () => {
    const merged = mergeStyles(
      ".g-b { margin: 0 }",
      "#g-new { opacity: .5 }\n.g-b { padding: 0 }",
    );
    expect(merged).toMatch(/\}\n\n#g-new \{/);
    expect(merged).toMatch(/\.g-b \{ margin: 0;\n\s+padding: 0\n\}/);
    // the export formats styles with prettier's CSS parser, which choked on "}#g-new"
    const { parseCSS } = await import("../../js/main/utils/cssUtils");
    await expect(parseCSS(merged)).resolves.toBeDefined();
    await expect(
      parseCSS(mergeStyles("", "#g-a { color: red }\n#g-b { color: blue }")),
    ).resolves.toBeDefined();
  });

  it("works on empty styles and is idempotent", () => {
    const add = "#g-x { @include shadow-brie(#abc); }";
    const once = mergeStyles("", add);
    expect(once).toContain("shadow-brie(#abc)");
    expect(mergeStyles(once, add)).toBe(once);
  });
});

describe("unmatchedSelectors", () => {
  const svelte = `<div id="g-box" class="g-artboard g-headline"><p id="g-title">x</p></div>
    <style>#g-ghost { color: red } .g-nowhere {}</style>`;

  it("flags ids and classes absent from the markup, and ignores the style block itself", () => {
    expect(
      unmatchedSelectors(
        `#g-title { a: b } .g-headline { a: b } #g-ghost { a: b } .g-nowhere { a: b }`,
        [svelte],
      ),
    ).toEqual(["#g-ghost", ".g-nowhere"]);
  });

  it("doesn't judge nested, attribute, pseudo or keyframe selectors", () => {
    expect(
      unmatchedSelectors(
        `p[class^="g-pstyle"] { a: b }
         #g-title:hover { a: b }
         #g-title::after { a: b }
         #g-title { &.is-open { a: b } .x & { a: b } }
         @keyframes k { from { a: b } to { a: c } }
         [data-x="a.b"] { a: b }`,
        [svelte],
      ),
    ).toEqual([]);
  });

  it("checks every selector in a list and every component", () => {
    expect(
      unmatchedSelectors("#g-title, #g-other { a: b }", [
        svelte,
        '<i id="g-other"/>',
      ]),
    ).toEqual([]);
    expect(unmatchedSelectors("#g-title, #g-zzz { a: b }", [svelte])).toEqual([
      "#g-zzz",
    ]);
  });
});

describe("tools against a fake Illustrator", () => {
  const fake = (
    doc: Record<string, unknown>,
    onEngine = (arg: unknown) => arg,
  ) => {
    const calls: string[] = [];
    const run: Run = async (body) => {
      calls.push(body);
      if (body.includes("A.runAi2Svelte(")) {
        return onEngine(
          JSON.parse(
            body.slice(
              body.indexOf("A.runAi2Svelte(") + "A.runAi2Svelte(".length,
              body.indexOf(', "id-1"'),
            ),
          ),
        );
      }
      if (body.includes("A.setSettingsTransaction(")) {
        return { state: "committed" };
      }
      if (body.includes("A.fetchSelectedItems")) return doc.selection;
      const { styleText, ...rest } = doc;
      return {
        name: "chart.ai",
        saved: true,
        identity: "id-1",
        sessionIdentity: "session-1",
        revision: "[null,null,null,null]",
        path: "/x/chart.ai",
        translations: {},
        aiSettings: {},
        css: styleText === undefined ? {} : { styleText },
        manifest: {},
        ...rest,
      };
    };
    return { run, calls };
  };

  it("get_styles returns the document's styles with the presets", async () => {
    const result = await getStyles(
      fake({ styleText: "#a { color: red }" }).run,
    );
    expect(result.styleText).toBe("#a { color: red }");
    expect(result.shadows).toHaveLength(29);
    expect(result.animations.map((a) => a.name)).toContain("heartBeat");
  });

  it("get_selector explains an empty selection, an unselectable one, and several", async () => {
    const sel = (selector: string, n: number) =>
      fake({
        selection: {
          selector,
          selected: Array.from({ length: n }, () => ({
            name: "x",
            type: "TextFrame",
            layer: "L",
          })),
        },
      }).run;
    expect((await getSelector(sel("", 0))).note).toMatch(/Nothing is selected/);
    expect((await getSelector(sel("", 1))).note).toMatch(/No selector/);
    expect((await getSelector(sel("#g-a", 2))).note).toMatch(
      /one object at a time/,
    );
    expect(await getSelector(sel("#g-a", 1))).toEqual({
      selector: "#g-a",
      selected: [{ name: "x", type: "TextFrame", layer: "L" }],
    });
  });

  it("export with addStyles merges into the saved styles, saves them, and returns them", async () => {
    let engineCss = "";
    const { run, calls } = fake(
      { styleText: "#g-a { color: red; }" },
      (arg) => {
        engineCss = (arg as { code: { css: string } }).code.css;
        return { outputFiles: [], errors: [], warnings: [], rasterJobs: [] };
      },
    );
    const result = await exportDocument(run, {
      addStyles: "#g-a { @include shadow-gouda(#111111); }",
    });
    expect(engineCss).toContain("@mixin shadow-gouda($clr)");
    expect(engineCss).toMatch(
      /#g-a \{\s*color: red;\s*@include shadow-gouda\(#111111\)/,
    );
    expect(result.styleText).toMatch(
      /color: red[\s\S]*shadow-gouda\(#111111\)/,
    );
    expect(calls.at(-1)).toContain("A.setSettingsTransaction(");
    expect(calls.at(-1)).toContain("shadow-gouda(#111111)");
  });

  it("rejects bad styles before anything is exported or saved", async () => {
    const { run, calls } = fake({});
    await expect(
      exportDocument(run, { addStyles: "#a { @include shadow-gouda(red); }" }),
    ).rejects.toThrow(/nothing was exported[\s\S]*hex colour/);
    expect(calls.some((c) => c.includes("runAi2Svelte"))).toBe(false);
    expect(calls.some((c) => c.includes("setSettingsTransaction"))).toBe(false);
  });

  it("refuses addStyles together with styleText", async () => {
    await expect(
      exportDocument(fake({}).run, { addStyles: "a{}", styleText: "b{}" }),
    ).rejects.toThrow(/either addStyles .* or styleText/);
  });

  it("warns about a selector that matches nothing in the exported component", async () => {
    const path = await import("node:path");
    const dir = fs.mkdtempSync(path.join(process.cwd(), ".styles-test-"));
    tempDirs.push(dir);
    const svelte = path.join(dir, "c.svelte");
    fs.writeFileSync(svelte, '<p id="g-real">x</p>');
    const { run } = fake({}, () => ({
      outputFiles: [svelte],
      errors: [],
      warnings: [],
      rasterJobs: [],
    }));
    const result = await exportDocument(run, {
      addStyles: "#g-real { color: red } #g-guess { color: blue }",
      persist: false,
    });
    expect(result.warnings.join("\n")).toMatch(
      /match nothing in the exported component: #g-guess\./,
    );
    expect(result.warnings.join("\n")).not.toMatch(/g-real/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
