<script lang="ts">
  import {
    settingsObject,
    settingsDocumentIdentity,
    documentSettingsRevision,
    settingsConflictBlocked,
    stylesString,
    styles,
    ai2svelteInProgress,
    triggerWave,
    updateInProgress,
    alertObject,
    trackedExportFiles,
    trackedExportDocument,
    unusedExportFiles,
    unusedExportDocument,
    flushStyleDraft,
  } from "../../stores";
  import { reconcileWrite } from "../../utils/documentSettings";
  import { evalTS } from "../../../lib/utils/bolt";
  import { fs, path } from "../../../lib/cep/node";
  import { mount } from "svelte";
  import type { Scripts } from "@esTypes/index";
  import {
    isDocumentChangedError,
    isSaveConsentError,
  } from "../../../../shared/documentSettings";

  import { userData } from "../../state.svelte";
  import { saveSettings, tooltipSettings, writeFile } from "../../utils/utils";
  import Toast from "../../Components/Toast.svelte";
  import Dialog from "../../Components/Dialog.svelte";
  import { lastSnapshot, logEvent, withSnapshot } from "../../utils/debugLog";
  import { findMissingStyles } from "../../utils/cssUtils";
  import { processRasterJobs, type RasterJob } from "../../utils/rasterJobs";
  import { withWatchdog } from "../../utils/exportControl";
  import { authorizeOriginalSave } from "../../utils/saveConsent";

  import { version } from "../../../../shared/shared";
  import { tooltip } from "svooltip";
  import {
    canonicalizeTextTranslationStore,
    parseTextTranslationStore,
  } from "../../../../shared/textTranslations";
  import { canonicalizeLanguageTag } from "../../utils/languages";
  import { textPreview } from "../../utils/textPreview.svelte";
  import {
    findUnreferencedAssets,
    mergeExportManifest,
    parseExportManifest,
    pruneExportManifest,
    removeManifestPaths,
    resolveOutputPaths,
  } from "../../utils/exportManifest";
  import type { ExportManifest } from "../../../../shared/exportManifest";

  let {
    refreshSettings = () => {},
    minimal = false,
  }: {
    refreshSettings?: (restoreCache?: boolean) => void | Promise<void>;
    minimal?: boolean;
  } = $props();
  let cleanupDialog = $state<HTMLDialogElement>();
  let cleanupFiles = $state<string[]>([]);
  let selectedCleanupFiles = $state<string[]>([]);
  let cleanupGroupEpoch = $state(0);
  let cleanupKind = $state<"tracked" | "unused">("tracked");
  let cleanupOwner = $state<{ identity: string; path: string } | null>(null);
  let cleanupDecisionLogged = false;
  let cleanupFileGroups = $derived.by(() => {
    const groups: { type: string; files: string[] }[] = [];
    for (const file of cleanupFiles) {
      const type = path.extname(file).slice(1).toUpperCase() || "Other";
      let group = groups.find((candidate) => candidate.type === type);
      if (!group) {
        group = { type, files: [] };
        groups.push(group);
      }
      group.files.push(file);
    }
    return groups.sort((a, b) => a.type.localeCompare(b.type));
  });

  function setCleanupGroupSelection(files: string[], checked: boolean): void {
    const nextSelection = checked
      ? [
          ...selectedCleanupFiles,
          ...files.filter((file) => !selectedCleanupFiles.includes(file)),
        ]
      : selectedCleanupFiles.filter((file) => !files.includes(file));
    selectedCleanupFiles = cleanupFiles.filter((file) =>
      nextSelection.includes(file),
    );
  }

  function delay(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function openCleanupDialog(
    files: string[],
    owner: { identity: string; path: string } | null,
    kind: "tracked" | "unused",
  ) {
    const present = [...new Set(files)].filter((file) => fs.existsSync(file));
    if (kind === "tracked") trackedExportFiles.set(present);
    else unusedExportFiles.set(present);
    if (!present.length) {
      mount(Toast, {
        target: document.body,
        props: {
          message: "No matching export files remain.",
          duration: 3000,
        },
      });
      return;
    }

    cleanupFiles = present;
    selectedCleanupFiles = [...present];
    cleanupKind = kind;
    cleanupOwner = owner;
    cleanupDecisionLogged = false;
    cleanupGroupEpoch++;
    cleanupDialog?.showModal();
  }

  function recordUnusedCleanupDecision(
    decision: "cleanup" | "keep",
    details: {
      selectedFiles?: string[];
      deletedFiles?: string[];
      failedFiles?: string[];
    } = {},
  ) {
    if (cleanupKind !== "unused" || cleanupDecisionLogged) return;
    cleanupDecisionLogged = true;
    logEvent("cleanup-unused-decision", {
      decision,
      files: [...cleanupFiles],
      ...details,
    });
  }

  function handleCleanupDialogClose() {
    recordUnusedCleanupDecision("keep", {
      selectedFiles: [...selectedCleanupFiles],
    });
  }

  async function deleteSelectedFiles() {
    const remaining = cleanupFiles.filter(
      (file) => !selectedCleanupFiles.includes(file),
    );
    let removed = 0;
    const failed: string[] = [];
    const removedPaths: string[] = [];
    const deletedFiles: string[] = [];
    for (const file of selectedCleanupFiles) {
      if (!fs.existsSync(file)) {
        removedPaths.push(file);
        continue;
      }
      try {
        fs.unlinkSync(file);
        removed++;
        removedPaths.push(file);
        deletedFiles.push(file);
      } catch (error) {
        if (fs.existsSync(file)) {
          remaining.push(file);
          failed.push(file);
          console.error(
            "[ai2svelte] couldn't remove export file:",
            file,
            error,
          );
        } else {
          removedPaths.push(file);
        }
      }
    }
    if (cleanupKind === "unused") {
      recordUnusedCleanupDecision("cleanup", {
        selectedFiles: [...selectedCleanupFiles],
        deletedFiles,
        failedFiles: [...failed],
      });
    } else {
      logEvent("cleanup-exported-files", {
        selectedFiles: [...selectedCleanupFiles],
        deletedFiles,
        failedFiles: [...failed],
      });
    }
    if (cleanupKind === "tracked") {
      trackedExportFiles.set([...new Set([...remaining, ...failed])]);
    } else {
      unusedExportFiles.set([...new Set([...remaining, ...failed])]);
    }
    trackedExportFiles.update((files) =>
      files.filter((file) => !removedPaths.includes(file)),
    );
    unusedExportFiles.update((files) =>
      files.filter((file) => !removedPaths.includes(file)),
    );

    let manifestError = "";
    if (removedPaths.length && cleanupOwner) {
      try {
        const document = (await evalTS("fetchTextTranslationDocument")) as
          { identity: string; path: string } | undefined;
        if (
          document?.identity === cleanupOwner.identity &&
          document.path === cleanupOwner.path
        ) {
          const current = parseExportManifest(
            await evalTS("getExportManifest", document.identity),
          );
          if (!current)
            throw new Error("The document cleanup manifest is invalid.");
          const next = removeManifestPaths(
            current,
            removedPaths,
            document.path,
          );
          const saved = await evalTS(
            "setExportManifest",
            document.identity,
            next,
          );
          if (!saved)
            throw new Error("The cleanup manifest could not be saved.");
        } else {
          manifestError =
            " The active document changed, so its cleanup history was not updated.";
        }
      } catch (error) {
        manifestError = " The document cleanup history could not be updated.";
        console.error("[ai2svelte] couldn't update export manifest:", error);
      }
    }
    cleanupDialog?.close();
    mount(Toast, {
      target: document.body,
      props: {
        message: failed.length
          ? `Removed ${removed} file(s); couldn't remove ${failed.length}.${manifestError}`
          : `Removed ${removed} file(s).${manifestError}`,
        duration: 4000,
      },
    });
  }

  // Failed jobs keep their source PNG, so they can be re-run without a
  // full export. ponytail: retry drops `tile` so a clear tile is encoded
  // rather than patched out of the .svelte from a partial density set.
  function showImageRetry(failed: RasterJob[]) {
    $alertObject = {
      flag: true,
      message: `${failed.length} image(s) failed to convert; they were kept as PNG.`,
      action: {
        label: "Retry",
        run: async () => {
          const owner = $trackedExportDocument;
          const latestFiles = [...$trackedExportFiles];
          const { failed: still, outputFiles } = await processRasterJobs(
            failed.map((job) => ({ ...job, tile: null })),
          );
          const presentFiles = [
            ...new Set([...latestFiles, ...outputFiles]),
          ].filter((file) => fs.existsSync(file));
          if ($trackedExportDocument?.identity === owner?.identity) {
            trackedExportFiles.set(presentFiles);
          }
          if (owner && outputFiles.length) {
            try {
              const document = (await evalTS(
                "fetchTextTranslationDocument",
              )) as { identity: string; path: string } | undefined;
              if (
                document?.identity !== owner.identity ||
                document.path !== owner.path
              ) {
                throw new Error(
                  "The active document changed before retry outputs could be recorded.",
                );
              }
              const current = parseExportManifest(
                await evalTS("getExportManifest", document.identity),
              );
              if (!current) {
                throw new Error("The document cleanup manifest is invalid.");
              }
              const next = mergeExportManifest(
                pruneExportManifest(current, document.path, (file) =>
                  fs.existsSync(file),
                ),
                presentFiles,
                document.path,
              );
              const saved = await evalTS(
                "setExportManifest",
                document.identity,
                next,
              );
              if (!saved) {
                throw new Error(
                  "The document cleanup manifest could not be saved.",
                );
              }
            } catch (error) {
              console.error(
                "[ai2svelte] couldn't update export manifest after image retry:",
                error,
              );
              mount(Toast, {
                target: document.body,
                props: {
                  message:
                    "Retried images were processed, but their cleanup history could not be saved to the document.",
                  duration: 4000,
                },
              });
            }
          }
          if (still.length) return showImageRetry(still);
          $alertObject = { flag: false, message: "" };
          mount(Toast, {
            target: document.body,
            props: {
              message: `Converted ${failed.length} image(s).`,
              duration: 3000,
            },
          });
        },
      },
    };
  }

  // true from click until the run ends: covers the delay and the missing-styles
  // gate, before the shared $ai2svelteInProgress store is set.
  let starting = $state(false);

  // Shared by every failure after the export started: engine errors, thrown
  // exceptions and image jobs that did not finish. The output files already
  // written are not rolled back; only the saved metadata is untouched.
  function failureMessage(reason: string) {
    return `Export failed: ${reason}. Your previously saved ai2svelte settings and styles were kept unchanged. The attempted settings and styles remain an unsaved draft in this document so you can correct them and try again. Files already written to the output folder were not removed.`;
  }

  async function reloadBlockedExport() {
    $ai2svelteInProgress = false;
    $alertObject = {
      flag: true,
      message:
        "The document changed or its settings are still loading. Export was not started. Run again once settings finish loading.",
    };
    logEvent("export-blocked", { reason: "document-settings-changed" });
    await refreshSettings(true);
  }

  async function runAi2Svelte(
    event: MouseEvent & { currentTarget: HTMLButtonElement },
  ) {
    if (
      $ai2svelteInProgress ||
      $updateInProgress ||
      $settingsConflictBlocked ||
      starting ||
      textPreview.active ||
      textPreview.busy ||
      textPreview.blocked
    )
      return;
    const expectedSettingsIdentity = $settingsDocumentIdentity;
    const expectedRevision = $documentSettingsRevision;
    if (window.cep && !expectedSettingsIdentity) {
      await reloadBlockedExport();
      return;
    }
    starting = true;
    try {
      await runExport(
        event.currentTarget,
        expectedSettingsIdentity,
        expectedRevision,
      );
    } finally {
      starting = false;
      $ai2svelteInProgress = false; // never leave the other button stuck
    }
  }

  async function runExport(
    source: HTMLButtonElement,
    expectedSettingsIdentity: string,
    expectedRevision: string,
  ) {
    // let disabled state kick in
    await delay(500);

    if (window.cep) {
      if (
        $updateInProgress ||
        $settingsDocumentIdentity !== expectedSettingsIdentity
      ) {
        await reloadBlockedExport();
        return;
      }
      // an edit still waiting to parse belongs in this export
      if (!(await flushStyleDraft(expectedSettingsIdentity))) {
        $alertObject = {
          flag: true,
          message:
            "The CSS in the Styles tab has an error that must be fixed before exporting. Nothing was exported or saved.",
        };
        return;
      }
      if (
        $updateInProgress ||
        $settingsDocumentIdentity !== expectedSettingsIdentity
      ) {
        await reloadBlockedExport();
        return;
      }
      const exportSettings = { ...$settingsObject };
      const exportCSS = $stylesString;
      const exportStyleText = $styles?.root?.toString();
      const exportFonts = { ...userData.fontsConfig };
      // Warn once about styles missing from the local library; a second run
      // with the same missing styles exports them as empty styles.
      const missingStyles = findMissingStyles($styles);
      if (missingStyles.length > 0) {
        const message = `Missing styles in your local library: ${missingStyles.join(", ")}. They'll export as empty styles. Run again to export anyway.`;
        if (!($alertObject.flag && $alertObject.message === message)) {
          $alertObject = { flag: true, message };
          return;
        }
      }
      $alertObject = { flag: false, message: "" };
      trackedExportFiles.set([]);
      trackedExportDocument.set(null);
      unusedExportFiles.set([]);
      unusedExportDocument.set(null);

      let missingFontFamilies = [];
      let result: Awaited<ReturnType<Scripts["runAi2Svelte"]>> | undefined;
      let engineMs = 0;
      let imagesMs = 0;
      let exportDocument: { identity: string; path: string } | null = null;
      let previousManifest: ExportManifest | null = null;
      let nextManifest: ExportManifest | null = null;
      let unusedFiles: string[] = [];
      let images = {
        outputFiles: [] as string[],
        failed: [] as RasterJob[],
        converted: 0,
        dropped: 0,
        keptAsPng: 0,
      };
      $ai2svelteInProgress = true;

      // set show_completion_dialog_box
      // unless set by user
      try {
        // ai2svelte returns missing font families plus the errors and
        // warnings for its completion alert. deferCompletion: it keeps the
        // progress bar open and holds the alert until finishAi2Svelte, so the
        // image pass below shows in the same bar and "done" means done.
        const allowOriginalSave = await authorizeOriginalSave(
          expectedSettingsIdentity,
          "export",
        );
        const exportContext = await withWatchdog(
          withSnapshot(
            async () => {
              const t = Date.now();
              try {
                const translationDocument = await evalTS(
                  "fetchExportDocument",
                  expectedSettingsIdentity,
                );
                if (
                  !translationDocument?.identity ||
                  !translationDocument.path
                ) {
                  throw new Error(
                    "Save the active Illustrator document before exporting.",
                  );
                }
                const document = {
                  identity: translationDocument.identity,
                  path: translationDocument.path,
                };
                trackedExportDocument.set(document);
                let manifest: ExportManifest | null = null;
                try {
                  manifest = parseExportManifest(
                    await evalTS(
                      "getExportManifest",
                      translationDocument.identity,
                    ),
                  );
                  if (!manifest) {
                    console.error(
                      "[ai2svelte] the document export manifest is invalid; cleanup review is disabled for this run.",
                    );
                  }
                } catch (error) {
                  console.error(
                    "[ai2svelte] couldn't read the document export manifest:",
                    error,
                  );
                }
                const textTranslations = canonicalizeTextTranslationStore(
                  parseTextTranslationStore(translationDocument.data),
                  canonicalizeLanguageTag,
                );
                const result = await evalTS(
                  "runAi2Svelte",
                  {
                    settings: {
                      show_completion_dialog_box: true,
                      ...exportSettings,
                    },
                    code: {
                      css: exportCSS,
                      fontsConfig: exportFonts,
                    },
                    deferCompletion: true,
                    textTranslations,
                  },
                  translationDocument.identity,
                  expectedSettingsIdentity,
                  allowOriginalSave,
                  expectedRevision,
                );
                return { result, document, manifest };
              } finally {
                engineMs = Date.now() - t;
              }
            },
            expectedSettingsIdentity,
            allowOriginalSave,
            expectedRevision,
          ),
        );
        result = exportContext.result;
        exportDocument = exportContext.document;
        previousManifest = exportContext.manifest;
        missingFontFamilies = result?.missingFontFamilies ?? [];
        const imagesStart = Date.now();
        try {
          images = await processRasterJobs(
            result?.rasterJobs ?? [],
            (done, total, title) =>
              evalTS("updateExportProgress", done, total, title),
          );
        } finally {
          imagesMs = Date.now() - imagesStart; // before the completion alert
          await evalTS("finishAi2Svelte", {
            converted: images.converted,
            dropped: images.dropped,
            failed: images.failed.length,
            keptAsPng: images.keptAsPng,
          });
        }
        const outputFiles = [
          ...new Set([...(result?.outputFiles ?? []), ...images.outputFiles]),
        ].filter((file) => fs.existsSync(file));
        trackedExportFiles.set(outputFiles);
        if (images.failed.length) showImageRetry(images.failed);
        if (exportDocument && previousManifest) {
          const presentManifest = pruneExportManifest(
            previousManifest,
            exportDocument.path,
            (file) => fs.existsSync(file),
          );
          const previousFiles = resolveOutputPaths(
            presentManifest.files,
            exportDocument.path,
          );
          nextManifest = mergeExportManifest(
            presentManifest,
            outputFiles,
            exportDocument.path,
          );
          trackedExportFiles.set(
            resolveOutputPaths(nextManifest.files, exportDocument.path).filter(
              (file) => fs.existsSync(file),
            ),
          );
          const svelteFiles = (result?.outputFiles ?? []).filter((file) =>
            file.toLowerCase().endsWith(".svelte"),
          );
          if (!result?.errors?.length && svelteFiles.length) {
            try {
              // Earlier batch outputs may still use assets the latest run doesn't.
              const svelteContents = resolveOutputPaths(
                nextManifest.files,
                exportDocument.path,
              )
                .filter((file) => file.toLowerCase().endsWith(".svelte"))
                .map((file) => fs.readFileSync(file, "utf8"));
              unusedFiles = findUnreferencedAssets(
                previousFiles,
                svelteContents,
              );
              unusedExportFiles.set(unusedFiles);
              unusedExportDocument.set(exportDocument);
            } catch (error) {
              console.error(
                "[ai2svelte] couldn't read exported Svelte files for cleanup review:",
                error,
              );
            }
          }
        }
        const doc = lastSnapshot();
        logEvent("export-result", {
          summary: {
            ok: !result?.errors?.length,
            doc: doc?.name,
            artboards: doc?.artboards,
            layers: doc?.layers,
            ms: { engine: engineMs, images: imagesMs },
            images: {
              jobs: result?.rasterJobs?.length ?? 0,
              converted: images.converted,
              dropped: images.dropped,
              failed: images.failed.length,
              keptAsPng: images.keptAsPng,
            },
            errors: result?.errors?.length ?? 0,
            warnings: result?.warnings?.length ?? 0,
            missingFonts: missingFontFamilies.length,
          },
          errors: result?.errors,
          warnings: result?.warnings,
          missingFontFamilies,
        });
        if (result?.errors?.length) {
          logEvent("engine-error", {
            errors: result.errors,
            warnings: result.warnings,
          });
        }
      } catch (error) {
        if (isDocumentChangedError(error)) {
          console.warn("[ai2svelte] blocked stale-document export:", error);
          await reloadBlockedExport();
          return;
        }
        if (isSaveConsentError(error)) {
          mount(Toast, {
            target: document.body,
            props: {
              message:
                error instanceof Error ? error.message : "Export canceled.",
              duration: 5000,
            },
          });
          return;
        }
        const doc = lastSnapshot();
        logEvent("export-result", {
          summary: {
            ok: false,
            doc: doc?.name,
            artboards: doc?.artboards,
            layers: doc?.layers,
            ms: { engine: engineMs, images: imagesMs },
            error: error instanceof Error ? error.message : String(error),
          },
        });
        console.error("[ai2svelte] runAi2Svelte failed:", error);
        mount(Toast, {
          target: document.body,
          props: {
            message: failureMessage(
              error instanceof Error ? error.message : String(error),
            ),
            duration: 7000,
          },
        });
        $ai2svelteInProgress = false;
        return;
      }

      const ok =
        !!result && !result.errors?.length && images.failed.length === 0;
      if (!ok) {
        const reason =
          result?.errors?.join("; ") ||
          (images.failed.length
            ? `${images.failed.length} image job(s) did not finish`
            : "the export did not produce a usable result");
        mount(Toast, {
          target: document.body,
          props: {
            message: failureMessage(reason),
            duration: 7000,
          },
        });
        return;
      }

      const saved = await saveSettings(
        exportSettings,
        {
          styleText: exportStyleText,
        },
        version,
        expectedSettingsIdentity,
        expectedRevision,
        exportDocument?.path,
        nextManifest,
      );
      if (saved.state !== "committed") {
        mount(Toast, {
          target: document.body,
          props: {
            message:
              saved.state === "unchanged"
                ? `Export completed, but settings were not saved: ${saved.reason ?? "the saved settings changed externally"}. Your draft remains available.`
                : `Export completed, but metadata state is unknown: ${saved.reason ?? "the write could not be verified"}. Inspect the document before retrying.`,
            duration: 7000,
          },
        });
        if (saved.state === "unchanged") await refreshSettings(true);
        return;
      }

      if (missingFontFamilies.length > 0) {
        missingFontFamilies.forEach((family: string) => {
          userData.fontsConfig[family] = "";
        });
        // update user settings file with missing font families
        writeFile("user-settings.json", userData);
      }

      // Record the write for the document that owns it; whichever document is
      // active now, or edits made during the export, are left alone.
      if (
        !(await reconcileWrite({
          identity: expectedSettingsIdentity,
          revision: saved.revision,
          previousRevision: expectedRevision,
          settings: exportSettings,
          styleText: exportStyleText ?? "",
        }))
      ) {
        await refreshSettings(true);
      }

      if (unusedFiles.length && exportDocument) {
        openCleanupDialog(unusedFiles, exportDocument, "unused");
      }
      if (ok) $triggerWave = source;
      $ai2svelteInProgress = false;
    } else {
      $triggerWave = source;
    }
  }
</script>

<button
  class="cta-button"
  class:minimal
  data-wave-type={minimal ? "center" : undefined}
  class:running={$ai2svelteInProgress || starting}
  disabled={$updateInProgress ||
    $settingsConflictBlocked ||
    $ai2svelteInProgress ||
    starting ||
    textPreview.active ||
    textPreview.busy ||
    textPreview.blocked}
  onclick={runAi2Svelte}
  use:tooltip={{
    ...tooltipSettings,
    content: "Run ai2svelte with current settings",
  }}>{$ai2svelteInProgress || starting ? "Running..." : "Run AI2SVELTE"}</button
>
{#if !minimal && $trackedExportFiles.length}
  <button
    class="cleanup-button secondary-cta"
    disabled={!$trackedExportFiles.length ||
      $updateInProgress ||
      $ai2svelteInProgress ||
      starting ||
      textPreview.active ||
      textPreview.busy ||
      textPreview.blocked}
    onclick={() =>
      openCleanupDialog($trackedExportFiles, $trackedExportDocument, "tracked")}
    use:tooltip={{
      ...tooltipSettings,
      content:
        "Choose any exported files to delete, including files still in use",
    }}>Cleanup exported files</button
  >
{/if}
<Dialog
  title={cleanupKind === "unused"
    ? "Clean up unused files"
    : "Cleanup exported files"}
  titleId={`cleanup-export-title-${minimal ? "minimal" : "home"}`}
  bind:element={cleanupDialog}
  onclose={handleCleanupDialogClose}
>
  <p class="cleanup-warning">
    {#if cleanupKind === "unused"}
      These files are from earlier exports and aren't used in the latest output.
    {:else}
      Some files may still be used by your exported graphic. This cannot be
      undone.
    {/if}
  </p>
  <label class="cleanup-select-all">
    <input
      type="checkbox"
      checked={selectedCleanupFiles.length === cleanupFiles.length}
      onchange={(event) => {
        selectedCleanupFiles = event.currentTarget.checked
          ? [...cleanupFiles]
          : [];
      }}
    />
    Select all ({cleanupFiles.length})
  </label>
  {#if cleanupKind === "tracked"}
    <div class="cleanup-file-groups">
      {#key cleanupGroupEpoch}
        {#each cleanupFileGroups as group (group.type)}
          <div class="cleanup-file-group">
            <input
              class="cleanup-file-group-toggle"
              type="checkbox"
              aria-label={`Select all ${group.type} files`}
              checked={group.files.every((file) =>
                selectedCleanupFiles.includes(file),
              )}
              aria-checked={group.files.every((file) =>
                selectedCleanupFiles.includes(file),
              )
                ? "true"
                : group.files.some((file) =>
                      selectedCleanupFiles.includes(file),
                    )
                  ? "mixed"
                  : "false"}
              onchange={(event) =>
                setCleanupGroupSelection(
                  group.files,
                  event.currentTarget.checked,
                )}
            />
            <details>
              <summary>{group.type} ({group.files.length})</summary>
              <ul class="cleanup-file-list cleanup-file-group-list">
                {#each group.files as file (file)}
                  <li>
                    <label>
                      <input
                        type="checkbox"
                        bind:group={selectedCleanupFiles}
                        value={file}
                      />
                      <code>{file}</code>
                    </label>
                  </li>
                {/each}
              </ul>
            </details>
          </div>
        {/each}
      {/key}
    </div>
  {:else}
    <ul class="cleanup-file-list">
      {#each cleanupFiles as file (file)}
        <li>
          <label>
            <input
              type="checkbox"
              bind:group={selectedCleanupFiles}
              value={file}
            />
            <code>{file}</code>
          </label>
        </li>
      {/each}
    </ul>
  {/if}
  {#snippet actions()}
    <button
      class="dialog-button"
      type="button"
      onclick={() => cleanupDialog?.close()}>Cancel</button
    >
    <button
      class="dialog-button primary"
      type="button"
      disabled={!selectedCleanupFiles.length}
      onclick={deleteSelectedFiles}
      >Delete selected ({selectedCleanupFiles.length})</button
    >
  {/snippet}
</Dialog>

<style lang="scss">
  @use "../../styles/variables.scss" as *;

  .cta-button {
    cursor: pointer;
    padding: 1rem;
    color: var(--color-on-accent, var(--color-white));
    background-color: var(--color-accent-fill, var(--color-accent-primary));
    border: 1px solid
      var(--color-accent-fill-border, var(--color-accent-primary));
    border-radius: var(--radius-sm);
    font-size: var(--font-size-s);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.2rem;
    margin-bottom: 1rem;
    @include animation-default;
  }

  .cta-button:hover:not(:disabled) {
    filter: brightness(1.1);
  }

  .cta-button:disabled {
    cursor: not-allowed;
    opacity: 0.5;
    color: var(--color-on-accent, var(--color-white));
    background: var(--color-accent-fill, var(--color-accent-primary));
  }

  .cta-button:disabled.running {
    $primary-clr: var(--color-accent-primary);
    $secondary-clr: rgba(0, 0, 0, 0.25);
    color: var(--color-on-accent, var(--color-white));
    background:
      repeating-linear-gradient(
        -45deg,
        $primary-clr,
        $primary-clr 8px,
        $secondary-clr 8px,
        $secondary-clr 16px
      ),
      $primary-clr;
    background-size: 200% 200%;
    animation: flicker 4s linear infinite;
  }

  .cleanup-button {
    cursor: pointer;
    padding: 0.75rem 1rem;
    color: var(--color-text-secondary);
    background: transparent;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-s);
    margin-bottom: 1rem;
  }

  .cleanup-button:hover:not(:disabled) {
    color: var(--color-on-accent, var(--color-white));
    background-color: var(--color-accent-fill, var(--color-accent-primary));
    border-color: var(--color-accent-fill-border, var(--color-accent-primary));
  }

  .cleanup-button:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }

  .cleanup-button.secondary-cta {
    padding: 1rem;
    color: var(--color-text);
    background-color: var(--color-primary);
    border: unset;
    box-shadow: var(--shadow-surface);
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: 0.2rem;
    @include animation-default;
  }

  .cleanup-button.secondary-cta:hover:not(:disabled) {
    background-color: var(--color-surface-hover);
    box-shadow: var(--shadow-surface-hover);
    color: var(--color-text);
  }

  .cleanup-warning {
    margin: 0 0 var(--space-m);
  }

  .cleanup-select-all,
  .cleanup-file-list label {
    justify-content: space-between;
    align-items: center;
    display: flex;
    gap: var(--space-s);
  }

  .cleanup-select-all {
    justify-content: space-between;
    align-items: center;
    padding-bottom: var(--space-s);
    border-bottom: 1px solid var(--color-border);
  }

  .cleanup-select-all input {
    order: 1;
    margin: 0 0 0 auto;
  }

  .cleanup-file-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-s);
    max-height: 45vh;
    overflow: auto;
    margin: var(--space-s) 0 0;
    padding: 0;
    list-style: none;
  }

  .cleanup-file-groups {
    display: flex;
    flex-direction: column;
    gap: var(--space-s);
    max-height: 45vh;
    overflow: auto;
    margin-top: var(--space-s);
  }

  .cleanup-file-group {
    position: relative;
    border-bottom: 1px solid var(--color-border);
  }

  .cleanup-file-group summary {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: var(--space-s) 2rem var(--space-s) 0;
    background: var(--color-secondary);
    color: var(--color-text-secondary);
    cursor: pointer;
    font-weight: 600;
  }

  .cleanup-file-group-toggle {
    position: absolute;
    top: var(--space-s);
    right: 0;
    z-index: 2;
    margin: 0;
  }

  .cleanup-file-group-list {
    max-height: none;
    overflow: visible;
    margin-top: 0;
  }

  .cleanup-file-list input,
  .cleanup-select-all input,
  .cleanup-file-group-toggle {
    flex: 0 0 auto;
    accent-color: var(--color-accent-primary);
  }

  .cleanup-file-list label input {
    order: 1;
    margin: 0 0 0 auto;
  }

  .cleanup-file-list code {
    overflow-wrap: anywhere;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--font-size-sm);
  }

  @keyframes flicker {
    0% {
      background-position: 0% 0%;
    }
    100% {
      background-position: 100% 100%;
    }
  }

  .minimal {
    cursor: pointer;
    font-weight: 700;
    font-size: var(--font-size-base);
    text-transform: uppercase;
    padding: var(--space-xs) var(--space-s);
    /* concentric with the navbar (radius-lg minus its 4px padding) */
    border-radius: calc(var(--radius-lg) - 4px);
    white-space: nowrap;
    margin: 0;
    letter-spacing: 0;
  }
</style>
