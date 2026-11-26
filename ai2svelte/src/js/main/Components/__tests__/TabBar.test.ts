import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import TabBar from "../TabBar.svelte";

describe("TabBar", () => {
  it("renders all five tab buttons without requiring a shortcut", () => {
    render(TabBar, { activeLabel: "HOME" });
    expect(screen.getByRole("tab", { name: "Home" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Styles" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Text" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Changes" })).toBeInTheDocument();
  });

  it("opens Changes through normal tab navigation", async () => {
    render(TabBar, { activeLabel: "HOME" });
    const changesTab = screen.getByRole("tab", { name: "Changes" });
    await userEvent.click(changesTab);
    expect(changesTab).toHaveAttribute("data-state", "active");
  });

  it('has role="tablist" on the tab container', () => {
    render(TabBar, { activeLabel: "HOME" });
    expect(screen.getByRole("tablist")).toBeInTheDocument();
  });

  it("marks the activeLabel tab as active via data-state", () => {
    render(TabBar, { activeLabel: "SETTINGS" });
    expect(screen.getByRole("tab", { name: "Settings" })).toHaveAttribute(
      "data-state",
      "active",
    );
  });

  it("marks non-active tabs as inactive", () => {
    render(TabBar, { activeLabel: "HOME" });
    expect(screen.getByRole("tab", { name: "Settings" })).toHaveAttribute(
      "data-state",
      "inactive",
    );
    expect(screen.getByRole("tab", { name: "Styles" })).toHaveAttribute(
      "data-state",
      "inactive",
    );
    expect(screen.getByRole("tab", { name: "Text" })).toHaveAttribute(
      "data-state",
      "inactive",
    );
  });

  it("switches the active tab when a different tab is clicked", async () => {
    render(TabBar, { activeLabel: "HOME" });
    const settingsTab = screen.getByRole("tab", { name: "Settings" });
    await userEvent.click(settingsTab);
    expect(settingsTab).toHaveAttribute("data-state", "active");
  });
});
