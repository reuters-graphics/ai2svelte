<script lang="ts">
  import { onMount } from "svelte";
  import { slide } from "svelte/transition";

  interface Props {
    name: string;
    shadow: string;
    specimen: string;
    specimenWeight: number;
    shadowColor: string;
    fillColor: string;
    backdrop: string | undefined;
    active: boolean;
    delay?: number;
    dataName: string;
    onChange: () => void;
  }

  let {
    name,
    shadow,
    specimen,
    specimenWeight = 400,
    shadowColor,
    fillColor,
    backdrop,
    dataName = $bindable(),
    active = $bindable(false),
    onChange = () => {},
    delay = 100,
  }: Props = $props();

  let shadowName: string = $derived(
    name
      .toLowerCase()
      .split(" ")
      .map((x: string, i: number) =>
        i == 0 ? x : x[0].toUpperCase() + x.substring(1),
      )
      .join(""),
  );

  let shadowModified: string = $derived(
    shadow.replaceAll("#000000", shadowColor),
  );

  let mounted = $state(false);

  $effect(() => {
    if (shadowName) {
      dataName = shadowName;
    }
  });

  onMount(() => {
    mounted = true;
  });
</script>

{#if mounted}
  <button
    class="card card-shadow {active ? 'focused' : ''}"
    style="background-image: url({backdrop});"
    data-name={dataName}
    onclick={() => {
      active = !active;
      onChange();
    }}
    in:slide={{ axis: "y", duration: 150, delay: delay }}
  >
    <p class="card-title" style="pointer-events:none;">{name}</p>
    <div style="position: relative; contain: unset; pointer-events:none;">
      <p class="card-pseudo-specimen" style:font-weight={specimenWeight}>
        {specimen}
      </p>
      <p
        class="card-specimen"
        style="{shadowModified}; color: {fillColor};"
        style:font-weight={specimenWeight}
      >
        {specimen}
      </p>
    </div>
  </button>
{/if}

<style lang="scss">
  @use "../styles/variables.scss" as *;

  .card {
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    padding: var(--space-m);
    position: relative;
    width: 100%;
    cursor: pointer;
  }

  .focused {
    box-shadow: inset 0 0 0 4px var(--color-accent-primary);
  }

  .card-shadow {
    background-repeat: no-repeat;
    background-size: cover;
    contain: paint;
    @include animation-default;
  }

  /* A 3px outline built from text-shadows. -webkit-text-stroke draws long
     miter spikes on sharp glyphs, and CEP's Chromium 99 ignores paint-order
     on HTML text, so the stroke would also eat into the fill. */
  .card-title {
    width: fit-content;
    white-space: nowrap;
    margin: 0 0 4px;
    font-family: "Geist Mono";
    font-size: var(--font-size-sm);
    font-weight: 500;
    color: white;
    text-align: left;
    line-height: 1;
    text-transform: uppercase;
    text-shadow:
      1.5px 0px 0 #000,
      1.39px 0.57px 0 #000,
      1.06px 1.06px 0 #000,
      0.57px 1.39px 0 #000,
      0px 1.5px 0 #000,
      -0.57px 1.39px 0 #000,
      -1.06px 1.06px 0 #000,
      -1.39px 0.57px 0 #000,
      -1.5px 0px 0 #000,
      -1.39px -0.57px 0 #000,
      -1.06px -1.06px 0 #000,
      -0.57px -1.39px 0 #000,
      0px -1.5px 0 #000,
      0.57px -1.39px 0 #000,
      1.06px -1.06px 0 #000,
      1.39px -0.57px 0 #000,
      1px 0px 0 #000,
      0.71px 0.71px 0 #000,
      0px 1px 0 #000,
      -0.71px 0.71px 0 #000,
      -1px 0px 0 #000,
      -0.71px -0.71px 0 #000,
      0px -1px 0 #000,
      0.71px -0.71px 0 #000;
  }

  .card-pseudo-specimen {
    opacity: 0;
    width: 100%;
    text-overflow: ellipsis;
    white-space: nowrap;
    overflow: hidden;
    font-family:
      "Inter", apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: var(--font-size-base);
  }

  .card-specimen {
    position: absolute;
    width: 100%;
    text-overflow: ellipsis;
    white-space: nowrap;
    top: 0;
    left: 0;
    font-family:
      "Inter", apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: var(--font-size-base);
  }
</style>
