<script lang="ts">
  import Selector from "./Selector.svelte";

  interface Props {
    title: string;
    labels?: Array<string>;
    activeValue?: string;
    tooltipDescription?: Array<string>;
    toggleOnTap?: boolean;
  }

  let {
    title = "title",
    labels,
    tooltipDescription,
    toggleOnTap = false,
    activeValue = $bindable(),
  }: Props = $props();
</script>

<div class="section">
  <p class="title">{title}</p>

  {#if labels}
    <Selector
      {labels}
      bind:value={activeValue}
      {tooltipDescription}
      {toggleOnTap}
    />
  {/if}
</div>

<hr />

<style lang="scss">
  @use "../styles/variables.scss" as *;

  .section {
    display: flex;
    flex-direction: row;
    justify-content: space-between;
    width: 100%;
  }

  .title {
    text-transform: uppercase;
    font-size: var(--font-size-lg);
    letter-spacing: calc(1rem * 0.1);
    font-weight: 600;
    user-select: none;
    padding-left: 0.25rem;
    line-height: 50%;
    color: var(--color-text-muted);
  }
</style>
