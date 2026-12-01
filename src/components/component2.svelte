<script lang="ts">
  import { Block } from "@reuters-graphics/graphics-components";
  import MapVideo from "./ai2svelte/mapVideo.svelte";
</script>

{#snippet video()}
  <video
    style="width: 100%; height: 100%; object-fit: cover;"
    src={`/ai2svelte/videos/gifford_fires.mp4`}
    autoplay
    playsinline
    muted
    loop
  ></video>
{/snippet}

<Block width="fluid">
<MapVideo assetsPath="/ai2svelte/" vid={video} />
</Block>

<style lang="scss">
  :global {
    .headline-wrapper {
      * {
        color: white !important;
      }
    }
  }
</style>
