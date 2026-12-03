<script lang="ts">
  import { onMount } from "svelte";

  let {
    name,
    onChoice,
  }: {
    name: string;
    onChoice: (choice: "keep" | "saved" | "cancel") => void;
  } = $props();
  let dialog: HTMLDialogElement | undefined = $state();

  onMount(() => {
    if (dialog?.showModal) dialog.showModal();
    else dialog?.setAttribute("open", "");
    return () => dialog?.close();
  });
</script>

<dialog bind:this={dialog} aria-labelledby="settings-conflict-title">
  <h2 id="settings-conflict-title">Saved settings changed</h2>
  <p>
    Another writer changed the saved settings or styles for “{name}” after this
    draft was loaded. Keep both versions until you choose how to continue.
  </p>
  <div class="actions">
    <button onclick={() => onChoice("keep")}>Keep draft</button>
    <button onclick={() => onChoice("saved")}>Use saved settings</button>
    <button onclick={() => onChoice("cancel")}>Cancel</button>
  </div>
</dialog>

<style>
  dialog {
    max-width: 24rem;
    color: var(--color-text);
    background: var(--color-secondary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
  }

  dialog::backdrop {
    background: #0008;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.5rem;
  }
</style>
