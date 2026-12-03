import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { get } from "svelte/store";
import AiSettings from "./AiSettings.svelte";
import { evalTS } from "../../../__mocks__/bolt";
import {
  cache,
  cacheObj,
  documentLoadEpoch,
  settingsDocumentIdentity,
  settingsObject,
  updateInProgress,
  settingsConflictBlocked,
} from "../../stores";

vi.mock("../../utils/rasterJobs", () => ({
  checkWebpSupport: vi.fn().mockResolvedValue(true),
}));

describe("AiSettings translation defaults belong to the read's document and load", () => {
  const reads: Array<(result: unknown) => void> = [];
  let unsubscribe: () => void;
  const result = (owner: string) => ({
    identity: `/project/${owner}.ai#${owner}`,
    data: {
      schemaVersion: 1,
      sourceLanguage: "en",
      languages: ["en", "fr"],
      messages: [],
      nextMessageId: 1,
    },
  });
  beforeEach(() => {
    reads.length = 0;
    evalTS.mockImplementation(
      () => new Promise((resolve) => reads.push(resolve)),
    );
    updateInProgress.set(true);
    settingsConflictBlocked.set(false);
    settingsDocumentIdentity.set("a");
    documentLoadEpoch.set(1);
    settingsObject.set({ project_name: "a-draft" });
    updateInProgress.set(false);
    unsubscribe = cache.subscribe(() => {});
  });
  afterEach(() => unsubscribe());

  it.each([false, true])(
    "ignores A's pending read after loading B (round trip back to A: %s)",
    async (roundTrip) => {
      render(AiSettings);
      await waitFor(() => expect(reads).toHaveLength(1));
      updateInProgress.set(true);
      settingsDocumentIdentity.set("b");
      documentLoadEpoch.update((n) => n + 1);
      const bDraft = { project_name: "b-draft" };
      settingsObject.set(bDraft);
      updateInProgress.set(false);
      await waitFor(() => expect(reads).toHaveLength(2));
      if (roundTrip) {
        updateInProgress.set(true);
        settingsDocumentIdentity.set("a");
        documentLoadEpoch.update((n) => n + 1);
        settingsObject.set({ project_name: "new-a-draft" });
        updateInProgress.set(false);
        await waitFor(() => expect(reads).toHaveLength(3));
      }
      const current = get(settingsObject);
      reads[0](result("a"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(get(settingsObject)).toBe(current);
      expect(get(settingsObject)).not.toHaveProperty("include_translations");
      expect(cacheObj.b.settingsObject).toEqual(bDraft);
    },
  );

  it("applies the intended multilang default to the same owned document", async () => {
    render(AiSettings);
    await waitFor(() => expect(reads).toHaveLength(1));
    reads[0](result("a"));
    await waitFor(() =>
      expect(get(settingsObject).include_translations).toBe(true),
    );
    expect(get(settingsObject).project_name).toBe("a-draft");
  });

  it.each(["loading", "conflict"] as const)(
    "blocks real settings inputs and synthetic callbacks during %s",
    async (reason) => {
      settingsObject.set({
        project_name: "owned-draft",
        image_format: "png",
        image_quality: 50,
      });
      if (reason === "loading") updateInProgress.set(true);
      else settingsConflictBlocked.set(true);
      const current = get(settingsObject);
      render(AiSettings);
      const textbox = await screen.findByRole("textbox", {
        name: "project_name",
      });
      expect(textbox).toBeDisabled();
      expect(screen.getByRole("combobox")).toBeDisabled();
      const slider = screen.getByRole("slider");
      expect(slider).toHaveAttribute("data-disabled");
      await fireEvent.keyDown(slider, { key: "ArrowRight" });
      await fireEvent.input(textbox, { target: { value: "blocked-edit" } });
      expect(get(settingsObject)).toBe(current);
      expect(get(settingsObject).project_name).toBe("owned-draft");
      expect(get(settingsObject).image_quality).toBe(50);
      expect(reads).toHaveLength(0);
    },
  );

  it("does not use languages from a different returned document", async () => {
    render(AiSettings);
    await waitFor(() => expect(reads).toHaveLength(1));
    reads[0](result("b"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(get(settingsObject)).not.toHaveProperty("include_translations");
  });
});
