<script lang="ts">
  import Dropdown from "./Dropdown.svelte";
  import InputText from "./InputText.svelte";
  import InputRange from "./InputRange.svelte";
  import { fly } from "svelte/transition";
  import { onMount } from "svelte";
  import { updateInProgress, settingsConflictBlocked } from "../stores";

  interface Props {
    label: string;
    options?: string[];
    value: string | number | undefined | null;
    type?: "select" | "text" | "range";
    start?: number;
    end?: number;
    stepper?: number;
    delay?: number;
    portalTarget?: HTMLElement;
    disabled?: boolean;
  }

  let {
    label,
    options = [],
    value = $bindable(undefined),
    type = "select",
    start = 0,
    end = 100,
    stepper = 1,
    delay = 100,
    portalTarget,
    disabled = false,
  }: Props = $props();

  let mounted = $state(false);
  let fieldElement = $state<HTMLDivElement>();

  let dragging = $state(false);
  const blocked = $derived(
    disabled || $updateInProgress || $settingsConflictBlocked,
  );

  onMount(() => {
    mounted = true;
  });
</script>

{#if mounted}
  <div
    class="option-container"
    bind:this={fieldElement}
    in:fly={{ y: 20, duration: 150, delay: delay }}
  >
    <div class="label-container">
      {#if type == "range"}
        <label
          for={`select-${label}`}
          class="option-title hidden"
          data-dragging={dragging}>{label}</label
        >
      {:else}
        <label for={`select-${label}`} class="option-title visible"
          >{label}</label
        >
      {/if}
      {#if dragging}
        <label
          for=""
          class="option-title"
          style="opacity: 1;"
          transition:fly={{ duration: 400, y: 20 }}>{value as string}</label
        >
      {/if}
    </div>
    {#if type == "select"}
      <Dropdown
        id={`select-${label}`}
        options={options || []}
        bind:value={
          () => value as string,
          (next) => {
            if (!blocked) value = next;
          }
        }
        disabled={blocked}
        {portalTarget}
        menuAnchor={fieldElement}
      />
    {:else if type == "text"}
      <InputText
        {label}
        disabled={blocked}
        bind:value={
          () => value as string,
          (next) => {
            if (!blocked) value = next;
          }
        }
      />
    {:else if type == "range"}
      <InputRange
        bind:value={
          () => value as number,
          (next) => {
            if (!blocked) value = next;
          }
        }
        disabled={blocked}
        {start}
        {end}
        {stepper}
        bind:dragging
      />
    {/if}
  </div>
{/if}

<style lang="scss">
  @use "../styles/variables.scss" as *;

  .option-container {
    display: flex;
    flex-direction: column;
    padding: var(--space-s);
    gap: var(--space-2xs);
    border-radius: var(--radius-md);
    flex-grow: 1;
    transition: 0.2s ease;
    background-color: var(--color-control);
    border: unset;
    box-shadow: inset 0 0 0 1px var(--color-control-border);
    width: 100%;
  }

  .option-container:hover {
    .option-title {
      color: var(--color-text-secondary);
    }

    :global(.option-text) {
      color: var(--color-text);
    }
  }

  .hidden[data-dragging="true"] {
    opacity: 0 !important;
  }

  .option-container:focus-within {
    box-shadow: inset 0 0 0 2px var(--color-accent-primary);
  }

  .option-container :global([role="combobox"]:focus-visible) {
    outline: none;
  }

  .label-container {
    position: relative;
  }

  .option-title {
    position: absolute;
    top: 0;
    left: 0;
    text-transform: uppercase;
    font-size: var(--font-size-sm);
    font-weight: 400;
    color: var(--color-text-muted);
    user-select: none;
    cursor: default;
    @include animation-default;
  }

  .hidden {
    @include animation-default;
    position: relative;
  }

  .visible {
    position: relative;
  }
</style>
