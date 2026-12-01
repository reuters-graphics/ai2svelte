<script lang="ts">
  import Input from "../../Components/Input.svelte";
  import CmTextArea from "../../Components/CMTextArea.svelte";
  import SectionTitle from "../../Components/SectionTitle.svelte";
  import { convertStringToObject } from "./utils";

  import { userData } from "../../state.svelte";

  let activeFormat: string = $state("UI");

  // holds key-value pairs as string
  let yamlString: string = $derived.by(() => {
    return Object.keys(userData.fontsConfig)
      .map((key) => `${key}: ${userData.fontsConfig[key]}`)
      .join("\n")
      .trim();
  });

  // same as yamlString but used actively
  // by the text editor
  let editableYamlString: string = $derived(yamlString);
</script>

<div class="font-settings">
  <SectionTitle
    title="Font Configuration"
    labels={["UI", "Code"]}
    tooltipDescription={["Simplified settings", "Advanced settings"]}
    toggleOnTap
    bind:activeValue={activeFormat}
  />
  {#if activeFormat === "UI"}
    <div class="options content-item">
      {#each Object.keys(userData.fontsConfig) as key, index (key)}
        <div class="ai-setting">
          <Input
            label={key}
            bind:value={userData.fontsConfig[key]}
            type="text"
            delay={index * 30}
          />
        </div>
      {/each}
    </div>
  {:else if activeFormat === "Code"}
    <div class="content-item code-editor">
      <CmTextArea
        type="yaml"
        bind:textValue={editableYamlString}
        onUpdate={(e: string) => {
          userData.fontsConfig = convertStringToObject(e);
        }}
      />
    </div>
  {/if}
</div>

<style lang="scss">
  .font-settings {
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

  .font-settings :global(.section) {
    align-items: center;
  }

  .font-settings :global(hr) {
    display: none;
  }
  .ai-setting {
    flex-grow: 1;
    transition: 0.3s ease;
  }
  .options {
    display: flex;
    flex-direction: row;
    flex-wrap: wrap;
    gap: 4px;
  }
</style>
