<script lang="ts">
  import {
    savedSettings,
    settingsObject,
    savedStyles,
    styles,
    updateInProgress,
    settingsDocumentIdentity,
    documentSettingsRevision,
  } from "../stores";

  // COMPONENT
  import { mount } from "svelte";
  import SectionTitle from "../Components/SectionTitle.svelte";
  import Toast from "../Components/Toast.svelte";

  // BOLT IMPORTS
  import { version } from "../../../shared/shared";
  import { evalTS } from "../../lib/utils/bolt";

  // LIB IMPORTS
  import { diffLines } from "diff";
  let {
    refreshSettings = () => Promise.resolve(),
  }: {
    refreshSettings?: (restoreCache?: boolean) => void | Promise<void>;
  } = $props();

  type ComparisonRow = {
    value: string;
    status: "added" | "removed" | "modified" | "";
    count: number;
  };

  // holds styles object as string
  let currentCssString: string = $derived.by(() => {
    if ($styles?.root && !$updateInProgress) {
      let string = $styles?.root?.toString() || "";
      return string;
    } else {
      return "";
    }
  });

  let savedCssString: string = $derived.by(() => {
    if ($savedStyles?.root && !$updateInProgress) {
      let string = $savedStyles?.root?.toString() || "";
      return string;
    } else {
      return "";
    }
  });

  let activeTab = $state("Settings");

  let resetBusy = $state(false);

  async function resetFileData() {
    if ($updateInProgress || resetBusy || !$settingsDocumentIdentity) return;
    const identity = $settingsDocumentIdentity;
    const revision = $documentSettingsRevision;
    const activeIdentity = (await evalTS("getSettingsDocumentIdentity")) as
      string | undefined;
    if (
      $updateInProgress ||
      identity !== $settingsDocumentIdentity ||
      activeIdentity !== identity
    )
      return;
    if (
      !window.confirm(
        `Reset ai2svelte settings metadata for “${identity}”? Saved CSS styles will be kept. This cannot be undone.`,
      )
    )
      return;
    if ($updateInProgress || identity !== $settingsDocumentIdentity) return;

    resetBusy = true;
    try {
      const currentIdentity = (await evalTS("getSettingsDocumentIdentity")) as
        string | undefined;
      if (
        identity !== $settingsDocumentIdentity ||
        currentIdentity !== identity
      )
        return;
      const result = await evalTS(
        "setSettingsTransaction",
        { "ai-settings": {}, version: { version } },
        identity,
        revision,
      );
      if (!result || typeof result !== "object" || !("state" in result)) {
        throw new Error("Reset metadata could not be verified.");
      }
      if (result.state !== "committed") {
        if (result.state === "unchanged") await refreshSettings(true);
        throw new Error(
          "reason" in result
            ? String(result.reason)
            : "Metadata state is unknown.",
        );
      }
      mount(Toast, {
        target: document.body,
        props: {
          message: "Settings metadata reset. Saved CSS styles were kept.",
          duration: 4000,
        },
      });
      await refreshSettings(false);
    } catch (error) {
      console.error("[ai2svelte] Reset metadata failed:", error);
      mount(Toast, {
        target: document.body,
        props: {
          message: `Error resetting file data: ${error instanceof Error ? error.message : String(error)}`,
          duration: 4000,
        },
      });
    } finally {
      resetBusy = false;
    }
  }

  let settingsDiff = $derived.by((): ComparisonRow[] => {
    if ($updateInProgress) return [];
    const saved = new Map(
      Object.entries($savedSettings ?? {})
        .filter(([, value]) => value !== null)
        .map(([key, value]) => [key, String(value)]),
    );
    const current = new Map(
      Object.entries($settingsObject ?? {})
        .filter(([, value]) => value !== null)
        .map(([key, value]) => [key, String(value)]),
    );
    return [...new Set([...saved.keys(), ...current.keys()])].map((key) => {
      if (!saved.has(key)) {
        return {
          value: `${key}: ${current.get(key)}`,
          status: "added",
          count: 1,
        };
      }
      if (!current.has(key)) {
        return {
          value: `${key}: ${saved.get(key)}`,
          status: "removed",
          count: 1,
        };
      }
      if (saved.get(key) !== current.get(key)) {
        return {
          value: `${key}: ${saved.get(key)} → ${current.get(key)}`,
          status: "modified",
          count: 1,
        };
      }
      return { value: `${key}: ${current.get(key)}`, status: "", count: 1 };
    });
  });
  let stylesDiff = $derived(diffLines(savedCssString, currentCssString));
  let activeDiff = $derived(
    activeTab === "Settings"
      ? settingsDiff
      : stylesDiff.map((row): ComparisonRow => ({
          value: row.value,
          status: row.added ? "added" : row.removed ? "removed" : "",
          count: row.count,
        })),
  );
  let hasDiffContent = $derived(
    activeDiff.some((row) => row.value.trim().length > 0),
  );
  let changeSummary = $derived.by(() => {
    const summary = { additions: 0, modifications: 0, deletions: 0 };
    for (const row of activeDiff) {
      if (row.status === "added") summary.additions += row.count;
      if (row.status === "modified") summary.modifications += row.count;
      if (row.status === "removed") summary.deletions += row.count;
    }
    return summary;
  });
</script>

<div class="tab-content">
  <div class="changes-tools">
    <SectionTitle
      title="Changes"
      labels={["Settings", "Styles"]}
      bind:activeValue={activeTab}
      tooltipDescription={["Show settings", "Show styles"]}
      toggleOnTap
    />
    {#if hasDiffContent}
      <div class="diff-checker">
        {#each activeDiff as row, i (i)}
          <p class="status-{row.status}">
            {row.value}
          </p>
        {/each}
      </div>
    {/if}
    <p class="changes-summary" role="status">
      {#if $updateInProgress}
        Loading changes...
      {:else if !changeSummary.additions && !changeSummary.modifications && !changeSummary.deletions}
        No unsaved changes.
      {:else}
        <span class="status-added">
          {changeSummary.additions}
          {changeSummary.additions === 1 ? "addition" : "additions"}</span
        >,
        {#if activeTab === "Settings"}
          <span class="status-modified">
            {changeSummary.modifications}
            {changeSummary.modifications === 1
              ? "modification"
              : "modifications"}</span
          >,
        {/if}
        <span class="status-removed">
          {changeSummary.deletions}
          {changeSummary.deletions === 1 ? "deletion" : "deletions"}
        </span>
      {/if}
    </p>
  </div>
  <div id="reset-metadata">
    <button
      disabled={$updateInProgress || resetBusy || !$settingsDocumentIdentity}
      onclick={resetFileData}>Reset file metadata</button
    >
  </div>
</div>

<style lang="scss">
  @use "../styles/variables.scss" as *;

  .tab-content {
    display: flex;
    flex-direction: column;
    flex-grow: 1;
    justify-content: space-between;
    gap: 4rem;
    height: 100%;
  }

  #reset-metadata button {
    all: unset;
    box-sizing: border-box;
    cursor: pointer;
    width: 100%;
    padding: 1rem;
    background-color: var(--color-primary);
    border-radius: var(--radius-sm);
    box-shadow: var(--shadow-surface);
    text-align: center;
    text-transform: uppercase;
    letter-spacing: 0.1rem;
    font-size: var(--font-size-sm);
    @include animation-default;

    &:hover {
      background-color: var(--color-surface-hover);
      box-shadow: var(--shadow-surface-hover);
    }
  }

  .changes-tools {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: var(--space-s);
    background-color: var(--color-secondary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);

    :global([data-theme="light"]) & {
      border-color: transparent;
      box-shadow: var(--shadow-surface);
    }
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
      white-space: pre-line; // keeps the diff's line breaks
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
