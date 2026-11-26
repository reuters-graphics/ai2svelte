<script lang="ts">
  // SVELTE IMPORTS
  import { cubicOut } from "svelte/easing";

  // BITS-UI
  import { Tabs } from "bits-ui";

  // OTHER IMPORTS
  import ColorPicker from "svelte-awesome-color-picker";
  import { tooltip } from "svooltip";
  import { userData, userPreferences } from "../state.svelte";
  import { tooltipSettings, writeFile } from "../utils/utils";
  import { accentFillVars } from "../utils/accentContrast";
  import { forcePreview } from "../stores";
  import { fetchSettings } from "../utils/utils";

  // COMPONENTS
  import ThemeSwitcher from "./ThemeSwitcher.svelte";
  import Button from "./Button.svelte";
  import RunButton from "../Tabs/Home/RunButton.svelte";

  interface Props {
    activeLabel: string;
    onChange?: (value: string) => void;
  }

  let {
    activeLabel = $bindable(),
    onChange = (value: string) => {
      activeLabel = value;
    },
  }: Props = $props();

  let accentColor: string = $derived(userData.accentColor || "#dc4300");
  let theme = $derived(userData.theme || "dark");

  const allTabs = ["Home", "Settings", "Styles", "Text", "Changes"];
  const activeTitle = $derived(
    allTabs.find((t) => t.toUpperCase() === activeLabel) ?? "",
  );

  // Overflow handling: measure tab widths, hide what doesn't fit behind a chevron.
  let wrapEl = $state<HTMLDivElement>();
  let itemsEl = $state<HTMLDivElement>();
  let chevronEl = $state<HTMLButtonElement>();
  let visibleCount = $state(99);
  let menuOpen = $state(false);
  // While the right-hand groups slide, the bar clips them like a mask.
  let sliding = $state(false);
  const SLIDE_DISTANCE = 32;
  const MAX_BLUR = 5;
  let blurEl = $state<SVGFEGaussianBlurElement>();

  // Fake motion blur: vertical-only blur (SVG filter, since CSS blur() has no
  // direction) plus a slight stretch, both fading out as the slide settles.
  const slide = (dir: 1 | -1) => (_node: Element) => ({
    duration: 300,
    easing: cubicOut,
    css: (t: number, u: number) =>
      `transform: translateY(${dir * SLIDE_DISTANCE * u}px) scaleY(${1 + 0.15 * u}); opacity: ${t}; filter: url(#bar-v-blur)`,
    tick: (_t: number, u: number) =>
      blurEl?.setAttribute("stdDeviation", `0 ${MAX_BLUR * u}`),
  });
  const slideIn = slide(1);
  const slideOut = slide(-1);
  const overflowTabs = $derived(allTabs.slice(visibleCount));
  const widths: Record<string, number> = {};
  const CHEVRON_WIDTH = 32;

  function measure() {
    if (!wrapEl || !itemsEl) return;
    const avail = wrapEl.clientWidth;
    if (!avail) return;
    itemsEl
      .querySelectorAll<HTMLButtonElement>("button.tab:not(.chevron)")
      .forEach((el) => {
        if (el.offsetWidth) widths[el.id] = el.offsetWidth;
      });
    const sizes = allTabs.map((t) => widths["label-" + t] ?? 0);
    const total = sizes.reduce((a, b) => a + b, 0);
    if (total <= avail) {
      visibleCount = allTabs.length;
      return;
    }
    let used = CHEVRON_WIDTH;
    let n = 0;
    for (const w of sizes) {
      if (used + w > avail) break;
      used += w;
      n++;
    }
    visibleCount = Math.max(1, n);
  }

  $effect(() => {
    void allTabs;
    if (!wrapEl) return;
    // Show everything first so new tabs can be measured, then re-fit.
    visibleCount = allTabs.length;
    const frame = requestAnimationFrame(measure);
    const ro = new ResizeObserver(() => measure());
    ro.observe(wrapEl);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  });

  $effect(() => {
    if (!menuOpen) return;
    const close = (e: Event) => {
      const t = e.target as Node;
      if (
        wrapEl?.querySelector(".overflow-menu")?.contains(t) ||
        chevronEl?.contains(t)
      )
        return;
      menuOpen = false;
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (menuOpen = false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  });

  // Sync accent color CSS variable and persist it whenever accentColor changes
  $effect(() => {
    if (accentColor) {
      document.documentElement.style.setProperty(
        "--color-accent-primary",
        accentColor,
      );
      for (const [k, v] of Object.entries(accentFillVars(accentColor))) {
        document.documentElement.style.setProperty(k, v);
      }
      userData.accentColor = accentColor;
      if (window.cep && userPreferences.loaded) {
        writeFile("user-settings.json", userData);
      }
    }
  });

  // Persist theme preference whenever it changes
  $effect(() => {
    userData.theme = theme;
    if (window.cep && userPreferences.loaded) {
      writeFile("user-settings.json", userData);
    }
  });
</script>

<!--
  Wrapping div holds all the original layout and scoped CSS.

  Tabs.Root manages:
  - Active tab state via bind:value (synced bidirectionally to activeLabel in main.svelte)
  - Keyboard navigation: Left/Right arrows move between triggers
  - ARIA: role="tablist" on Tabs.List, role="tab" + aria-selected on each Tabs.Trigger

  Each Tabs.Trigger uses the child snippet so we can apply use:tooltip directly
  on the native button element (Svelte actions only work on HTML elements).
-->
<svg width="0" height="0" style="position: absolute" aria-hidden="true">
  <filter id="bar-v-blur" x="-10%" y="-100%" width="120%" height="300%">
    <feGaussianBlur bind:this={blurEl} stdDeviation="0 0" />
  </filter>
</svg>

<div class="tabs">
  <Tabs.Root
    bind:value={() => activeLabel, onChange}
    activationMode="automatic"
  >
    <div class="container" class:sliding>
      <div class="tab-wrap" bind:this={wrapEl}>
        <Tabs.List>
          {#snippet child({ props })}
            <div {...props} class="tab-items" bind:this={itemsEl}>
              {#each allTabs as label, i (label)}
                <Tabs.Trigger value={label.toUpperCase()}>
                  {#snippet child({ props: triggerProps })}
                    <button
                      {...triggerProps}
                      id={"label-" + label}
                      class="tab"
                      class:overflowed={i >= visibleCount}
                      use:tooltip={{ ...tooltipSettings, content: label }}
                    >
                      {label}
                    </button>
                  {/snippet}
                </Tabs.Trigger>
              {/each}
              {#if overflowTabs.length}
                <button
                  type="button"
                  class="tab chevron"
                  class:has-active={overflowTabs.includes(activeTitle)}
                  aria-label="More tabs"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  bind:this={chevronEl}
                  onclick={() => (menuOpen = !menuOpen)}
                >
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 10 10"
                    aria-hidden="true"
                  >
                    <path
                      d="M2 3.5 5 6.5 8 3.5"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.5"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </button>
              {/if}
            </div>
          {/snippet}
        </Tabs.List>
        {#if menuOpen && overflowTabs.length}
          <div class="overflow-menu" role="menu">
            {#each overflowTabs as label (label)}
              <button
                type="button"
                role="menuitem"
                class="menu-item"
                class:active={label === activeTitle}
                onclick={() => {
                  menuOpen = false;
                  onChange(label.toUpperCase());
                }}
              >
                {label}
              </button>
            {/each}
          </div>
        {/if}
      </div>

      <div class="extra-configs">
        {#if activeLabel === "HOME"}
          <div
            class="theme-configs"
            in:slideIn
            out:slideOut
            onintrostart={() => (sliding = true)}
            onoutrostart={() => (sliding = true)}
            onoutroend={() => (sliding = false)}
          >
            <ThemeSwitcher bind:theme />
            <div
              id="picker-accent"
              style="--picker-color: {accentColor};"
              use:tooltip={{
                ...tooltipSettings,
                content: "Change accent color",
              }}
            >
              <ColorPicker
                position="responsive"
                label=""
                isAlpha={false}
                bind:hex={accentColor}
                sliderDirection="horizontal"
                --picker-width="160px"
                --picker-height="120px"
                --slider-width="20px"
                --picker-indicator-size="40px"
                --picker-z-index="10"
                --input-size="16px"
                --cp-border-color="var(--color-border)"
                --cp-bg-color="var(--color-primary)"
                --cp-text-color="var(--color-text)"
                --cp-input-color="var(--color-secondary)"
              />
            </div>
          </div>
        {:else}
          <div
            class="button-container"
            in:slideIn
            out:slideOut
            onintrostart={() => (sliding = true)}
            onoutrostart={() => (sliding = true)}
            onoutroend={() => (sliding = false)}
          >
            <RunButton minimal refreshSettings={fetchSettings} />
            {#if activeLabel == "PREVIEW"}
              <Button
                minimal
                text="Refresh Preview"
                onClick={() => {
                  $forcePreview = true;
                }}
              />
            {/if}
          </div>
        {/if}
      </div>
    </div>
  </Tabs.Root>
</div>

<style lang="scss">
  @use "../styles/variables.scss" as *;

  /* Sticky navbar: the padding-top/negative margin pair extends the opaque
     background over the panel's 1rem gutter so content can't peek above it. */
  .tabs {
    position: sticky;
    top: 0;
    z-index: 30;
    margin-top: -1rem;
    padding-top: 1rem;
    padding-bottom: var(--space-l);
    background-color: var(--color-background);
  }

  .tab-wrap {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
  }

  .tab.overflowed {
    display: none;
  }

  .tab.chevron {
    padding: var(--space-xs) var(--space-s);
    display: inline-flex;
    align-items: center;
    justify-content: center;

    &.has-active {
      background-color: var(--color-secondary);
      color: var(--color-text);
    }
  }

  .tabs {
    --tabbar-border: var(--color-border);
  }

  :global([data-theme="light"]) .tabs {
    --tabbar-border: #d6d6d6;
  }

  .overflow-menu {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 20;
    min-width: 120px;
    display: flex;
    flex-direction: column;
    background-color: var(--color-elevated);
    border: 1px solid var(--tabbar-border);
    border-radius: var(--radius-lg);
    box-shadow: 0 4px 16px #0000001f;
    overflow: hidden;
  }

  .menu-item {
    background: transparent;
    border: none;
    color: var(--color-text-secondary);
    cursor: pointer;
    text-align: left;
    text-transform: uppercase;
    font-weight: 700;
    font-size: var(--font-size-base);
    padding: var(--space-xs) var(--space-m);

    &:hover,
    &.active {
      color: var(--color-text);
      background-color: var(--color-elevated-hover);
    }
  }

  .tab-items {
    width: fit-content;
    max-width: 100%;
    display: flex;
    z-index: 2;
    position: relative;
    border: 1px solid var(--tabbar-border);
    /* concentric with the navbar: outer radius minus its 4px padding */
    border-radius: calc(var(--radius-lg) - 4px);
    overflow: hidden;
  }

  /* Tab trigger button */
  .tab {
    background-color: transparent;
    color: var(--color-text-muted);
    border: none;
    @include animation-default;
    user-select: none;
    cursor: pointer;
    font-weight: 700;
    font-size: var(--font-size-base);
    text-transform: uppercase;
    padding: var(--space-xs) var(--space-m);
    border-radius: 0;
    margin: 0;

    &:not(:first-child) {
      border-left: 1px solid var(--tabbar-border);
    }

    &:hover {
      color: var(--color-text);
    }

    /* Active tab: bits-ui sets data-state="active" on the trigger element */
    &[data-state="active"] {
      position: relative;
      background-color: var(--color-accent-fill, var(--color-accent-primary));
      color: var(--color-on-accent, var(--color-white));
    }
  }

  .container {
    /* Home shows 24px theme/accent controls, other tabs a shorter run button;
       reserve the taller height so the bar doesn't jump between tabs. */
    min-height: 24px;
    padding: 4px;
    background-color: var(--color-primary);
    border-radius: var(--radius-lg);
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-s);
  }

  .button-container {
    display: flex;
    flex-direction: row;
    flex-wrap: nowrap;
    gap: var(--space-xs);
  }

  .container.sliding {
    clip-path: inset(0 round var(--radius-lg));
  }

  /* Both groups share one cell so the outgoing and incoming ones overlap. */
  .extra-configs {
    flex-shrink: 0;
    display: grid;
    align-items: center;
    justify-items: end;
    gap: var(--space-xs);

    > * {
      grid-area: 1 / 1;
    }
  }

  #picker-accent {
    display: flex;
    align-items: center;
    justify-content: center;

    :global(.color-picker),
    :global(.color-picker .container) {
      width: 16px !important;
      height: 16px !important;
    }

    :global(.color-picker .color) {
      outline: 2px solid var(--color-elevated-hover);
    }
  }

  .theme-configs {
    padding-right: var(--space-xs);
    display: flex;
    flex-direction: row;
    gap: var(--space-xs);
    align-items: center;
  }
</style>
