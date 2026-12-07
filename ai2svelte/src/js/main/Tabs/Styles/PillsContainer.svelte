<script lang="ts">
  import { slide } from "svelte/transition";
  import Pill from "../../Components/Pill.svelte";

  import { stylesState } from "./stylesState.svelte";
  import { stringToStyles } from "./utils";
  import {
    commitStyles,
    recordStyleDraft,
    latestStyleRoot,
    settingsDocumentIdentity,
    updateInProgress,
    settingsConflictBlocked,
    documentLoadEpoch,
    isLatestStyleRevision,
  } from "../../stores";

  let { styles = $bindable() } = $props();

  async function removeSelector(selector: string) {
    if ($updateInProgress || $settingsConflictBlocked || !styles?.root) return;
    const identity = $settingsDocumentIdentity;
    const epoch = $documentLoadEpoch;
    const root = latestStyleRoot(identity);
    if (!root) return;
    root.walkRules((rule) => {
      if (rule.selector === selector) rule.remove();
    });
    const source = root.toString();
    const revision = recordStyleDraft(identity, source);
    if (!(await commitStyles(stringToStyles(source), identity, revision)))
      return;
    if (
      identity !== $settingsDocumentIdentity ||
      epoch !== $documentLoadEpoch ||
      $updateInProgress ||
      $settingsConflictBlocked ||
      !isLatestStyleRevision(identity, revision)
    )
      return;
    const nextSelector = root.nodes.find((node) => node.type === "rule");
    stylesState.cssSelector =
      nextSelector && nextSelector.type === "rule"
        ? nextSelector.selector || 'p[class^="g-pstyle"]'
        : 'p[class^="g-pstyle"]';
  }
</script>

{#if styles && styles.root?.nodes.length}
  <div class="pills-container" transition:slide={{ duration: 200 }}>
    {#each stylesState.selectors as selector, i (i)}
      <Pill
        name={selector}
        disabled={$updateInProgress || $settingsConflictBlocked}
        active={selector == stylesState.cssSelector}
        onClick={() => {
          stylesState.cssSelector = selector;
        }}
        onRemove={() => removeSelector(selector)}
      />
    {/each}
  </div>
{/if}

<style lang="scss">
  .pills-container {
    width: 100%;
    display: flex;
    flex-direction: row;
    flex-wrap: wrap;
    gap: var(--space-xs);
  }
</style>
