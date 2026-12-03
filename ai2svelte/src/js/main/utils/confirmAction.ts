import { mount, unmount } from "svelte";
import ConfirmDialog from "../Components/ConfirmDialog.svelte";

// Asks for an explicit decision with labeled buttons. Resolves exactly once:
// true only for the confirm button; Cancel, Escape and teardown are all false.
export function confirmAction(options: {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
}): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const instance = mount(ConfirmDialog, {
      target: document.body,
      props: {
        ...options,
        onSettle: (confirmed: boolean) => {
          if (settled) return;
          settled = true;
          resolve(confirmed);
          queueMicrotask(() => void unmount(instance));
        },
      },
    });
  });
}
