<script lang="ts">
  import { onMount } from "svelte";
  import Dialog from "./Dialog.svelte";

  type Choice = "keep" | "saved" | "cancel";
  let {
    name,
    onChoice,
  }: {
    name: string;
    onChoice: (choice: Choice) => void;
  } = $props();
  let element = $state<HTMLDialogElement>();
  let settled = false;

  // Every way out (button, Escape, close, teardown) settles exactly once, so
  // the loader that awaits the choice is never left blocked.
  function settle(choice: Choice) {
    if (settled) return;
    settled = true;
    onChoice(choice);
  }

  onMount(() => {
    if (element?.showModal) element.showModal();
    else element?.setAttribute("open", "");
    return () => settle("cancel");
  });
</script>

<Dialog
  title="Saved settings changed"
  titleId="settings-conflict-title"
  bind:element
  onclose={() => settle("cancel")}
  oncancel={() => settle("cancel")}
>
  <p>
    Another writer changed the saved settings or styles for “{name}” after this
    draft was loaded. Keep both versions until you choose how to continue.
  </p>
  {#snippet actions()}
    <button
      class="dialog-button"
      type="button"
      onclick={() => {
        settle("cancel");
        element?.close();
      }}>Cancel</button
    >
    <button
      class="dialog-button"
      type="button"
      onclick={() => {
        settle("saved");
        element?.close();
      }}>Use saved settings</button
    >
    <button
      class="dialog-button primary"
      type="button"
      onclick={() => {
        settle("keep");
        element?.close();
      }}>Keep draft</button
    >
  {/snippet}
</Dialog>
