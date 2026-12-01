<script lang="ts">
  import { Block } from "@reuters-graphics/graphics-components";
  import Panorama from "./ai2svelte/chunkedPanorama.svelte";

  let section: HTMLElement | undefined = $state();
  let artboard: HTMLElement | undefined;
  let screenWidth = $state(0);
  let artboardWidth = $state(0);
  let progress = $state(0);

  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

  const measure = () => {
    if (artboard) artboardWidth = artboard.offsetWidth;
    if (!section) return;
    const scrollable = section.offsetHeight - innerHeight;
    const top = -section.getBoundingClientRect().top;
    progress = scrollable > 0 ? clamp01(top / scrollable) : 0;
  };

  let x = $derived(
    Math.round(progress * Math.max(0, artboardWidth - screenWidth)),
  );

  const onArtboardChange = (el: HTMLElement) => {
    artboard = el;
    measure();
  };
</script>

<svelte:window
  bind:innerWidth={screenWidth}
  onscroll={measure}
  onresize={measure}
/>

<Block width="fluid">
<section bind:this={section} class="scroller">
  <div class="stage">
    <div class="pan" style:transform="translate3d({-x}px, 0, 0)">
      <div
        class="graphic"
        role="img"
        aria-label="A wide panorama of Himalayan peaks viewed from Ranikhet, with 10 peak names marked along the skyline."
      >
        <Panorama assetsPath="/ai2svelte/" {onArtboardChange} />
      </div>
    </div>
    <p class="hint" class:done={progress > 0.02}>Scroll ↓</p>
  </div>
</section>
</Block>

<style lang="scss">
  .scroller {
    height: 1700vh;
    background: #10232f;
  }

  .stage {
    position: sticky;
    top: 0;
    height: 100vh;
    overflow: hidden;
  }

  .pan {
    height: 100%;
    width: max-content;
  }

  .graphic {
    height: 100%;
    width: max-content;
  }

  .hint {
    position: absolute;
    left: 50%;
    bottom: 24px;
    margin: 0;
    transform: translateX(-50%);
    color: #fff;
    font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12.16px;
    letter-spacing: 0.4864px;
    text-transform: uppercase;
    opacity: 0.85;
    transition: opacity 300ms ease;

    &.done {
      opacity: 0;
    }
  }
</style>
