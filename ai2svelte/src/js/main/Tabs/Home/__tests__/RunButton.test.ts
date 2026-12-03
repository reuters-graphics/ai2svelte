import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import * as Svelte from "svelte";
import { get } from "svelte/store";
import safeParser from "postcss-safe-parser";
import postcss from "postcss";
import {
  triggerWave,
  ai2svelteInProgress,
  settingsDocumentIdentity,
  settingsObject,
  updateInProgress,
  styles,
  trackedExportFiles,
  trackedExportDocument,
  unusedExportFiles,
  unusedExportDocument,
  recordStyleDraft,
} from "../../../stores";
import RunButton from "../RunButton.svelte";
import { evalTS } from "../../../../__mocks__/bolt";
import { fs } from "../../../../lib/cep/node";
import { textPreview } from "../../../utils/textPreview.svelte";
import { logEvent } from "../../../utils/debugLog";
import * as rasterJobs from "../../../utils/rasterJobs";
import { refreshExportCleanup } from "../../../utils/exportCleanup";
import { writeFile } from "../../../utils/utils";
import { reconcileWrite } from "../../../utils/documentSettings";

vi.mock("../../../../lib/cep/node", async () => ({
  fs: {
    existsSync: vi.fn(),
    unlinkSync: vi.fn(),
    readFileSync: vi.fn(),
  },
  path: await import("node:path"),
}));
vi.mock("../../../utils/debugLog", () => ({
  lastSnapshot: vi.fn(),
  logEvent: vi.fn(),
  withSnapshot: async (callback: () => unknown) => callback(),
}));
vi.mock("../../../utils/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/utils")>()),
  writeFile: vi.fn(),
}));
vi.mock("../../../utils/documentSettings", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../../utils/documentSettings")>();
  return { ...original, reconcileWrite: vi.fn(original.reconcileWrite) };
});
vi.mock("../../../utils/saveConsent", () => ({
  authorizeOriginalSave: vi.fn().mockResolvedValue(false),
}));

// RunButton calls evalTS only when window.cep is truthy.
// These tests stub window.cep to a minimal object so the CEP-path runs with
// the evalTS mock in place instead of the real bridge.

function stubCep() {
  vi.stubGlobal("cep", { fs: {} });
}

function unstubCep() {
  vi.unstubAllGlobals();
}

function translationDocument() {
  return {
    identity: "/project/map.ai",
    path: "/project/map.ai",
    saved: true,
    data: {
      schemaVersion: 1,
      sourceLanguage: "en",
      languages: ["en"],
      nextMessageId: 1,
      messages: [],
    },
  };
}

describe("RunButton", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    Object.assign(textPreview, { active: false, busy: false, blocked: false });
    triggerWave.set(null);
    ai2svelteInProgress.set(false);
    settingsDocumentIdentity.set("session-1");
    updateInProgress.set(false);
    trackedExportFiles.set([]);
    trackedExportDocument.set(null);
    unusedExportFiles.set([]);
    unusedExportDocument.set(null);
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.readFileSync).mockReturnValue("");
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function () {
        this.setAttribute("open", "");
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function () {
        this.removeAttribute("open");
        this.dispatchEvent(new Event("close"));
      };
    }
    // stylesString derived store reads `styles.root.toString()`.
    // Without an initialised PostCSS result it throws at subscription time.
    const emptyResult = await postcss().process("", { parser: safeParser });
    styles.set(emptyResult);
  });
  afterEach(() => {
    Object.assign(textPreview, { active: false, busy: false, blocked: false });
  });

  it.each(["active", "busy", "blocked"] as const)(
    "blocks export before snapshot work when preview is %s",
    async (state) => {
      textPreview[state] = true;
      render(RunButton);
      const button = screen.getByRole("button");
      expect(button).toBeDisabled();
      expect(button).not.toHaveClass("running");
      await userEvent.click(button);
      expect(evalTS).not.toHaveBeenCalled();
    },
  );

  describe("without CEP (non-Illustrator environment)", () => {
    it("renders the Run AI2SVELTE button", () => {
      render(RunButton);
      expect(
        screen.getByRole("button", { name: /Run AI2SVELTE/i }),
      ).toBeInTheDocument();
    });

    it("passes the clicked button as the wave source outside of CEP", async () => {
      render(RunButton);
      const button = screen.getByRole("button");
      await userEvent.click(button);
      await waitFor(() => expect(get(triggerWave)).toBe(button));
    });

    it("requests a radial burst when run from the tab bar", async () => {
      render(RunButton, { minimal: true });
      const button = screen.getByRole("button");
      await userEvent.click(button);
      await waitFor(() => expect(get(triggerWave)).toBe(button));
      expect(button).toHaveAttribute("data-wave-type", "center");
    });
  });

  describe("with CEP stub (simulates Illustrator environment)", () => {
    // runAi2Svelte() has a delay(500) before calling evalTS. We use fake timers
    // so tests can advance past it deterministically without real-time waits.
    // userEvent.setup({ delay: null }) disables user-event's own internal delays
    // so that click() resolves immediately even under fake timers.
    let user: ReturnType<typeof userEvent.setup>;

    beforeEach(() => {
      stubCep();
      evalTS.mockImplementation(async (fn: string) => {
        if (fn === "fetchExportDocument") return translationDocument();
        if (fn === "getExportManifest") return {};
        if (fn === "setSettingsTransaction") return { state: "committed" };
        if (fn === "runAi2Svelte") {
          return { missingFontFamilies: [], errors: [], warnings: [] };
        }
        return true;
      });
      vi.useFakeTimers();
      user = userEvent.setup({ delay: null });
    });
    afterEach(() => {
      unstubCep();
      vi.useRealTimers();
    });

    it("blocks Run while document settings are loading", async () => {
      updateInProgress.set(true);
      render(RunButton);
      const button = screen.getByRole("button");
      expect(button).toBeDisabled();
      await user.click(button);
      await vi.runAllTimersAsync();
      expect(evalTS).not.toHaveBeenCalled();
    });

    it.each(["loading", "changed"] as const)(
      "aborts before host work when settings are %s during the Run delay",
      async (state) => {
        const refreshSettings = vi.fn();
        render(RunButton, { refreshSettings });
        await user.click(screen.getByRole("button"));
        if (state === "loading") updateInProgress.set(true);
        else settingsDocumentIdentity.set("session-2");

        await vi.runAllTimersAsync();
        expect(evalTS).not.toHaveBeenCalled();
        expect(refreshSettings).toHaveBeenCalledWith(true);
        expect(get(triggerWave)).toBeNull();
        expect(get(ai2svelteInProgress)).toBe(false);
      },
    );

    it("reloads instead of exporting when settings have no document owner", async () => {
      settingsDocumentIdentity.set("");
      const refreshSettings = vi.fn();
      render(RunButton, { refreshSettings });
      await user.click(screen.getByRole("button"));
      await vi.runAllTimersAsync();
      expect(evalTS).not.toHaveBeenCalled();
      expect(refreshSettings).toHaveBeenCalledWith(true);
    });

    it.each(["fetchExportDocument", "runAi2Svelte"])(
      "stops and preserves drafts when %s rejects a stale document",
      async (rejectedFunction) => {
        evalTS.mockImplementation(async (fn: string) => {
          if (fn === rejectedFunction)
            throw { name: "DocumentChangedError", message: "Document changed" };
          if (fn === "fetchExportDocument") return translationDocument();
          if (fn === "getExportManifest") return {};
          return true;
        });
        const refreshSettings = vi.fn();
        render(RunButton, { refreshSettings });
        await user.click(screen.getByRole("button"));
        await vi.runAllTimersAsync();

        expect(refreshSettings).toHaveBeenCalledWith(true);
        expect(evalTS.mock.calls.some(([fn]) => fn === "setVariable")).toBe(
          false,
        );
        expect(evalTS.mock.calls.some(([fn]) => fn === "finishAi2Svelte")).toBe(
          false,
        );
        if (rejectedFunction === "fetchExportDocument")
          expect(evalTS.mock.calls.some(([fn]) => fn === "runAi2Svelte")).toBe(
            false,
          );
        expect(get(triggerWave)).toBeNull();
        expect(get(ai2svelteInProgress)).toBe(false);
      },
    );

    it("keeps export and persistence bound to the settings captured before host awaits", async () => {
      const initialSettings = get(settingsObject);
      settingsObject.set({ ...initialSettings, project_name: "document-a" });
      evalTS.mockImplementation(async (fn: string) => {
        if (fn === "fetchExportDocument") {
          settingsObject.set({
            ...initialSettings,
            project_name: "document-b",
          });
          return translationDocument();
        }
        if (fn === "getExportManifest") return {};
        if (fn === "runAi2Svelte")
          return { missingFontFamilies: [], errors: [], warnings: [] };
        return true;
      });
      render(RunButton);
      await user.click(screen.getByRole("button"));
      await vi.runAllTimersAsync();

      expect(evalTS).toHaveBeenCalledWith(
        "runAi2Svelte",
        expect.objectContaining({
          settings: expect.objectContaining({ project_name: "document-a" }),
        }),
        "/project/map.ai",
        "session-1",
        false,
        expect.any(String),
      );
      expect(evalTS).toHaveBeenCalledWith(
        "setSettingsTransaction",
        expect.objectContaining({
          "ai-settings": expect.objectContaining({
            project_name: "document-a",
          }),
        }),
        "session-1",
        "",
        "/project/map.ai",
      );
      settingsObject.set(initialSettings);
    });

    it('calls evalTS("runAi2Svelte") with settings and CSS code when clicked', async () => {
      render(RunButton);
      await user.click(screen.getByRole("button"));
      // Advance past the 500ms delay inside runAi2Svelte
      await vi.runAllTimersAsync();
      expect(evalTS).toHaveBeenCalledWith(
        "runAi2Svelte",
        expect.objectContaining({
          settings: expect.any(Object),
          code: expect.any(Object),
        }),
        "/project/map.ai",
        "session-1",
        false,
        expect.any(String),
      );
    });

    it("keeps output paths returned by the latest export for cleanup", async () => {
      evalTS.mockImplementation(async (fn: string) => {
        if (fn === "fetchExportDocument") return translationDocument();
        if (fn === "setSettingsTransaction") return { state: "committed" };
        return fn === "runAi2Svelte"
          ? {
              missingFontFamilies: [],
              errors: [],
              warnings: [],
              outputFiles: ["/output/component.svelte", "/output/asset.svg"],
            }
          : true;
      });

      render(RunButton);
      await user.click(screen.getByRole("button", { name: /Run AI2SVELTE/i }));
      await vi.runAllTimersAsync();

      expect(get(trackedExportFiles)).toEqual([
        "/output/component.svelte",
        "/output/asset.svg",
      ]);
    });

    it("persists final WebP and PNG fallback outputs but not deleted intermediate PNGs", async () => {
      vi.mocked(fs.existsSync).mockImplementation(
        (file) => file !== "/output/asset.webp.png",
      );
      const rasterSpy = vi
        .spyOn(rasterJobs, "processRasterJobs")
        .mockResolvedValueOnce({
          failed: [],
          converted: 1,
          dropped: 0,
          keptAsPng: 1,
          outputFiles: ["/output/asset.webp", "/output/fallback.png"],
        });
      evalTS.mockImplementation(async (name: string) => {
        if (
          name === "fetchExportDocument" ||
          name === "fetchTextTranslationDocument"
        )
          return translationDocument();
        if (name === "getExportManifest")
          return { schemaVersion: 1, files: ["../output/older.svg"] };
        if (name === "setSettingsTransaction") return { state: "committed" };
        return name === "runAi2Svelte"
          ? {
              missingFontFamilies: [],
              errors: [],
              warnings: [],
              outputFiles: [
                "/output/current.svelte",
                "/output/asset.webp.png",
                "/output/real.png",
              ],
            }
          : true;
      });
      render(RunButton);
      await user.click(screen.getByRole("button", { name: /Run AI2SVELTE/i }));
      await vi.runAllTimersAsync();
      expect(get(trackedExportFiles)).toEqual([
        "/output/older.svg",
        "/output/current.svelte",
        "/output/real.png",
        "/output/asset.webp",
        "/output/fallback.png",
      ]);
      expect(evalTS).toHaveBeenCalledWith(
        "setSettingsTransaction",
        expect.objectContaining({
          "ai2svelte-export-manifest": {
            schemaVersion: 1,
            files: [
              "../output/older.svg",
              "../output/current.svelte",
              "../output/real.png",
              "../output/asset.webp",
              "../output/fallback.png",
            ],
            lastRunFiles: [
              "../output/current.svelte",
              "../output/real.png",
              "../output/asset.webp",
              "../output/fallback.png",
            ],
          },
        }),
        "session-1",
        "",
        "/project/map.ai",
      );
      rasterSpy.mockRestore();
    });

    it("offers all exported files for deletion after reloading XMP history", async () => {
      let manifest = {
        schemaVersion: 1 as const,
        files: [
          "../output/older.svg",
          "../output/latest.svelte",
          "../output/latest.webp",
        ],
        lastRunFiles: ["../output/latest.svelte", "../output/latest.webp"],
      };
      evalTS.mockImplementation(async (name: string, ...args: unknown[]) => {
        if (name === "fetchExportManifestDocument") {
          return { ...translationDocument(), manifest };
        }
        if (name === "getActiveDocumentIdentity") return "/project/map.ai";
        if (
          name === "fetchExportDocument" ||
          name === "fetchTextTranslationDocument"
        )
          return translationDocument();
        if (name === "getExportManifest") return manifest;
        if (name === "setExportManifest") {
          manifest = args[1] as typeof manifest;
          return true;
        }
        return true;
      });
      await refreshExportCleanup();
      render(RunButton);
      await user.click(
        screen.getByRole("button", { name: "Cleanup exported files" }),
      );
      expect(screen.getByRole("dialog")).toHaveTextContent("older.svg");
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "Some files may still be used by your exported graphic",
      );
      await user.click(screen.getByLabelText("/output/latest.svelte"));
      await user.click(
        screen.getByRole("button", { name: "Delete selected (2)" }),
      );
      await vi.runAllTimersAsync();
      expect(fs.unlinkSync).toHaveBeenCalledWith("/output/older.svg");
      expect(fs.unlinkSync).toHaveBeenCalledWith("/output/latest.webp");
      expect(manifest).toEqual({
        schemaVersion: 1,
        files: ["../output/latest.svelte"],
        lastRunFiles: ["../output/latest.svelte"],
      });
      expect(evalTS.mock.calls.some(([name]) => name === "runAi2Svelte")).toBe(
        false,
      );
    });

    it("reviews only prior assets unused by the newly exported Svelte", async () => {
      let manifest = {
        schemaVersion: 1 as const,
        files: ["../output/unused.svg", "../output/used.png"],
      };
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue(
        '<img src="../output/used.png">',
      );
      evalTS.mockImplementation(async (fn: string, ...args: unknown[]) => {
        if (fn === "fetchExportDocument") return translationDocument();
        if (fn === "getExportManifest") return manifest;
        if (fn === "setSettingsTransaction") {
          manifest = (args[0] as Record<string, typeof manifest>)[
            "ai2svelte-export-manifest"
          ];
          return { state: "committed" };
        }
        if (fn === "setExportManifest") {
          manifest = args[1] as typeof manifest;
          return true;
        }
        return fn === "runAi2Svelte"
          ? {
              missingFontFamilies: [],
              errors: [],
              warnings: [],
              outputFiles: ["/output/current.svelte"],
            }
          : true;
      });

      render(RunButton);
      await user.click(screen.getByRole("button", { name: /Run AI2SVELTE/i }));
      await vi.runAllTimersAsync();

      const dialog = screen.getByRole("dialog");
      expect(dialog).toHaveTextContent("Clean up unused files");
      expect(dialog).toHaveTextContent("/output/unused.svg");
      expect(dialog).not.toHaveTextContent("/output/used.png");
      expect(screen.getAllByRole("checkbox")).toHaveLength(2);
      expect(
        screen
          .getAllByRole("checkbox")
          .every((checkbox) => (checkbox as HTMLInputElement).checked),
      ).toBe(true);

      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(fs.unlinkSync).not.toHaveBeenCalled();
      expect(get(unusedExportFiles)).toEqual(["/output/unused.svg"]);
      expect(logEvent).toHaveBeenCalledWith(
        "cleanup-unused-decision",
        expect.objectContaining({
          decision: "keep",
          files: ["/output/unused.svg"],
        }),
      );
    });

    it("removes selected stale files from the document manifest", async () => {
      let manifest = {
        schemaVersion: 1 as const,
        files: ["../output/unused.svg", "../output/used.png"],
      };
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue(
        '<img src="../output/used.png">',
      );
      vi.mocked(fs.unlinkSync).mockImplementation(() => undefined);
      evalTS.mockImplementation(async (fn: string, ...args: unknown[]) => {
        if (
          fn === "fetchExportDocument" ||
          fn === "fetchTextTranslationDocument"
        )
          return translationDocument();
        if (fn === "getExportManifest") return manifest;
        if (fn === "setSettingsTransaction") {
          manifest = (args[0] as Record<string, typeof manifest>)[
            "ai2svelte-export-manifest"
          ];
          return { state: "committed" };
        }
        if (fn === "setExportManifest") {
          manifest = args[1] as typeof manifest;
          return true;
        }
        return fn === "runAi2Svelte"
          ? {
              missingFontFamilies: [],
              errors: [],
              warnings: [],
              outputFiles: ["/output/current.svelte"],
            }
          : true;
      });

      render(RunButton);
      await user.click(screen.getByRole("button", { name: /Run AI2SVELTE/i }));
      await vi.runAllTimersAsync();
      await user.click(
        screen.getByRole("button", { name: "Delete selected (1)" }),
      );

      expect(fs.unlinkSync).toHaveBeenCalledWith("/output/unused.svg");
      expect(manifest.files).toContain("../output/used.png");
      expect(manifest.files).toContain("../output/current.svelte");
      expect(manifest.files).not.toContain("../output/unused.svg");
      expect(logEvent).toHaveBeenCalledWith(
        "cleanup-unused-decision",
        expect.objectContaining({
          decision: "cleanup",
          selectedFiles: ["/output/unused.svg"],
          deletedFiles: ["/output/unused.svg"],
        }),
      );
    });

    it.each([
      { outputFiles: ["/output/current.svelte"] },
      { outputFiles: ["/output/current.svelte", "/output/step3.svelte"] },
    ])(
      "preserves assets used by earlier batch components when exporting $outputFiles",
      async ({ outputFiles }) => {
        const manifest = {
          schemaVersion: 1 as const,
          files: [
            "../output/step1.svelte",
            "../output/step1.png",
            "../output/current.svelte",
            "../output/replaced.png",
            "../output/unused.svg",
          ],
        };
        vi.mocked(fs.readFileSync).mockImplementation((file) =>
          file === "/output/step1.svelte"
            ? '<img src="./step1.png">'
            : '<img src="./current.webp">',
        );
        evalTS.mockImplementation(async (fn: string) => {
          if (fn === "fetchExportDocument") return translationDocument();
          if (fn === "getExportManifest") return manifest;
          if (fn === "setSettingsTransaction") return { state: "committed" };
          return fn === "runAi2Svelte"
            ? {
                missingFontFamilies: [],
                errors: [],
                warnings: [],
                outputFiles: [...outputFiles, "/output/current.webp"],
              }
            : true;
        });

        render(RunButton);
        await user.click(
          screen.getByRole("button", { name: /Run AI2SVELTE/i }),
        );
        await vi.runAllTimersAsync();

        expect(get(unusedExportFiles)).toEqual([
          "/output/replaced.png",
          "/output/unused.svg",
        ]);
        expect(screen.getByRole("dialog")).not.toHaveTextContent(
          "/output/step1.png",
        );
        expect(fs.readFileSync).toHaveBeenCalledWith(
          "/output/step1.svelte",
          "utf8",
        );
      },
    );

    it.each(["current", "earlier"])(
      "does not offer deletion when the %s Svelte output cannot be read",
      async (unreadable) => {
        const manifest = {
          schemaVersion: 1 as const,
          files: ["../output/unused.svg", "../output/earlier.svelte"],
        };
        const errorSpy = vi
          .spyOn(console, "error")
          .mockImplementation(() => {});
        vi.mocked(fs.existsSync).mockReturnValue(true);
        vi.mocked(fs.readFileSync).mockImplementation((file) => {
          if (file === `/output/${unreadable}.svelte`)
            throw new Error("unreadable component");
          return "";
        });
        evalTS.mockImplementation(async (fn: string) => {
          if (fn === "fetchExportDocument") return translationDocument();
          if (fn === "getExportManifest") return manifest;
          return fn === "runAi2Svelte"
            ? {
                missingFontFamilies: [],
                errors: [],
                warnings: [],
                outputFiles: ["/output/current.svelte"],
              }
            : true;
        });

        render(RunButton);
        await user.click(
          screen.getByRole("button", { name: /Run AI2SVELTE/i }),
        );
        await vi.runAllTimersAsync();

        expect(get(unusedExportFiles)).toEqual([]);
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(errorSpy).toHaveBeenCalledWith(
          "[ai2svelte] couldn't read exported Svelte files for cleanup review:",
          expect.any(Error),
        );
        errorSpy.mockRestore();
      },
    );

    it("preserves the wave source after a successful export longer than two seconds", async () => {
      let finishExport!: (value: unknown) => void;
      evalTS.mockImplementation((fn: string) => {
        if (fn === "fetchExportDocument") {
          return Promise.resolve(translationDocument());
        }
        if (fn === "setSettingsTransaction")
          return Promise.resolve({ state: "committed" });
        return fn === "runAi2Svelte"
          ? new Promise((resolve) => (finishExport = resolve))
          : Promise.resolve(true);
      });
      render(RunButton);
      const button = screen.getByRole("button");
      await user.click(button);
      await vi.advanceTimersByTimeAsync(3000);
      button.blur();
      expect(get(triggerWave)).toBeNull();
      finishExport({ missingFontFamilies: [], errors: [], warnings: [] });
      await vi.runAllTimersAsync();
      expect(get(triggerWave)).toBe(button);
    });

    it("disables the button while the run is in progress", async () => {
      // Make evalTS hang to observe the in-progress state
      let resolve!: (v: string[]) => void;
      evalTS.mockReturnValueOnce(new Promise<string[]>((r) => (resolve = r)));

      render(RunButton);
      const btn = screen.getByRole("button");
      await user.click(btn);

      // Button is disabled synchronously by the onclick handler before any await
      expect(btn).toBeDisabled();
      expect(btn).toHaveClass("running");

      // Resolve to let the test clean up
      resolve([]);
      await vi.runAllTimersAsync();
    });

    describe("failure and commit policy", () => {
      const toasts = (spy: { mock: { calls: unknown[][] } }): string[] =>
        spy.mock.calls
          .map(
            ([, options]) =>
              (options as { props?: { message?: string } })?.props?.message,
          )
          .filter((message): message is string => !!message);
      const wrote = (name: string) =>
        evalTS.mock.calls.some(([fn]) => fn === name);
      const engine = (over: Record<string, unknown> = {}) => ({
        missingFontFamilies: ["Playfair"],
        errors: [],
        warnings: [],
        rasterJobs: [],
        ...over,
      });
      const host =
        (overrides: Record<string, () => unknown> = {}) =>
        async (fn: string) => {
          if (overrides[fn]) return overrides[fn]();
          if (fn === "fetchExportDocument") return translationDocument();
          if (fn === "getExportManifest") return {};
          if (fn === "setSettingsTransaction")
            return { state: "committed", revision: "rev-2" };
          if (fn === "runAi2Svelte") return engine();
          return true;
        };

      beforeEach(() => {
        vi.mocked(writeFile).mockClear();
        vi.mocked(reconcileWrite).mockClear();
      });

      it.each([
        [
          "engine errors",
          { runAi2Svelte: () => engine({ errors: ["boom"] }) },
          "boom",
        ],
        [
          "an engine exception",
          {
            runAi2Svelte: () => {
              throw new Error("ExtendScript crashed");
            },
          },
          "ExtendScript crashed",
        ],
        [
          "a failed document read before the engine",
          {
            fetchExportDocument: () => {
              throw new Error("host down");
            },
          },
          "host down",
        ],
        [
          "a failure while finishing the image pass",
          {
            runAi2Svelte: () =>
              engine({
                rasterJobs: [
                  { src: "a", dest: "a", format: "png24", quality: 80 },
                ],
              }),
            finishAi2Svelte: () => {
              throw new Error("progress bar failed");
            },
          },
          "progress bar failed",
        ],
      ])(
        "%s: explains the failure, keeps saved metadata and writes nothing",
        async (_name, overrides, reason) => {
          const mountSpy = vi.spyOn(Svelte, "mount");
          const jobSpy = vi
            .spyOn(rasterJobs, "processRasterJobs")
            .mockResolvedValue({
              failed: [],
              converted: 1,
              dropped: 0,
              keptAsPng: 0,
              outputFiles: [],
            });
          evalTS.mockImplementation(host(overrides));
          render(RunButton);
          await user.click(screen.getByRole("button"));
          await vi.runAllTimersAsync();

          const message = toasts(mountSpy).find((m) => m.includes(reason));
          expect(message).toMatch(
            /previously saved ai2svelte settings and styles were kept/,
          );
          expect(message).toMatch(/unsaved draft/);
          expect(message).toMatch(/were not removed/);
          expect(message).not.toMatch(/rolled back|restored|reverted/i);
          expect(wrote("setSettingsTransaction")).toBe(false);
          expect(writeFile).not.toHaveBeenCalled();
          expect(get(triggerWave)).toBeNull();
          jobSpy.mockRestore();
        },
      );

      it("an image pass that throws keeps the saved tuple and shows the shared message", async () => {
        const mountSpy = vi.spyOn(Svelte, "mount");
        const jobSpy = vi
          .spyOn(rasterJobs, "processRasterJobs")
          .mockRejectedValue(new Error("decoder crashed"));
        evalTS.mockImplementation(host());
        render(RunButton);
        await user.click(screen.getByRole("button"));
        await vi.runAllTimersAsync();
        expect(
          toasts(mountSpy).find((m) => m.includes("decoder crashed")),
        ).toMatch(
          /older|previously saved ai2svelte settings and styles were kept/,
        );
        expect(wrote("setSettingsTransaction")).toBe(false);
        expect(writeFile).not.toHaveBeenCalled();
        jobSpy.mockRestore();
      });

      it("an unfinished image job keeps the saved tuple, the draft and the preferences", async () => {
        const mountSpy = vi.spyOn(Svelte, "mount");
        const jobSpy = vi
          .spyOn(rasterJobs, "processRasterJobs")
          .mockResolvedValue({
            failed: [
              { src: "a.png", dest: "a.webp", format: "webp", quality: 80 },
            ],
            converted: 0,
            dropped: 0,
            keptAsPng: 0,
            outputFiles: [],
          } as never);
        evalTS.mockImplementation(host());
        render(RunButton);
        await user.click(screen.getByRole("button"));
        await vi.runAllTimersAsync();
        expect(
          toasts(mountSpy).find((m) =>
            m.includes("image job(s) did not finish"),
          ),
        ).toMatch(/unsaved draft/);
        expect(wrote("setSettingsTransaction")).toBe(false);
        expect(writeFile).not.toHaveBeenCalled();
        expect(get(triggerWave)).toBeNull();
        jobSpy.mockRestore();
      });

      it("warnings and a usable fallback still count as success and commit", async () => {
        const jobSpy = vi
          .spyOn(rasterJobs, "processRasterJobs")
          .mockResolvedValue({
            failed: [],
            converted: 0,
            dropped: 0,
            keptAsPng: 2,
            outputFiles: [],
          });
        evalTS.mockImplementation(
          host({
            runAi2Svelte: () => engine({ warnings: ["font substituted"] }),
          }),
        );
        render(RunButton);
        await user.click(screen.getByRole("button"));
        await vi.runAllTimersAsync();
        expect(wrote("setSettingsTransaction")).toBe(true);
        expect(writeFile).toHaveBeenCalledTimes(1);
        expect(get(triggerWave)).not.toBeNull();
        jobSpy.mockRestore();
      });

      it("does not touch font preferences when the metadata commit fails", async () => {
        const mountSpy = vi.spyOn(Svelte, "mount");
        evalTS.mockImplementation(
          host({
            setSettingsTransaction: () => ({
              state: "unchanged",
              reason: "external edit",
            }),
          }),
        );
        render(RunButton);
        await user.click(screen.getByRole("button"));
        await vi.runAllTimersAsync();
        expect(writeFile).not.toHaveBeenCalled();
        expect(
          toasts(mountSpy).find((m) => m.includes("external edit")),
        ).toMatch(/draft remains/);
        expect(get(triggerWave)).toBeNull();
      });

      it("exports a pending Styles edit instead of the older parsed CSS", async () => {
        settingsDocumentIdentity.set("session-1");
        styles.set(
          await postcss().process(".old { color: blue; }", {
            parser: safeParser,
          }),
        );
        recordStyleDraft("session-1", ".new { color: red; }");
        evalTS.mockImplementation(host());
        render(RunButton);
        await user.click(screen.getByRole("button"));
        await vi.runAllTimersAsync();
        const call = evalTS.mock.calls.find(([fn]) => fn === "runAi2Svelte")!;
        expect(call[1].code.css).toContain(".new");
        expect(call[1].code.css).not.toContain(".old");
        const save = evalTS.mock.calls.find(
          ([fn]) => fn === "setSettingsTransaction",
        )!;
        expect(save[1]["css-settings"].styleText).toContain(".new");
      });

      it("records the commit for its own document when another is active by then", async () => {
        evalTS.mockImplementation(
          host({
            setSettingsTransaction: () => {
              settingsDocumentIdentity.set("session-2");
              return { state: "committed", revision: "rev-2" };
            },
          }),
        );
        render(RunButton);
        await user.click(screen.getByRole("button"));
        await vi.runAllTimersAsync();
        expect(reconcileWrite).toHaveBeenCalledWith(
          expect.objectContaining({ identity: "session-1", revision: "rev-2" }),
        );
        // B stays active and untouched: no reload was forced
        expect(get(settingsDocumentIdentity)).toBe("session-2");
        settingsDocumentIdentity.set("session-1");
      });
    });

    it("shows an error toast when evalTS rejects", async () => {
      // Spy on Svelte's mount so we can verify RunButton called it with the
      // correct Toast component and error message, without relying on whether
      // the imperatively-mounted Toast's onMount fires in the fake-timer context.
      const mountSpy = vi.spyOn(Svelte, "mount");
      evalTS.mockRejectedValueOnce(new Error("ExtendScript crashed"));

      render(RunButton);
      await user.click(screen.getByRole("button"));
      await vi.runAllTimersAsync();

      expect(mountSpy).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({
          props: expect.objectContaining({
            message: expect.stringMatching(
              /ExtendScript crashed[\s\S]*previously saved ai2svelte settings and styles were kept[\s\S]*unsaved draft/,
            ),
          }),
        }),
      );
    });

    it("does not set triggerWave on error", async () => {
      evalTS.mockRejectedValueOnce(new Error("Boom"));

      render(RunButton);
      await user.click(screen.getByRole("button"));
      await vi.runAllTimersAsync();

      expect(get(triggerWave)).toBeNull();
      expect(get(ai2svelteInProgress)).toBe(false);
    });

    it("calls the guarded settings transaction after a successful run", async () => {
      render(RunButton);
      await user.click(screen.getByRole("button"));
      await vi.runAllTimersAsync();
      expect(evalTS).toHaveBeenCalledWith(
        "setSettingsTransaction",
        expect.objectContaining({ "ai-settings": expect.any(Object) }),
        "session-1",
        expect.any(String),
        "/project/map.ai",
      );
    });

    it("does not set triggerWave when the engine reports errors", async () => {
      evalTS.mockImplementation(async (fn: string) => {
        if (fn === "fetchExportDocument") return translationDocument();
        return fn === "runAi2Svelte"
          ? { missingFontFamilies: [], errors: ["x"], warnings: [] }
          : true;
      });
      render(RunButton);
      await user.click(screen.getByRole("button"));
      await vi.runAllTimersAsync();
      expect(get(triggerWave)).toBeNull();
      expect(get(ai2svelteInProgress)).toBe(false);
    });

    it("shows a toast when settings could not be saved", async () => {
      const mountSpy = vi.spyOn(Svelte, "mount");
      evalTS.mockImplementation(async (fn: string) => {
        if (fn === "fetchExportDocument") return translationDocument();
        if (fn === "setSettingsTransaction")
          return { state: "unchanged", reason: "external revision changed" };
        return { missingFontFamilies: [], errors: [], warnings: [] };
      });
      render(RunButton);
      await user.click(screen.getByRole("button"));
      await vi.runAllTimersAsync();
      expect(mountSpy).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({
          props: expect.objectContaining({
            message: expect.stringMatching(/not saved/),
          }),
        }),
      );
    });

    it("preselects present files and deletes only the selected outputs", async () => {
      trackedExportFiles.set([
        "/output/removed.svelte",
        "/output/kept.svg",
        "/output/kept-too.svg",
        "/output/missing.png",
      ]);
      vi.mocked(fs.existsSync).mockImplementation(
        (file) =>
          file === "/output/removed.svelte" ||
          file === "/output/kept.svg" ||
          file === "/output/kept-too.svg",
      );
      vi.mocked(fs.unlinkSync).mockImplementation(() => undefined);

      const { container } = render(RunButton);
      await user.click(
        screen.getByRole("button", { name: "Cleanup exported files" }),
      );
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByText("SVG (2)")).toBeInTheDocument();
      expect(screen.getByText("SVELTE (1)")).toBeInTheDocument();
      const getGroups = () => Array.from(container.querySelectorAll("details"));
      expect(getGroups()).toHaveLength(2);
      expect(getGroups().every((group) => !group.open)).toBe(true);

      const svgToggle = screen.getByRole("checkbox", {
        name: "Select all SVG files",
      }) as HTMLInputElement;
      expect(svgToggle.checked).toBe(true);
      await user.click(svgToggle);
      expect(svgToggle.checked).toBe(false);
      expect(getGroups().every((group) => !group.open)).toBe(true);
      await user.click(svgToggle);
      expect(svgToggle.checked).toBe(true);

      const svgSummary = screen.getByText("SVG (2)");
      await user.click(svgSummary);
      expect(svgSummary.closest("details")?.open).toBe(true);
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      await user.click(
        screen.getByRole("button", { name: "Cleanup exported files" }),
      );
      expect(getGroups().every((group) => !group.open)).toBe(true);
      await user.click(screen.getByText("SVG (2)"));
      expect(screen.getAllByRole("checkbox", { hidden: true })).toHaveLength(6);
      expect(
        screen
          .getAllByRole("checkbox", { hidden: true })
          .every((checkbox) => (checkbox as HTMLInputElement).checked),
      ).toBe(true);

      await user.click(screen.getByLabelText("/output/kept.svg"));
      expect(
        screen
          .getByRole("checkbox", { name: "Select all SVG files" })
          .getAttribute("aria-checked"),
      ).toBe("mixed");
      await user.click(
        screen.getByRole("button", { name: "Delete selected (2)" }),
      );

      expect(fs.unlinkSync).toHaveBeenCalledTimes(2);
      expect(fs.unlinkSync).toHaveBeenCalledWith("/output/removed.svelte");
      expect(fs.unlinkSync).toHaveBeenCalledWith("/output/kept-too.svg");
      expect(get(trackedExportFiles)).toEqual(["/output/kept.svg"]);
      expect(logEvent).toHaveBeenCalledWith(
        "cleanup-exported-files",
        expect.objectContaining({
          selectedFiles: ["/output/removed.svelte", "/output/kept-too.svg"],
          deletedFiles: ["/output/removed.svelte", "/output/kept-too.svg"],
        }),
      );
    });

    it("does not remove files when the cleanup dialog is cancelled", async () => {
      trackedExportFiles.set(["/output/result.svelte"]);
      vi.mocked(fs.existsSync).mockReturnValue(true);

      render(RunButton);
      await user.click(
        screen.getByRole("button", { name: "Cleanup exported files" }),
      );
      await user.click(screen.getByRole("button", { name: "Cancel" }));

      expect(fs.unlinkSync).not.toHaveBeenCalled();
      expect(get(trackedExportFiles)).toEqual(["/output/result.svelte"]);
    });

    it("ignores a second click while the export is pending", async () => {
      let resolve!: (v: unknown) => void;
      evalTS.mockImplementation((fn: string) => {
        if (fn === "fetchExportDocument") {
          return Promise.resolve(translationDocument());
        }
        return fn === "runAi2Svelte"
          ? new Promise((r) => (resolve = r))
          : Promise.resolve(true);
      });
      render(RunButton);
      const btn = screen.getByRole("button");
      await user.click(btn);
      await vi.advanceTimersByTimeAsync(600);
      await user.click(btn);
      await vi.advanceTimersByTimeAsync(600);
      const calls = () =>
        evalTS.mock.calls.filter((c: unknown[]) => c[0] === "runAi2Svelte");
      expect(calls()).toHaveLength(1);
      resolve({ missingFontFamilies: [], errors: [], warnings: [] });
      await vi.runAllTimersAsync();
    });
  });
});
