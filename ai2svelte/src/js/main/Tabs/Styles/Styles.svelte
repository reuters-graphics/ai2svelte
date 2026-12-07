<script module lang="ts">
  import { get } from "svelte/store";
  import {
    AIEvent,
    AIEventAdapter,
    // @ts-expect-error: BoltHostAdapter.js is a plain JS Adobe SDK file with no TypeScript declarations
  } from "../../../../public/BoltHostAdapter.js";
  import { ai2svelteInProgress } from "../../stores";

  // The AIEventAdapter is a singleton and the panel is never truly unloaded,
  // but this tab remounts on every visit. Register one listener for the
  // panel's lifetime and route it to whichever instance is mounted.
  let registered = false;
  let activeHandler: (() => Promise<void>) | null = null;

  function ensureSelectionListener(): void {
    if (registered) return;
    registered = true;
    AIEventAdapter.getInstance().addEventListener(
      AIEvent.ART_SELECTION_CHANGED,
      async (_e: Event) => {
        if (get(ai2svelteInProgress)) return;
        await activeHandler?.();
      },
    );
  }
</script>

<script lang="ts">
  // SVELTE IMPORTS
  import { mount, onMount, untrack } from "svelte";
  import { fly } from "svelte/transition";
  // BOLT IMPORTS
  import { evalTS } from "../../../lib/utils/bolt";

  // DATA IMPORTS
  import {
    styles,
    updateInProgress,
    commitStyles,
    settingsDocumentIdentity,
    recordStyleDraft,
    flushStyleDraft,
    styleDrafts,
    styleDraftTick,
    settingsConflictBlocked,
  } from "../../stores";

  // OTHER LIB IMPORTS
  import postcss from "postcss";
  import { type Result, type Root } from "postcss";

  // COMPONENT IMPORTS
  import CmTextArea from "../../Components/CMTextArea.svelte";
  import Toast from "../../Components/Toast.svelte";
  import Input from "../../Components/Input.svelte";
  import SectionTabBar from "../../Components/SectionTabBar.svelte";
  import SectionTitle from "../../Components/SectionTitle.svelte";
  import PillsContainer from "./PillsContainer.svelte";
  import ExtraConfigs from "./ExtraConfigs.svelte";
  import safeParser from "postcss-safe-parser";

  // MISC
  import { syntaxTree } from "@codemirror/language";
  import type { EditorView } from "codemirror";
  import { stylesState } from "./stylesState.svelte";
  import Shadows from "./Shadows.svelte";
  import Animations from "./Animations.svelte";
  import { stringToStyles } from "./utils";

  let activeTab: string = $state("shadows");
  let activeFormat: string = $state("UI");

  let initialLoad: boolean = $state(false);

  let codeEditor: EditorView | undefined = $state();

  //   let editableCssString: string = $state("");

  // holds styles object as string
  let cssString: string = $derived.by(() => {
    // don't update while its fetching settings from AI
    if (!$updateInProgress) {
      // an edit still waiting to parse is what the editor must keep showing
      void $styleDraftTick;
      const pending = styleDrafts[$settingsDocumentIdentity];
      return pending?.text ?? ($styles?.root?.toString() || "");
    }
    return "";
  });

  // Sync the derived cssString to the editable version when styles change
  let editableCssString: string = $derived(cssString);

  // disable initial load once
  // the document data is received
  $effect(() => {
    if (initialLoad && editableCssString) {
      initialLoad = false;
    }
  });

  function getStyleIdentifier(): void {
    stylesState.cssSelector =
      stylesState.selectors.at(-1) || 'p[class^="g-pstyle"]';
  }

  // updates cssSelector based on the selected item in AI document
  async function detectIdentifier(): Promise<void> {
    try {
      const identifier = await evalTS("fetchSelectedItems");

      if (identifier) {
        stylesState.cssSelector = identifier;
      } else {
        stylesState.cssSelector = 'p[class^="g-pstyle"]';
      }
    } catch (error) {
      console.error("[ai2svelte] fetchSelectedItems failed:", error);
      mount(Toast, {
        target: document.body,
        props: {
          message: `Error detecting identifier: ${error instanceof Error ? error.message : String(error)}`,
          duration: 4000,
        },
      });
    }
  }

  // init styles to a POSTCSS AST format
  async function initiateStyles(owner: string) {
    if ($styles == undefined || Object.keys($styles).length == 0) {
      const empty = await postcss().process("", { parser: safeParser });
      if (
        owner === $settingsDocumentIdentity &&
        !$updateInProgress &&
        $styles == undefined
      ) {
        $styles = empty;
      }
    }
  }

  onMount(() => {
    const owner = $settingsDocumentIdentity;
    (async () => {
      await initiateStyles(owner);
      if (window.cep) {
        initialLoad = true;
        ensureSelectionListener();
        activeHandler = detectIdentifier;
        detectIdentifier();
      }
    })();
    return () => {
      if (activeHandler === detectIdentifier) activeHandler = null;
      // Leaving the tab must not hide or lose a pending edit: parse and
      // commit it now (it stays owned by its document if that has changed).
      if (styleTimer) {
        clearTimeout(styleTimer);
        styleTimer = undefined;
      }
      const currentOwner = $settingsDocumentIdentity;
      if (styleDrafts[currentOwner]) void flushStyleDraft(currentOwner);
    };
  });

  // switches to UI format
  // when format is set to Code
  // and user switches to Animation
  $effect(() => {
    if (activeTab == "animations") {
      untrack(() => {
        if (activeFormat == "Code") {
          activeFormat = "UI";
        }
      });
    }
  });

  /**
   * Parses a SCSS string and updates the reactive `styles` store with the parsed selectors and their styles.
   *
   * @param {string} string - The SCSS code as a string to be parsed.
   * @returns {void}
   * @remarks
   * Uses PostCSS with a SCSS parser to extract selectors and their style rules.
   * Updates the `$styles` store with the new styles.
   * Ignores errors to allow for incomplete or in-progress user input.
   */
  async function updateStyle(
    string: string,
    identity: string,
    revision: number,
  ): Promise<void> {
    await commitStyles(
      stringToStyles(string) as Promise<Result<Root>>,
      identity,
      revision,
    );
  }

  let styleTimer: ReturnType<typeof setTimeout> | undefined;

  function queueStyleUpdate(string: string): void {
    const identity = $settingsDocumentIdentity;
    if (!identity || $updateInProgress || $settingsConflictBlocked) return;
    const revision = recordStyleDraft(identity, string);
    if (styleTimer) clearTimeout(styleTimer);
    styleTimer = setTimeout(() => {
      styleTimer = undefined;
      void updateStyle(string, identity, revision);
    }, 250);
  }

  function fetchSelectorFromEditor(): void {
    if (!codeEditor) return;

    let head = codeEditor.state.selection.main.head;

    const tree = syntaxTree(codeEditor.state);
    let node = tree.resolve(head, -1);
    while (
      node &&
      node.type.name !== "RuleSet" &&
      node.type.name !== "StyleRule"
    ) {
      if (node && node.parent) {
        node = node.parent;
      } else {
        break;
      }
    }

    const selectorNode = node.firstChild;
    const selector = selectorNode?.type.name.includes("Selector")
      ? codeEditor.state.sliceDoc(selectorNode.from, selectorNode.to)
      : null;
    stylesState.cssSelector = selector || 'p[class^="g-pstyle"]';
  }
</script>

<div class="shadow-content" in:fly={{ y: -50, duration: 300 }}>
  <PillsContainer bind:styles={$styles} />

  <div class="target-card">
    <SectionTitle title="Target" />
    <p class="target-description">
      Shadows and animations apply to elements matching this CSS selector.
      Select an object in Illustrator to fill it in.
    </p>
    <Input label="Selector" type="text" bind:value={stylesState.cssSelector} />
  </div>

  {#if !$updateInProgress && !$settingsConflictBlocked}
    <ExtraConfigs {activeTab} {activeFormat} />
  {/if}

  <div class="styles-card">
    <SectionTabBar
      labels={["shadows", "animations"]}
      tooltipDescription={["Add shadows", "Add animations"]}
      formats={["UI", "Code"]}
      formatTooltipDescription={["Simplified settings", "Advanced settings"]}
      bind:activeFormat
      bind:activeTab
    ></SectionTabBar>

    <div class="content">
      {#if activeFormat == "UI"}
        {#if activeTab == "shadows"}
          <Shadows />
        {:else if activeTab == "animations"}
          <Animations />
        {/if}
      {:else if activeFormat == "Code"}
        <div
          class="code-editor content-item"
          in:fly={{ y: -50, duration: 300 }}
          out:fly={{ y: 50, duration: 300 }}
        >
          <CmTextArea
            bind:editor={codeEditor}
            bind:textValue={editableCssString}
            type="css"
            ownerKey={$settingsDocumentIdentity}
            readonly={$updateInProgress || $settingsConflictBlocked}
            onUpdate={(e: string) => {
              queueStyleUpdate(e);
              getStyleIdentifier();
              fetchSelectorFromEditor();
            }}
          />
        </div>
      {/if}
    </div>
  </div>
</div>

<style lang="scss">
  @use "../../styles/shadows.scss" as *;
  @use "../../styles/variables.scss" as *;

  :global {
    .showConfigs {
      bottom: 0%;
      opacity: 1;
    }

    .hideConfigs {
      bottom: -5%;
      opacity: 0;
    }
  }

  .shadow-content {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-m);
  }

  .target-card {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    width: 100%;
    padding: var(--space-s);
    background-color: var(--color-secondary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);

    :global([data-theme="light"]) & {
      border-color: transparent;
      box-shadow: var(--shadow-surface);
    }

    :global(.section) {
      align-items: center;
      padding-top: var(--space-s);
    }

    :global(hr) {
      display: none;
    }
  }

  .target-description {
    margin: 0;
    padding: 0 0.25rem;
    font-size: var(--font-size-sm);
    line-height: 1.4;
    color: var(--color-text-secondary);
  }

  .styles-card {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    width: 100%;
    padding: var(--space-s);
    background-color: var(--color-secondary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);

    :global([data-theme="light"]) & {
      border-color: transparent;
      box-shadow: var(--shadow-surface);
    }
  }

  .card-container {
    width: 100%;
    display: grid;
    grid-gap: var(--space-s);
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));

    @media screen and (max-width: 559px) {
      grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    }
  }
</style>
