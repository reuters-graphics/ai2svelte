<script lang="ts">
  import { onMount } from "svelte";
  import Dialog from "./Dialog.svelte";
  import SectionTitle from "./SectionTitle.svelte";
  import { compareSettings, compareStyles } from "../utils/settingsDiff";
  import type { SettingsObject } from "../Tabs/types";

  type Choice = "keep" | "saved" | "cancel";
  type Comparison = {
    savedSettings: SettingsObject;
    draftSettings: SettingsObject;
    savedStyles: string;
    draftStyles: string;
  };
  let {
    name,
    comparison,
    onChoice,
  }: {
    name: string;
    comparison: Comparison;
    onChoice: (choice: Choice) => void;
  } = $props();
  let activeTab = $state("Settings");
  let activeDiff = $derived(
    activeTab === "Settings"
      ? compareSettings(comparison.savedSettings, comparison.draftSettings)
      : compareStyles(comparison.savedStyles, comparison.draftStyles),
  );
  let summary = $derived.by(() => {
    const total = { additions: 0, modifications: 0, deletions: 0 };
    for (const row of activeDiff) {
      if (row.status === "added") total.additions += row.count;
      if (row.status === "modified") total.modifications += row.count;
      if (row.status === "removed") total.deletions += row.count;
    }
    return total;
  });
  let element = $state<HTMLDialogElement>();
  let settled = false;

  // Every way out (button, Escape, close, teardown) settles exactly once, so
  // the loader that awaits the choice is never left blocked.
  function settle(choice: Choice) {
    if (settled) return;
    settled = true;
    onChoice(choice);
  }

  onMount(() => {
    if (element?.showModal) element.showModal();
    else element?.setAttribute("open", "");
    return () => settle("cancel");
  });
</script>

<Dialog
  title="Saved settings changed"
  titleId="settings-conflict-title"
  bind:element
  onclose={() => settle("cancel")}
  oncancel={() => settle("cancel")}
>
  <p>
    Another writer changed the saved settings or styles for “{name}” after this
    draft was loaded. Keep both versions until you choose how to continue.
  </p>
  <div class="changes-tools">
    <SectionTitle
      title="Saved vs unsaved"
      labels={["Settings", "Styles"]}
      bind:activeValue={activeTab}
      tooltipDescription={["Show settings", "Show styles"]}
      toggleOnTap
    />
    {#if activeDiff.some((row) => row.value.trim().length > 0)}
      <div class="diff-checker">
        {#each activeDiff as row, i (i)}
          <p class="status-{row.status}">{row.value}</p>
        {/each}
      </div>
    {/if}
    <p class="changes-summary" role="status">
      {#if !summary.additions && !summary.modifications && !summary.deletions}
        No differences.
      {:else}
        <span class="status-added">
          {summary.additions}
          {summary.additions === 1 ? "addition" : "additions"}</span
        >,
        {#if activeTab === "Settings"}
          <span class="status-modified">
            {summary.modifications}
            {summary.modifications === 1
              ? "modification"
              : "modifications"}</span
          >,
        {/if}
        <span class="status-removed">
          {summary.deletions}
          {summary.deletions === 1 ? "deletion" : "deletions"}
        </span>
      {/if}
    </p>
  </div>
  {#snippet actions()}
    <button
      class="dialog-button"
      type="button"
      onclick={() => {
        settle("cancel");
        element?.close();
      }}>Cancel</button
    >
    <button
      class="dialog-button"
      type="button"
      onclick={() => {
        settle("saved");
        element?.close();
      }}>Use saved settings</button
    >
    <button
      class="dialog-button primary"
      type="button"
      onclick={() => {
        settle("keep");
        element?.close();
      }}>Keep draft</button
    >
  {/snippet}
</Dialog>

<style lang="scss">
  .changes-tools {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin-top: 1rem;
  }

  .changes-tools :global(.section) {
    align-items: center;
  }

  .changes-tools :global(hr) {
    display: none;
  }

  .changes-summary {
    margin: 0;
    padding: 2px 4px;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .status-removed {
    color: var(--color-warning);
  }

  .status-added {
    color: #038c33;
  }

  .status-modified {
    color: #e6bd45;

    :global([data-theme="light"]) & {
      color: #8a6500;
    }
  }

  .diff-checker {
    padding: var(--space-s);
    color: var(--color-text);
    background-color: var(--color-control);
    box-shadow: inset 0 0 0 1px var(--color-control-border);
    border-radius: var(--radius-md);

    p {
      padding: 2px 4px;
      margin: 0;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .status-removed {
      background-color: #ca003522;
    }

    .status-added {
      background-color: #038c3322;
    }

    .status-modified {
      background-color: #e6bd4522;
    }
  }
</style>
