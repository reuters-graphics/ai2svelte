<script lang="ts">
  import { Block } from "@reuters-graphics/graphics-components";
  import HeatDome from "./ai2svelte/heatdome.svelte";

  // The language buttons set `lang`. Every text frame in heatdome.svelte
  // swaps to the translation saved in the .ai's Text tab, and the Styles tab's
  // [lang] rules switch to the Katagami family for that script.
  let lang = $state("en");

  $effect(() => {
    lang =
      (window as Window & { __exampleLang?: string }).__exampleLang ?? "en";
    const onLang = (event: Event) => {
      lang = (event as CustomEvent<string>).detail;
    };
    window.addEventListener("example:lang", onLang);
    return () => window.removeEventListener("example:lang", onLang);
  });
</script>

<Block width="fluid" class="page">
  <div class="column">
    <HeatDome assetsPath="/ai2svelte/" {lang} />
  </div>
</Block>

<style>
  :global(.page) {
    container-type: inline-size;
    background: #fbfbfa;
  }

  /* Below the desktop artboard, the graphic sits in an article-width column,
     clear of the example controls, instead of stretching the 360px artboard */
  @container (max-width: 1199px) {
    .column {
      max-width: 480px;
      margin: 0 auto;
      padding-top: 96px;
    }
  }
</style>
