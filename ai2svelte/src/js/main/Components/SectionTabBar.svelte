<script lang="ts">
  import Selector from "./Selector.svelte";

  interface Props {
    labels: Array<string>;
    activeTab: string;
    tooltipDescription?: Array<string>;
    formats: Array<string>;
    formatTooltipDescription?: Array<string>;
    activeFormat: string;
  }

  let {
    labels = ["label1", "label2"],
    tooltipDescription = ["", ""],
    activeTab = $bindable(),
    formats = ["format1", "format2"],
    activeFormat = $bindable(),
    formatTooltipDescription = ["", ""],
  }: Props = $props();
</script>

<div class="section">
  <div class="title-tabs">
    <Selector {labels} bind:value={activeTab} {tooltipDescription} />
  </div>

  {#if formats}
    <Selector
      labels={formats}
      bind:value={activeFormat}
      tooltipDescription={formatTooltipDescription}
      toggleOnTap
    />
  {/if}
</div>

<style lang="scss">
  @use "../styles/variables.scss" as *;

  .section {
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    width: 100%;
  }

  /* same type style as SectionTitle's title */
  .title-tabs {
    padding-left: 0.25rem;
  }

  .title-tabs :global(.radio-button) {
    line-height: 50%;
    font-weight: 600;
    letter-spacing: 0.1rem;
    color: var(--color-text-muted);
    opacity: 0.5;
  }

  .title-tabs :global(.radio-button[data-checked="true"]),
  .title-tabs :global(.radio-button:hover) {
    color: var(--color-text-muted);
    opacity: 1;
  }
</style>
