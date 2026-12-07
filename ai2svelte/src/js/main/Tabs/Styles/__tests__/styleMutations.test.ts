import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { get } from "svelte/store";
import postcss from "postcss";
import Shadows from "../Shadows.svelte";
import Animations from "../Animations.svelte";
import PillsContainer from "../PillsContainer.svelte";
import { stylesState } from "../stylesState.svelte";
import {
  cache,
  cacheObj,
  documentSettingsBaseline,
  savedStyles,
  settingsDocumentIdentity,
  styles,
  styleDrafts,
  updateInProgress,
  userShadowsBaked,
  userAnimations,
  settingsConflictBlocked,
  recordStyleDraft,
} from "../../../stores";
import { stringToStyles } from "../utils";

vi.mock("../utils", async (original) => ({
  ...(await original<typeof import("../utils")>()),
  stringToStyles: vi.fn(),
}));

describe("actual shadow, animation and pill mutation ownership", () => {
  let baseline: Awaited<ReturnType<typeof stringToStyles>>;
  let unsubscribe: () => void;
  const pending: Array<{
    text: string;
    resolve: (value: typeof baseline) => void;
  }> = [];

  beforeEach(async () => {
    for (const name of Object.keys(styleDrafts)) delete styleDrafts[name];
    for (const name of Object.keys(cacheObj)) delete cacheObj[name];
    updateInProgress.set(true);
    settingsConflictBlocked.set(false);
    settingsDocumentIdentity.set("a");
    baseline = await postcss().process(
      ".target { color: red; } .other { color: blue; }",
      { from: undefined },
    );
    styles.set(baseline);
    savedStyles.set(baseline);
    documentSettingsBaseline.set({
      settings: {},
      styleText: baseline.root.toString(),
    });
    stylesState.cssSelector = ".target";
    userShadowsBaked.set(
      ["One", "Two"].map((id) => ({ id, shadow: "0 1px 2px #000000" })),
    );
    userAnimations.set(
      ["one", "two"].map((name) => ({
        name,
        usage: `@include animation-${name}()`,
        active: false,
        arguments: "($duration: 1s)",
        animationRule: `${name} 1s`,
        definition: `@keyframes ${name} { to { opacity: 0; } }`,
        candidate: "shape",
      })),
    );
    pending.length = 0;
    vi.mocked(stringToStyles).mockImplementation(
      (text) =>
        new Promise((resolve) => {
          pending.push({ text, resolve });
        }),
    );
    updateInProgress.set(false);
    unsubscribe = cache.subscribe(() => {});
  });
  afterEach(() => unsubscribe());

  async function finish(index: number) {
    const item = pending[index];
    item.resolve(await postcss().process(item.text, { from: undefined }));
  }

  it.each([
    ["shadows", "loading"],
    ["animations", "loading"],
    ["pills", "loading"],
    ["shadows", "conflict"],
    ["animations", "conflict"],
    ["pills", "conflict"],
  ] as const)(
    "%s cannot toggle/remove during %s or mutate baseline/cache references",
    async (kind, reason) => {
      const view =
        kind === "pills"
          ? render(PillsContainer, { styles: baseline })
          : kind === "shadows"
            ? render(Shadows)
            : render(Animations);
      const buttons = await waitFor(() => {
        const buttons = view.container.querySelectorAll("button");
        expect(buttons.length).toBeGreaterThan(0);
        return buttons;
      });
      const before = baseline!.root.toString();
      if (reason === "loading") updateInProgress.set(true);
      else settingsConflictBlocked.set(true);
      await waitFor(() => expect(buttons[0]).toBeDisabled());
      await fireEvent.click(
        kind === "pills" ? buttons[0].querySelector("svg")! : buttons[0],
      );
      expect(pending).toHaveLength(0);
      expect(styleDrafts.a).toBeUndefined();
      expect(get(styles)).toBe(baseline);
      expect(get(savedStyles)).toBe(baseline);
      expect(cacheObj.a.styles).toBe(baseline);
      expect(baseline!.root.toString()).toBe(before);
    },
  );

  it.each(["shadows", "animations"] as const)(
    "overlapping %s toggles build on the owned pending draft, not a shared AST",
    async (kind) => {
      const view = kind === "shadows" ? render(Shadows) : render(Animations);
      const buttons = await waitFor(() => {
        const buttons = view.container.querySelectorAll("button");
        expect(buttons).toHaveLength(2);
        return buttons;
      });
      const before = baseline!.root.toString();
      await fireEvent.click(buttons[0]);
      await fireEvent.click(buttons[1]);
      expect(pending).toHaveLength(2);
      const prefix = kind === "shadows" ? "shadow-" : "animation-";
      expect(pending[1].text).toContain(prefix + "one");
      expect(pending[1].text).toContain(prefix + "two");
      expect(baseline!.root.toString()).toBe(before);
      expect(cacheObj.a.styles).toBe(baseline);
      await finish(1);
      await waitFor(() => expect(styleDrafts.a).toBeUndefined());
      await finish(0);
      expect(get(styles)!.root.toString()).toContain(prefix + "two");
      expect(get(savedStyles)).toBe(baseline);
      expect(baseline!.root.toString()).toBe(before);
    },
  );

  it("overlapping pill removals use the newest owned draft and never mutate the baseline", async () => {
    render(PillsContainer, { styles: baseline });
    const before = baseline!.root.toString();
    await fireEvent.click(screen.getByRole("img", { name: "Remove .target" }));
    await fireEvent.click(screen.getByRole("img", { name: "Remove .other" }));
    expect(pending).toHaveLength(2);
    expect(pending[1].text).not.toMatch(/\\.target|\\.other/);
    expect(baseline!.root.toString()).toBe(before);
    await finish(1);
    await waitFor(() => expect(styleDrafts.a).toBeUndefined());
    await finish(0);
    expect(get(styles)!.root.toString()).not.toMatch(/\\.target|\\.other/);
    expect(get(savedStyles)).toBe(baseline);
  });

  it("a pending pill removal cannot change B's AST or selector after a switch", async () => {
    render(PillsContainer, { styles: baseline });
    await fireEvent.click(screen.getByRole("img", { name: "Remove .target" }));
    settingsDocumentIdentity.set("b");
    const other = await postcss().process(".b { color: green; }", {
      from: undefined,
    });

    styles.set(other);
    stylesState.cssSelector = ".b";
    await finish(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(get(styles)).toBe(other);
    expect(stylesState.cssSelector).toBe(".b");
    expect(styleDrafts.a.text).not.toContain(".target");
  });

  it("a parse finishing during an unresolved conflict keeps the owned draft without changing the displayed baseline", async () => {
    render(PillsContainer, { styles: baseline });
    await fireEvent.click(screen.getByRole("img", { name: "Remove .target" }));
    settingsConflictBlocked.set(true);
    await finish(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(get(styles)).toBe(baseline);
    expect(styleDrafts.a.text).not.toContain(".target");
    expect(stylesState.cssSelector).toBe(".target");
  });

  it("a pill removal that committed just before B loaded cannot change B's target afterwards", async () => {
    render(PillsContainer, { styles: baseline });
    await fireEvent.click(screen.getByRole("img", { name: "Remove .target" }));
    const other = await postcss().process(".b { color: green; }", {
      from: undefined,
    });
    let switched = false;
    const stop = styles.subscribe((result) => {
      if (!switched && result !== baseline) {
        switched = true;
        settingsDocumentIdentity.set("b");
        styles.set(other);
        stylesState.cssSelector = ".b";
      }
    });
    await finish(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop();
    expect(switched).toBe(true);
    expect(get(styles)).toBe(other);
    expect(stylesState.cssSelector).toBe(".b");
  });

  it("a newer A draft wins before the committed removal's post-await target update", async () => {
    render(PillsContainer, { styles: baseline });
    await fireEvent.click(screen.getByRole("img", { name: "Remove .target" }));
    let edited = false;
    const stop = styles.subscribe((result) => {
      if (!edited && result !== baseline) {
        edited = true;
        recordStyleDraft("a", ".new-target { color: green; }");
        stylesState.cssSelector = ".new-target";
      }
    });
    await finish(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop();
    expect(edited).toBe(true);
    expect(stylesState.cssSelector).toBe(".new-target");
    expect(styleDrafts.a.text).toContain(".new-target");
  });
});
