<script lang="ts">
  // SVELTE IMPORTS
  import { onMount } from "svelte";
  import {
    settingsObject,
    settingsDocumentIdentity,
    styles,
    updateInProgress,
    ai2svelteInProgress,
    savedSettings,
    savedStyles,
    userAnimations,
    userShadows,
    userSpecimens,
    userShadowsBaked,
    unsavedChanges,
    alertObject,
    cache,
  } from "./stores";

  // BOLT IMPORTS
  import { csi } from "../lib/utils/bolt";
  import { version } from "../../shared/shared";

  // STYLE IMPORT
  import "./index.scss";
  import "./styles/main.scss";
  import defaultAnimations from "./Tabs/data/animations.json?raw";
  import defaultShadows from "./Tabs/data/shadows.json?raw";
  import defaultSpecimens from "./Tabs/data/specimens.json?raw";
  import defaultProfile from "./Tabs/data/default-profile.json";

  // OTHER IMPORTS
  import JSON5 from "json5";
  import {
    loadUserPreferences,
    readFile,
    saveSettings,
    settingsEqual,
    writeFile,
  } from "./utils/utils";
  import { bakeShadows } from "./utils/bakeShadows";
  import { precheck } from "./precheck/precheck.js";
  import { createDocumentSettingsLoader } from "./utils/documentSettings";
  import type { SettingsObject } from "./Tabs/types";

  // TABS
  import TabBar from "./Components/TabBar.svelte";
  import Settings from "./Tabs/Settings/Settings.svelte";
  import Styles from "./Tabs/Styles/Styles.svelte";
  import Home from "./Tabs/Home/Home.svelte";
  import Changes from "./Tabs/Changes.svelte";
  import Text from "./Tabs/Text.svelte";
  import Alert from "./Components/Alert.svelte";
  import Wave from "./Components/Wave.svelte";
  import {
    textPreview,
    reconcileTextPreview,
    returnToOriginal,
  } from "./utils/textPreview.svelte";

  // --- state ---

  if (window.cep) loadUserPreferences();

  let splashScreen: boolean = $state(false);
  let activeTab: string = $state("HOME");
  let previousSettings: SettingsObject | undefined = $state();
  let textTab = $state<{ confirmLeave: () => boolean }>();
  const documentSettings = createDocumentSettingsLoader();
  const refreshSettings = (restoreCache = false) =>
    documentSettings.load(undefined, restoreCache);

  async function changeTab(value: string) {
    if (textPreview.busy) return;
    if (activeTab === "TEXT" && value !== "TEXT") {
      if (textTab && !textTab.confirmLeave()) return;
      if (textPreview.active && !(await returnToOriginal())) return;
    }
    activeTab = value;
  }

  /**
   * Loads user-authored JSON data (animations, shadows, specimens) from disk.
   * Falls back to bundled defaults if no user file exists.
   */
  function fetchStyleJSONs(): void {
    if (window.cep == undefined) {
      $userAnimations = JSON5.parse(defaultAnimations);
      $userShadows = JSON5.parse(defaultShadows);
      $userSpecimens = JSON5.parse(defaultSpecimens);
      $userShadowsBaked = bakeShadows($userShadows);
      return;
    }

    let animations = readFile("user-animations.json");
    if (animations && Object.keys(animations as object).length !== 0) {
      $userAnimations = animations as typeof $userAnimations;
    } else {
      const defAnimations = JSON5.parse(defaultAnimations);
      writeFile("user-animations.json", defAnimations);
      $userAnimations = defAnimations;
    }

    let shadows = readFile("user-shadows.json");
    if (shadows && Object.keys(shadows as object).length !== 0) {
      $userShadows = shadows as typeof $userShadows;
    } else {
      const defShadows = JSON5.parse(defaultShadows);
      writeFile("user-shadows.json", defShadows);
      $userShadows = defShadows;
    }

    $userShadowsBaked = bakeShadows($userShadows);

    let specimens = readFile("user-specimens.json");
    if (specimens && Object.keys(specimens as object).length !== 0) {
      $userSpecimens = specimens as string[];
    } else {
      const defSpecimens = JSON5.parse(defaultSpecimens);
      writeFile("user-specimens.json", defSpecimens);
      $userSpecimens = defSpecimens;
    }
  }

  async function performPrecheck() {
    await documentSettings.load(async () => {
      if (await reconcileTextPreview()) {
        activeTab = "TEXT";
        return true;
      }
      await precheck();
    });
    fetchStyleJSONs();
  }

  onMount(() => {
    const unsubscribeCache = cache.subscribe(() => {});
    const handlePreviewEnd = () => {
      void documentSettings.load();
    };
    const handleDocumentChange = () => {
      if ($ai2svelteInProgress) return;
      void documentSettings.load(reconcileTextPreview);
    };
    window.addEventListener("text-preview-ended", handlePreviewEnd);
    if (window.cep) {
      csi.addEventListener("documentAfterActivate", handleDocumentChange);

      performPrecheck().catch((err) => {
        console.error("[ai2svelte] performPrecheck failed:", err);
      });

      previousSettings = { ...$settingsObject };
      splashScreen = true;
    } else {
      // No Illustrator host: seed defaults so the tabs render in a browser
      if (import.meta.env.DEV)
        $settingsObject = defaultProfile.default as SettingsObject;
      fetchStyleJSONs();
      setTimeout(() => {
        splashScreen = true;
      }, 300);
    }

    return () => {
      documentSettings.invalidate();
      unsubscribeCache();
      window.removeEventListener("text-preview-ended", handlePreviewEnd);
      if (window.cep) {
        csi.removeEventListener("documentAfterActivate", handleDocumentChange);
      }
      if (window.cep && textPreview.active && !textPreview.busy) {
        void returnToOriginal();
      }

      // Save settings on panel unload if they changed.
      // Note: in a CEP runtime the panel is rarely truly unloaded,
      // but this acts as a safety net for browser testing.
      if (
        window.cep &&
        !$updateInProgress &&
        !textPreview.active &&
        !textPreview.busy &&
        !textPreview.blocked
      ) {
        if (
          JSON.stringify(previousSettings) !== JSON.stringify($settingsObject)
        ) {
          saveSettings(
            $settingsObject,
            { styleText: $styles?.root?.toString() },
            version,
            $settingsDocumentIdentity,
          );
        }
      }
    };
  });

  // Show the unsaved-changes banner whenever settings or styles drift from their saved state
  $effect(() => {
    if ($settingsObject || $styles) {
      const settingsMatch = settingsEqual($savedSettings, $settingsObject);
      const savedCSS = $savedStyles?.root?.toString() || "";
      const currentCSS = $styles?.root?.toString() || "";
      const stylesMatch = savedCSS.trim() === currentCSS.trim();

      if (stylesMatch && settingsMatch) {
        $unsavedChanges = { flag: false, message: "" };
      } else {
        $unsavedChanges = {
          flag: true,
          message: "There are unsaved changes. Run ai2svelte to save changes.",
        };
      }
    }
  });
</script>

{#if splashScreen}
  <Wave>
    {#if $unsavedChanges.flag}
      <Alert message={$unsavedChanges.message} />
    {/if}
    {#if $alertObject.flag}
      <Alert message={$alertObject.message} action={$alertObject.action} />
    {/if}
    {#if textPreview.blocked}
      <Alert message={textPreview.error} />
    {/if}
    <TabBar activeLabel={activeTab} onChange={changeTab} {refreshSettings} />

    {#if activeTab === "HOME"}
      <Home {refreshSettings} />
    {:else if activeTab === "STYLES"}
      <Styles />
    {:else if activeTab === "SETTINGS"}
      <Settings />
    {:else if activeTab === "CHANGES"}
      <Changes />
    {:else if activeTab === "TEXT"}
      <Text bind:this={textTab} />
    {/if}
  </Wave>
{/if}

<style lang="scss">
</style>
