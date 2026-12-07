<script lang="ts">
  import { onMount } from "svelte";
  import Dialog from "./Dialog.svelte";

  let {
    title,
    message,
    confirmLabel,
    cancelLabel = "Cancel",
    onSettle,
  }: {
    title: string;
    message: string;
    confirmLabel: string;
    cancelLabel?: string;
    onSettle: (confirmed: boolean) => void;
  } = $props();
  let element = $state<HTMLDialogElement>();
  let settled = false;

  function settle(confirmed: boolean) {
    if (settled) return;
    settled = true;
    onSettle(confirmed);
  }

  onMount(() => {
    if (element?.showModal) element.showModal();
    else element?.setAttribute("open", "");
    // Teardown (e.g. the panel closing) counts as Cancel.
    return () => settle(false);
  });
</script>

<Dialog
  {title}
  titleId="confirm-dialog-title"
  bind:element
  onclose={() => settle(element?.returnValue === "confirm")}
  oncancel={() => settle(false)}
>
  <p>{message}</p>
  {#snippet actions()}
    <button
      class="dialog-button"
      type="button"
      onclick={() => {
        settle(false);
        element?.close("cancel");
      }}>{cancelLabel}</button
    >
    <button
      class="dialog-button primary"
      type="button"
      onclick={() => {
        settle(true);
        element?.close("confirm");
      }}>{confirmLabel}</button
    >
  {/snippet}
</Dialog>
