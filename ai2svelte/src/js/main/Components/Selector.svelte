<script lang="ts">
  import { RadioGroup } from "bits-ui";
  import { tooltip } from "svooltip";
  import { tooltipSettings } from "../utils/utils";

  interface Props {
    labels: Array<string>;
    value?: string;
    tooltipDescription?: Array<string>;
    toggleOnTap?: boolean;
  }

  let {
    labels = ["text", "text"],
    value = $bindable(),
    tooltipDescription = ["", ""],
    toggleOnTap = false,
    ...rest
  }: Props = $props();

  let valueBeforeTap: string | undefined;
  let tappedSegment: string | undefined;
  let hasPointerTap = false;

  function captureTap(event: PointerEvent): void {
    if (!toggleOnTap) return;

    hasPointerTap = true;
    valueBeforeTap = value;
    const target = event.target;
    tappedSegment =
      target instanceof Element
        ? target.closest<HTMLButtonElement>(".radio-button")?.dataset
            .selectorValue
        : undefined;
  }

  function toggleToNext(currentValue: string | undefined): void {
    if (labels.length < 2) return;

    const currentIndex = labels.indexOf(currentValue ?? "");
    value = labels[(currentIndex + 1) % labels.length];
  }

  function handleTrackClick(): void {
    if (!toggleOnTap || !hasPointerTap) return;

    if (tappedSegment) {
      value =
        tappedSegment === valueBeforeTap
          ? labels[(labels.indexOf(valueBeforeTap) + 1) % labels.length]
          : tappedSegment;
    } else {
      toggleToNext(valueBeforeTap);
    }

    hasPointerTap = false;
    valueBeforeTap = undefined;
    tappedSegment = undefined;
  }

  function handleTrackKeyDown(event: KeyboardEvent): void {
    if (
      event.target === event.currentTarget &&
      (event.key === "Enter" || event.key === " ")
    ) {
      toggleToNext(value);
    }
  }
</script>

<!--
  RadioGroup.Root provides:
  - role="radiogroup" on the container
  - Roving tabindex: arrow keys move focus between items
  - Keyboard selection: Space selects the focused item

  RadioGroup.Item provides role="radio" and aria-checked for each option.
  The child snippet lets us apply the tooltip Svelte action directly on the
  item's button, since Svelte actions cannot be applied to component wrappers.
-->
<div
  class="selector-track"
  class:segmented={toggleOnTap}
  role="presentation"
  onpointerdown={captureTap}
  onclick={handleTrackClick}
  onkeydown={handleTrackKeyDown}
>
  <RadioGroup.Root bind:value>
    {#each labels as label, index (label)}
      <RadioGroup.Item value={label}>
        {#snippet child({ props })}
          <button
            type="button"
            {...props}
            {...rest}
            class="radio-button"
            data-selector-value={label}
            data-checked={value === label}
            use:tooltip={{
              ...tooltipSettings,
              content: tooltipDescription[index] ?? "",
            }}
          >
            {label}
          </button>
        {/snippet}
      </RadioGroup.Item>
    {/each}
  </RadioGroup.Root>
</div>

<style lang="scss">
  @use "../styles/variables.scss" as *;

  .selector-track {
    display: inline-flex;
  }

  .selector-track.segmented {
    padding: 4px;
    background-color: var(--color-control);
    border: 1px solid var(--color-control-border);
    border-radius: var(--radius-lg);
  }

  .selector-track.segmented :global([role="radiogroup"]) {
    display: flex;
    gap: 2px;
  }

  .selector-track.segmented :global(.radio-button) {
    padding: var(--space-2xs) var(--space-s);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
  }

  .selector-track.segmented :global(.radio-button + .radio-button) {
    margin-left: 0;
  }

  .selector-track.segmented :global(.radio-button[data-checked="true"]) {
    background-color: var(--color-accent-primary);
    color: var(--color-on-accent, var(--color-white));
  }

  .radio-button {
    cursor: pointer;
    font-size: var(--font-size-lg);
    font-weight: 600;
    border: unset;
    background-color: unset;
    color: var(--color-text-muted);
    padding: 0;
    margin: 0;
    text-transform: uppercase;
    user-select: none;
    @include animation-default;
  }

  :global(.radio-button + .radio-button) {
    margin-left: 0.5rem;
  }

  .radio-button:hover {
    color: var(--color-text);
  }

  .radio-button[data-checked="true"] {
    color: var(--color-text);
  }
</style>
