import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { fireEvent, screen } from "@testing-library/svelte";
import { confirmAction } from "../confirmAction";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function (value?: string) {
    if (value !== undefined) this.returnValue = value;
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => {
  document.body.innerHTML = "";
});

const ask = () =>
  confirmAction({
    title: "Reset settings",
    message: "Reset “map.ai”?",
    confirmLabel: "Reset settings",
  });

describe("confirmAction", () => {
  it("resolves true only for the labeled confirm button", async () => {
    const result = ask();
    await fireEvent.click(
      await screen.findByRole("button", { name: "Reset settings" }),
    );
    await expect(result).resolves.toBe(true);
  });

  it("resolves false for Cancel", async () => {
    const result = ask();
    await fireEvent.click(
      await screen.findByRole("button", { name: "Cancel" }),
    );
    await expect(result).resolves.toBe(false);
  });

  it("resolves false for Escape (the dialog's cancel event) instead of hanging", async () => {
    const result = ask();
    const dialog = document.body.querySelector("dialog")!;
    await fireEvent(dialog, new Event("cancel", { cancelable: true }));
    await expect(result).resolves.toBe(false);
  });

  it("settles exactly once even when close follows a button", async () => {
    const result = ask();
    await fireEvent.click(
      await screen.findByRole("button", { name: "Reset settings" }),
    );
    document.body.querySelector("dialog")?.dispatchEvent(new Event("close"));
    await expect(result).resolves.toBe(true);
  });
});
