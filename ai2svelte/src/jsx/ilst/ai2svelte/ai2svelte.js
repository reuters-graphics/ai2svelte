// ai2html is a script for Adobe Illustrator that converts your Illustrator document into html and css.
// Copyright (c) 2011-2018 The New York Times Company
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this library except in compliance with the License.
// You may obtain a copy of the License at

// http://www.apache.org/licenses/LICENSE-2.0

// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// =====================================
// How to install ai2html
// =====================================

// - Move the ai2html.js file into the Illustrator folder where scripts are located.
// - For example, on Mac OS X running Adobe Illustrator CC 2014, the path would be: // Adobe Illustrator CC 2014/Presets/en_US/Scripts/ai2html.jsx

// =====================================
// How to use ai2html
// =====================================

// - Create your Illustrator artwork.
// - Size the artboard to the dimensions that you want the div to appear on the web page.
// - Make sure your Document Color Mode is set to RGB.
// - Use Arial or Georgia unless you have added your own fonts to the fonts array in the script.
// - Run the script by choosing: File > Scripts > ai2html
// - Go to the folder containing your Illustrator file. Inside will be a folder called ai2html-output.
// - Open the html files in your browser to preview your output.

// These are base settings used in the script
import { defaultSettings, placeholderSettings } from "./settings";
import { LAZY_SCRIPT } from "./lazyScript";
import { createProgressWindow } from "../progressWindow";
import {
  getDocumentFrameGroupSignatures,
  getTextFrameBaseStyleKey,
  getTextFrameTranslationMatchKey,
  getTextFrameStyleRuns,
} from "../fetchSelectors";
import {
  isSupportedLanguageTagShape,
  translationLanguageResolverSource,
} from "../../../shared/textTranslations";

import {
  caps,
  align,
  blendModes,
  cssTextStyleProperties,
  cssPrecision,
} from "./cssStyles";

import {
  testBoundsIntersection,
  shiftBounds,
  getRasterTileBounds,
  clearMatrixShift,
  folderExists,
  deleteFile,
  parseDataAttributes,
  readFile,
  saveTextFile,
} from "./aiUtils";

import {
  forEach,
  map,
  filter,
  indexOf,
  find,
  contains,
  some,
  extend,
  objectDiff,
  arraySubtract,
  toArray,
  firstBy,
  trim,
  stringToLines,
  zeroPad,
  truncateString,
  makeKeyword,
  encodeHtmlEntities,
  escapeBraces,
  escapeSvelteText,
  cleanHtmlText,
  straightenCurlyQuotesInsideAngleBrackets,
  straightenCurlyQuotes,
  findHtmlTag,
  addEnclosingTag,
  stripTag,
  roundTo,
  getDateTimeStamp,
  formatCssRule,
  getCssColor,
  testSimilarBounds,
  applyTemplate,
  pathJoin,
  pathSplit,
} from "./utils";

// An export run from the panel (deferCompletion) returns before its images are
// post-processed (webp encoding, empty tiles, alpha). It leaves the progress bar
// open and parks the completion alert here; the panel reports image progress
// with exportProgress and closes it with finishExport. The panel's ExtendScript
// engine is persistent, so this survives between evalTS calls.
var pendingExport = null;

export function exportProgress(done, total, title) {
  if (pendingExport) pendingExport.progress(done, total, title);
}

// summary: {converted, dropped, failed, keptAsPng} counts from the panel's image pass
export function finishExport(summary) {
  var p = pendingExport;
  pendingExport = null;
  if (p) p.finish(summary || {});
}

export function main(settingsArg) {
  // Enclosing scripts in a named function (and not an anonymous, self-executing
  // function) has been recommended as a way to minimise intermittent "MRAP" errors.
  // (This advice may be superstitious, need more evidence to decide.)
  // See (for example) https://forums.adobe.com/thread/1810764 and
  // http://wwwimages.adobe.com/content/dam/Adobe/en/devnet/pdf/illustrator/scripting/Readme.txt

  // How to update the version number:
  // - Increment middle digit for new functionality or breaking changes
  //      or increment final digit for simple bug fixes or other minor changes.
  // - Update the version number in package.json
  // - Add an entry to CHANGELOG.md
  // - Run 'npm publish' to create a new GitHub release
  const scriptVersion = "1.0.10";

  // ================================
  // Global variable declarations
  // ================================
  // This can be overridden by settings
  var nameSpace = "g-";

  // vars to hold warnings and informational messages at the end
  let feedback = [];
  let warnings = [];
  let errors = [];
  let oneTimeWarnings = [];
  let startTime = +new Date();
  // Time limit. ExtendScript is single-threaded and can't be interrupted from
  // outside, so the export polls checkAbort() at every progress update
  // (artboard, layer, tile) and stops once it has run past the limit.
  const DEFAULT_TIMEOUT_SECONDS = 10 * 60;
  let timeoutMs = DEFAULT_TIMEOUT_SECONDS * 1000;
  let abortArmed = false; // only while main() runs; not during the panel's image pass
  // Illustrator's own modal dialogs (e.g. a Save prompt for a temp document)
  // block ExtendScript for good and can sit hidden behind other windows. While
  // the export runs they're suppressed, so they become errors instead of a hang.
  // The user's setting is restored before the completion alert.
  let prevInteractionLevel = null;

  let textFramesToUnhide = [];
  // visible copies of point text, converted to area text and removed on restore
  let tempTextFrames = [];
  let objectsToRelock = [];
  let layersToRestoreVisibility = [];

  let docSettings;
  let textBlockData;
  let doc, docPath, docSlug, docIsSaved;
  let progressBar;
  let JSON;
  let fontsConfig;
  let missingFontFamilies = [];
  // raster files the panel post-processes: encodes webp (ExtendScript can't),
  // drops fully transparent tiles, strips alpha from opaque png24s
  let rasterJobs = [];
  let outputFiles = [];
  let priorityFetches = [];
  let taggedTextLayers = {
    text: {},
    htext: {},
  };
  let textTranslationStore;
  let textTranslationsEnabled = false;
  let sourceLanguage = "en";
  let translationRuntimePrefix = "__a2sTranslation";
  let frameGroupSignatures = {};
  let usedTranslationMessages = {};
  let translationStyleMaps = [];
  let usesPlainTextSnippet = false;
  let usesStyledTextSnippet = false;
  let imgVars = {};
  let hasChunkedImages = false; // emit the tile CSS rule only when needed
  let hasLazyImages = false; // emit the lazy attachment only when needed

  initJSON();

  // Simple interface to help find performance bottlenecks. Usage:
  // T.start('<label>');
  // ...
  // T.stop('<label>'); // prints a message in the final popup window
  //
  var T = {
    times: {},
    start: function (key) {
      if (key in T.times) return;
      T.times[key] = +new Date();
    },
    stop: function (key) {
      var startTime = T.times[key];
      var elapsed = roundTo((+new Date() - startTime) / 1000, 1);
      delete T.times[key];
      message(key + " - " + elapsed + "s");
    },
  };

  // If running in Node.js, export functions for testing and exit
  if (runningInNode()) {
    exportFunctionsForTesting();
    return;
  }

  try {
    if (!isTestedIllustratorVersion(app.version)) {
      warn("ai2svelte has not been tested on this version of Illustrator.");
    }
    if (!app.documents.length) {
      error("No documents are open");
    }

    if (!String(app.activeDocument.fullName)) {
      error(
        "ai2svelte is unable to run because Illustrator is confused by this document's file path." +
          " Does the path contain any forward slashes or other unusual characters?",
      );
    }
    if (!String(app.activeDocument.path)) {
      error(
        "You need to save your Illustrator file before running this script",
      );
    }
    if (app.activeDocument.documentColorSpace != DocumentColorSpace.RGB) {
      error(
        'You should change the document color mode to "RGB" before running ai2svelte (File>Document Color Mode>RGB Color).',
      );
    }
    if (app.activeDocument.activeLayer.name == "Isolation Mode") {
      error(
        "ai2svelte is unable to run because the document is in Isolation Mode.",
      );
    }
    if (
      app.activeDocument.activeLayer.name == "<Opacity Mask>" &&
      app.activeDocument.layers.length == 1
    ) {
      // TODO: find a better way to detect this condition (mask can be renamed)
      error(
        "ai2svelte is unable to run because you are editing an Opacity Mask.",
      );
    }

    // initialize script settings
    doc = app.activeDocument;
    docPath = doc.path + "/";
    docIsSaved = doc.saved;

    textBlockData = initSettings(settingsArg);

    docSettings = initDocumentSettings(textBlockData.settings);
    docSlug =
      docSettings.project_name || makeDocumentSlug(getRawDocumentName());
    nameSpace = docSettings.namespace || nameSpace;
    textTranslationStore =
      settingsArg.textTranslations || defaultTextTranslationStore();
    validateTextTranslationStore(textTranslationStore);
    sourceLanguage =
      typeof textTranslationStore.sourceLanguage == "string"
        ? textTranslationStore.sourceLanguage
        : "en";
    textTranslationsEnabled =
      isTrue(docSettings.include_translations) &&
      textTranslationStore.schemaVersion == 1 &&
      textTranslationStore.languages &&
      textTranslationStore.languages.length > 1;
    if (textTranslationsEnabled) {
      try {
        frameGroupSignatures = getDocumentFrameGroupSignatures();
      } catch (signatureError) {
        warnOnce(
          "Text translations were skipped because some source text styles could not be identified safely.",
          "translation-signature-error",
        );
        textTranslationsEnabled = false;
        frameGroupSignatures = {};
      }
    }

    finishExport({}); // an earlier run whose panel step never finished
    if (Number(settingsArg.timeoutSeconds) > 0) {
      timeoutMs = Number(settingsArg.timeoutSeconds) * 1000;
    }
    startTime = +new Date();
    abortArmed = true;
    prevInteractionLevel = app.userInteractionLevel;
    app.userInteractionLevel = UserInteractionLevel.DONTDISPLAYALERTS;
    progressBar = new ProgressBar({
      name: "ai2svelte progress",
      steps: calcProgressBarSteps(),
    });
    validateArtboardNames(docSettings); // warn about duplicate artboard names

    var { isWild, projectNameTemplate, start, end } =
      checkForWildcardExports(docSettings);

    if (isWild) {
      // wildcard exports
      var numberCheck = /\D*(\d+)$/;
      // remember visibility so restoreDocumentState can put it back
      forEach(doc.layers, function (layer) {
        var m = getLayerName(layer).match(numberCheck);
        if (m) {
          var n = parseInt(m[1]);
          if (n >= start && n <= end) {
            layersToRestoreVisibility.push({
              layer: layer,
              visible: layer.visible,
            });
          }
        }
      });
      for (var i = start; i <= end; i++) {
        docSlug = projectNameTemplate.replace("*", i);
        docSettings.project_name = docSlug;
        // hide layers ending with other numbers
        // unhide layer ending with current number
        forEach(doc.layers, function (layer) {
          // strip tags (e.g. "test1:png" -> "test1") before reading the number
          var layerMatch = getLayerName(layer).match(numberCheck);
          if (layerMatch) {
            var layerNumber = parseInt(layerMatch[1]);
            if (layerNumber == i) {
              layer.visible = true;
            } else if (layerNumber >= start && layerNumber <= end) {
              // only take [start..end] into account
              layer.visible = false;
            }
          }
        });
        renderDocument(docSettings, textBlockData.code);
      }
    } else {
      // normal single file export
      // textBlockData.code can be an Object of various langs (html, css, js) to be added to the final output
      renderDocument(docSettings, textBlockData.code);
    }
  } catch (e) {
    errors.push(formatError(e));
  }

  abortArmed = false;
  if (prevInteractionLevel !== null) {
    app.userInteractionLevel = prevInteractionLevel;
  }
  restoreDocumentState();

  // ==========================================
  // Save the AI document (if needed)
  // ==========================================

  if (docIsSaved) {
    // If document was originally in a saved state, reset the document's
    // saved flag (the document goes to unsaved state during the script,
    // because of unlocking / relocking of objects
    doc.saved = true;
  } else if (errors.length === 0) {
    var saveOptions = new IllustratorSaveOptions();
    saveOptions.pdfCompatible = false;
    doc.saveAs(new File(docPath + doc.name), saveOptions);
    // doc.save(); // why not do this? (why set pdfCompatible = false?)
    message("Your Illustrator file was saved.");
  }

  doc.selection = null;

  // =========================================================
  // Show alert box, optionally prompt to generate promo image
  // =========================================================
  var deferred = false;
  if (settingsArg.deferCompletion) {
    if (rasterJobs.length > 0) deferred = true;
  }
  if (deferred) {
    if (progressBar) progressBar.setTitle("Processing images...");
    pendingExport = {
      progress: function (done, total, title) {
        if (!progressBar) return;
        progressBar.setTitle(title);
        progressBar.setProgress(done / total);
      },
      finish: completeExport,
    };
  } else {
    completeExport({});
  }

  return {
    missingFontFamilies: missingFontFamilies,
    rasterJobs: rasterJobs,
    outputFiles: outputFiles,
    errors: errors,
    warnings: warnings,
    feedback: feedback,
  };

  function defaultTextTranslationStore() {
    return {
      schemaVersion: 1,
      sourceLanguage: "en",
      languages: ["en"],
      nextMessageId: 1,
      messages: [],
    };
  }

  function isSupportedLanguageTag(tag) {
    return isSupportedLanguageTagShape(tag);
  }

  function validateTextTranslationStore(store) {
    if (
      !store ||
      store.schemaVersion !== 1 ||
      !isSupportedLanguageTag(store.sourceLanguage) ||
      !store.languages ||
      Object.prototype.toString.call(store.languages) != "[object Array]" ||
      !store.languages.length ||
      !store.messages ||
      Object.prototype.toString.call(store.messages) != "[object Array]" ||
      typeof store.nextMessageId != "number" ||
      store.nextMessageId < 1 ||
      Math.floor(store.nextMessageId) != store.nextMessageId
    ) {
      error("The document text translations data is malformed or unsupported.");
    }

    var languages = {};
    for (var i = 0; i < store.languages.length; i++) {
      var language = store.languages[i];
      if (!isSupportedLanguageTag(language) || languages["$" + language]) {
        error("The document text translations contain an invalid language.");
      }
      languages["$" + language] = true;
    }
    if (!languages["$" + store.sourceLanguage]) {
      error("The source language is not configured in document translations.");
    }

    var ids = {};
    var signatures = {};
    var maxMessageNumber = 0;
    for (
      var messageIndex = 0;
      messageIndex < store.messages.length;
      messageIndex++
    ) {
      var message = store.messages[messageIndex];
      if (
        !message ||
        typeof message.id != "string" ||
        !/^m[1-9]\d*$/.test(message.id) ||
        ids["$" + message.id] ||
        typeof message.signature != "string" ||
        !message.signature ||
        signatures["$" + message.signature] ||
        typeof message.sourceText != "string" ||
        !message.styleKeys ||
        !message.translations ||
        Object.prototype.toString.call(message.translations) !=
          "[object Object]"
      ) {
        error("The document text translations contain a malformed message.");
      }
      ids["$" + message.id] = true;
      signatures["$" + message.signature] = true;
      maxMessageNumber = Math.max(
        maxMessageNumber,
        Number(message.id.slice(1)),
      );

      var styleKeys = {};
      if (
        Object.prototype.toString.call(message.styleKeys) != "[object Array]"
      ) {
        error("The document text translations contain invalid style keys.");
      }
      for (
        var styleIndex = 0;
        styleIndex < message.styleKeys.length;
        styleIndex++
      ) {
        var styleKey = message.styleKeys[styleIndex];
        if (
          typeof styleKey != "string" ||
          !styleKey ||
          styleKeys["$" + styleKey]
        ) {
          error("The document text translations contain an invalid style key.");
        }
        styleKeys["$" + styleKey] = true;
      }

      for (var targetLanguage in message.translations) {
        if (
          !Object.prototype.hasOwnProperty.call(
            message.translations,
            targetLanguage,
          )
        )
          continue;
        if (!languages["$" + targetLanguage]) {
          error("The document text translations contain an unknown language.");
        }
        var segments = message.translations[targetLanguage];
        if (
          !segments ||
          Object.prototype.toString.call(segments) != "[object Array]"
        ) {
          error("The document text translations contain malformed segments.");
        }
        for (
          var segmentIndex = 0;
          segmentIndex < segments.length;
          segmentIndex++
        ) {
          var segment = segments[segmentIndex];
          if (!segment) {
            error(
              "The document text translations contain an unsupported style mark.",
            );
          }
          if (typeof segment.text != "string") {
            error(
              "The document text translations contain an unsupported style mark.",
            );
          }
          if (segment.styleKey !== null) {
            if (
              typeof segment.styleKey != "string" ||
              !styleKeys["$" + segment.styleKey]
            ) {
              error(
                "The document text translations contain an unsupported style mark.",
              );
            }
          }
        }
        if (store.nextMessageId <= maxMessageNumber) {
          error(
            "The document text translations contain non-monotonic message IDs.",
          );
        }
      }
    }
  }

  function containsPrefix(values, prefix) {
    for (var i = 0; i < values.length; i++) {
      if (String(values[i]).indexOf(prefix) === 0) return true;
    }
    return false;
  }

  function translationRuntimeName(suffix) {
    return translationRuntimePrefix + suffix;
  }

  function hasSavedTranslations(message) {
    if (!message || !message.translations) return false;
    for (var i = 0; i < textTranslationStore.languages.length; i++) {
      var language = textTranslationStore.languages[i];
      if (language === sourceLanguage) continue;
      if (
        message.translations[language] &&
        message.translations[language].length > 0
      ) {
        return true;
      }
    }
    return false;
  }

  function translationUsesStyleKey(message, styleKey) {
    for (var language in message.translations) {
      if (
        !Object.prototype.hasOwnProperty.call(message.translations, language) ||
        language === sourceLanguage
      ) {
        continue;
      }
      var segments = message.translations[language];
      for (var i = 0; i < segments.length; i++) {
        if (segments[i].styleKey === styleKey) return true;
      }
    }
    return false;
  }

  function warnSkippedArtboardTranslations(ab, masks, settings, reason) {
    if (!textTranslationsEnabled) return;
    var frames = getTextFramesByArtboard(ab, masks, settings);
    var availableStyleKeys = getTranslationStyleKeysForFrames(frames);
    for (var i = 0; i < frames.length; i++) {
      var message = translationMessageForFrame(frames[i], availableStyleKeys);
      if (message) {
        warnOnce(reason, "skipped-translation-" + message.id);
      }
    }
  }

  function getTranslationStyleKeysForFrames(frames) {
    var styleKeys = { $__base__: true };
    for (var i = 0; i < frames.length; i++) {
      var styleRuns = getTextFrameStyleRuns(frames[i]);
      for (var styleIndex = 0; styleIndex < styleRuns.length; styleIndex++) {
        styleKeys["$" + (styleRuns[styleIndex].styleKey || "__base__")] = true;
      }
      styleKeys["$" + getTextFrameBaseStyleKey(frames[i])] = true;
    }
    return styleKeys;
  }

  function translationMessageForFrame(frame, availableStyleKeys) {
    if (!textTranslationsEnabled) return null;
    var frameSignature, groupSignature, messages, message;
    try {
      frameSignature = getTextFrameTranslationMatchKey(frame);
    } catch (e) {
      return null;
    }

    groupSignature = frameGroupSignatures[frameSignature];
    if (!groupSignature) return null;
    messages = textTranslationStore.messages || [];
    for (var i = 0; i < messages.length; i++) {
      message = messages[i];
      if (
        message.signature === groupSignature &&
        hasSavedTranslations(message)
      ) {
        for (var targetLanguage in message.translations) {
          if (
            !Object.prototype.hasOwnProperty.call(
              message.translations,
              targetLanguage,
            ) ||
            targetLanguage === sourceLanguage
          ) {
            continue;
          }
          var translatedSegments = message.translations[targetLanguage];
          for (
            var segmentIndex = 0;
            segmentIndex < translatedSegments.length;
            segmentIndex++
          ) {
            var translatedStyle = translatedSegments[segmentIndex].styleKey;
            if (
              translatedStyle !== null &&
              !availableStyleKeys["$" + translatedStyle]
            ) {
              warnOnce(
                "A saved translation uses an inline style that is unavailable on one or more source frames; those frames keep the source text.",
                "unsupported-translation-style-" + message.id,
              );
              return null;
            }
          }
        }
        return message;
      }
    }
    return null;
  }

  function safeJsonLiteral(value) {
    return JSON.stringify(value)
      .replace(/</g, "\\u003c")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");
  }

  // One language per block and one message per line, so the data diffs well
  function prettyTranslationData(dictionary) {
    var languages = [];
    for (var language in dictionary) {
      if (!Object.prototype.hasOwnProperty.call(dictionary, language)) continue;
      var messages = [];
      for (var id in dictionary[language]) {
        if (!Object.prototype.hasOwnProperty.call(dictionary[language], id))
          continue;
        messages.push(
          "\t\t\t" +
            safeJsonLiteral(id) +
            ": " +
            safeJsonLiteral(dictionary[language][id]),
        );
      }
      languages.push(
        "\t\t" +
          safeJsonLiteral(language) +
          ": {" +
          (messages.length ? "\r" + messages.join(",\r") + ",\r\t\t" : "") +
          "}",
      );
    }
    if (!languages.length) return "{}";
    return "{\r" + languages.join(",\r") + ",\r\t}";
  }

  // =================================
  // ai2svelte render function
  // =================================

  function renderDocument(settings, textBlockContent) {
    // Fix for issue #50
    // If a text range is selected when the script runs, it interferes
    // with script-driven selection. The fix is to clear this kind of selection.
    if (doc.selection && doc.selection.typename) {
      clearSelection();
    }

    // set fontsConfig object
    fontsConfig = textBlockContent.fontsConfig;

    unlockObjects(); // Unlock containers and clipping masks
    var masks = findMasks(); // identify all clipping masks and their contents
    var groups = groupArtboardsForOutput(settings);
    if (groups.length === 0) {
      error("No usable artboards were found");
    }

    forEach(groups, function (group) {
      // TODO: consider if we want to add custom text block code to
      // each output file. CSS and possibly JS could possibly be added to just one
      // file.s=
      renderArtboardGroup(group, masks, settings, textBlockContent);
    });

    //=====================================
    // Post-output operations
    //=====================================
    if (doc.selection && doc.selection.typename) {
      clearSelection();
      doc.selection = null;
    }
  }

  // ----------------------------------------------------------------------

  // render a group of artboards and save to a file
  function renderArtboardGroup(group, masks, settings, textBlockContent) {
    var output = { html: "", js: "", css: "" };
    usedTranslationMessages = {};
    translationStyleMaps = [];
    usesPlainTextSnippet = false;
    usesStyledTextSnippet = false;

    forEach(group.artboards, function (activeArtboard) {
      var abIndex = findArtboardIndex(activeArtboard);
      var abSettings = getArtboardSettings(activeArtboard);
      var docArtboardName = getDocumentArtboardName(activeArtboard);
      var textFrames, textData, imageData, htmlData, abName, containsSVGLayers;

      doc.artboards.setActiveArtboardIndex(abIndex);

      containsSVGLayers = findTaggedLayers("svg").length > 0;

      // ========================
      // Convert text objects
      // ========================

      if (abSettings.image_only || settings.render_text_as == "image") {
        // don't convert text objects to HTML
        warnSkippedArtboardTranslations(
          activeArtboard,
          masks,
          settings,
          "Text in image-only output stays in the source language.",
        );
        textFrames = [];
        // html is an array of {z, html}, like convertTextFrames returns
        textData = { html: [], styles: [] };
      } else {
        progressBar.setTitle(docArtboardName + ": Generating text...");
        textFrames = getTextFramesByArtboard(activeArtboard, masks, settings);

        // convert point text to area text
        // for tagged text layers only
        convertPointToArea(textFrames);

        // refetch textframes after converting point text to area text
        textFrames = getTextFramesByArtboard(activeArtboard, masks, settings);

        textData = convertTextFrames(textFrames, activeArtboard, settings);
      }

      progressBar.step();

      // ==========================
      // Generate artboard image(s)
      // ==========================

      // capture artboard image
      // processes svg, div, png tagged layers
      if (isTrue(settings.write_image_files)) {
        progressBar.setTitle(docArtboardName + ": Capturing image...");
        abName = activeArtboard.name;
        imageData = convertArtItems(
          activeArtboard,
          textFrames,
          masks,
          settings,
          group,
        );

        if (containsSVGLayers) {
          // refetch artboard, in case convertArtItems switched the active document
          activeArtboard = app.activeDocument.artboards.getByName(abName);
          restoreAbState(activeArtboard);
        }
      } else {
        imageData = [{ z: -1, html: "" }];
      }

      htmlData = organiseTextAndImageHTML(imageData, textData.html);

      progressBar.step();

      //=====================================
      // Finish generating artboard HTML and CSS
      //=====================================

      output.html +=
        "\t<!-- Artboard: " +
        abName +
        " -->\r" +
        generateArtboardDiv(activeArtboard, group, settings) +
        htmlData +
        "\t</div>\r";

      if (isFalse(settings.include_resizer_css)) {
        output.html += "\t{/if}\r";
      }

      var abStyles = textData.styles;

      output.css += generateArtboardCss(
        activeArtboard,
        group,
        abStyles,
        settings,
      );
    }); // end artboard loop

    //=====================================
    // Output html file
    //=====================================

    addTextBlockContent(output, textBlockContent);
    generateOutputHtml(output, group, settings);
  } // end render()

  // =====================================
  // ai2svelte specific utility functions
  // =====================================

  function checkForWildcardExports(settings) {
    var start = 0;
    var end = 0;
    var projectNameTemplate = "";
    var wildcardCheck = /^(.*)\{(\d+),(\d+)\}(.*)/;

    var isProjectNameWild = wildcardCheck.test(settings.project_name);

    if (isProjectNameWild) {
      start = parseInt(settings.project_name.match(wildcardCheck)[2]);
      end = start + parseInt(settings.project_name.match(wildcardCheck)[3]) - 1;
      projectNameTemplate =
        settings.project_name.match(wildcardCheck)[1] +
        (settings.project_name.match(wildcardCheck)[4]
          ? "*" + settings.project_name.match(wildcardCheck)[4]
          : "*");
    }

    return {
      isWild: isProjectNameWild,
      projectNameTemplate: projectNameTemplate,
      start: start,
      end: end,
    };
  }

  // Makes sure an output folder exists, or stops the export. Exporting into a
  // missing folder doesn't fail: Illustrator opens a Save As dialog that blocks
  // the script (and the panel) until someone dismisses it. Folder.create() fails
  // for paths through a symlink such as /tmp, and for unwritable locations.
  function ensureFolder(folderPath, nickname) {
    var folder = new Folder(folderPath);
    if (folder.exists) return false;
    if (!folder.create()) {
      error(
        "The " +
          nickname +
          " folder doesn't exist and couldn't be created: " +
          folder.fsName +
          ". Check the path in Settings (a folder reached through a symlink, like /tmp, can't be created: use its real path), then run again.",
      );
    }
    return true;
  }

  function checkForOutputFolder(folderPath, nickname) {
    if (ensureFolder(folderPath, nickname)) {
      message(
        "The " + nickname + " folder did not exist, so the folder was created.",
      );
    }
  }

  // per artboard: text, base image, and one step per tagged image layer
  function calcProgressBarSteps() {
    var n = 0;
    var tagged = countTaggedImageLayers();
    forEachUsableArtboard(function () {
      n += 2 + tagged;
    });
    return n;
  }

  function countTaggedImageLayers() {
    var n = 0;
    forEach(["svg", "png", "png24", "webp"], function (tag) {
      n += findTaggedLayers(tag).length;
    });
    return n;
  }

  // progress title for one tagged layer of the current artboard
  // set before each artboard's export (initializers here would never run)
  var taggedLayerIndex, taggedLayerTotal;
  function stepTaggedLayer(lyr, ab) {
    taggedLayerIndex++;
    progressBar.setTitle(
      getDocumentArtboardName(ab) +
        ": Exporting layer " +
        lyr.name +
        " (" +
        taggedLayerIndex +
        " of " +
        taggedLayerTotal +
        ")",
    );
  }

  // (it used to also assign abIndex/abSettings/docArtboardName, but those
  // were undeclared globals nothing read: the callers have their own locals)
  function restoreAbState(activeArtboard) {
    doc.artboards.setActiveArtboardIndex(findArtboardIndex(activeArtboard));
  }

  function formatError(e) {
    var msg;
    if (e.name == "UserError") return e.message; // triggered by error() function
    msg = "RuntimeError";
    if (e.line) msg += " on line " + e.line;
    if (e.message) msg += ": " + e.message;
    if (lastOp) {
      msg +=
        " (last tracked: " +
        lastOp.action +
        " " +
        describeItem(lastOp.item) +
        ")";
    }
    return msg;
  }

  // MRAP/PARM errors don't say which object failed, so the DOM calls known to
  // throw them call track() first. Only a reference is stored; the object is
  // described when an error is formatted.
  var lastOp; // no initializer: this line sits after main's return
  function track(action, item) {
    lastOp = { action: action, item: item };
  }

  // e.g. GroupItem "Group 12" in layer "map:svg" (blend mode: BlendModes.MULTIPLY)
  // Each read is guarded: touching the object that just threw MRAP can throw again.
  function describeItem(item) {
    var desc = "",
      notes = [];
    function read(fn) {
      try {
        return fn();
      } catch (e) {
        return undefined;
      }
    }
    desc +=
      read(function () {
        return item.typename;
      }) || "object";
    var name = read(function () {
      return item.name;
    });
    desc += name ? ' "' + name + '"' : " (unnamed)";
    var layers = read(function () {
      var path = [];
      var lyr = item.typename == "Layer" ? item.parent : item.layer;
      while (lyr && lyr.typename == "Layer") {
        path.unshift(lyr.name);
        lyr = lyr.parent;
      }
      return path.join(" > ");
    });
    if (layers) desc += ' in layer "' + layers + '"';
    var blend = read(function () {
      return item.blendingMode;
    });
    if (blend && blend != BlendModes.NORMAL) notes.push("blend mode: " + blend);
    var opacity = read(function () {
      return item.opacity;
    });
    if (opacity !== undefined && opacity < 100)
      notes.push("opacity: " + opacity);
    if (
      read(function () {
        return item.clipped;
      })
    ) {
      notes.push("clipping group");
    }
    var kind = read(function () {
      return item.kind;
    });
    if (kind) notes.push("kind: " + kind);
    return desc + (notes.length ? " (" + notes.join(", ") + ")" : "");
  }

  // display debugging message in completion alert box
  // (in debug mode)
  function message() {
    var msg = concatMessages(arguments);
    if (!contains(feedback, msg)) feedback.push(msg);
  }

  function concatMessages(args) {
    var msg = "",
      arg;
    for (var i = 0; i < args.length; i++) {
      arg = args[i];
      if (msg.length > 0) msg += " ";
      if (typeof arg == "object") {
        try {
          // json2.json implementation throws error if object contains a cycle
          // and many Illustrator objects have cycles.
          msg += JSON.stringify(arg, function (k, v) {
            if (v === Infinity) return "Infinity";
            if (v === -Infinity) return "-Infinity";
            if (v != v) return "NaN";
            return v;
          });
        } catch (e) {
          msg += String(arg);
          msg += String(e);
        }
      } else {
        msg += arg;
      }
    }
    return msg;
  }

  function warn(msg) {
    if (contains(warnings, msg)) return;
    warnings.push(msg);
  }

  function error(msg) {
    var e = new Error(msg);
    e.name = "UserError";
    throw e;
  }

  // Throws a UserError once the time limit has passed. A hang inside a single
  // Illustrator call can't be caught here: this runs between steps, which is
  // also why the panel has its own watchdog.
  function checkAbort() {
    if (!abortArmed) return;
    if (+new Date() - startTime > timeoutMs) {
      error(
        "Export stopped: it ran longer than the " +
          (timeoutMs >= 120000
            ? Math.round(timeoutMs / 60000) + " minute"
            : Math.round(timeoutMs / 1000) + " second") +
          " limit. If Illustrator is showing a dialog, close it and run again.",
      );
    }
  }

  // id: optional identifier, for cases when the text for this type of warning may vary.
  function warnOnce(msg, id) {
    id = id || msg;
    if (!contains(oneTimeWarnings, id)) {
      warn(msg);
      oneTimeWarnings.push(id);
    }
  }

  // accept inconsistent true/yes setting value
  function isTrue(val) {
    return val == "true" || val == "yes" || val === true;
  }

  // accept inconsistent false/no setting value
  function isFalse(val) {
    return val == "false" || val == "no" || val === false;
  }

  function unlockObjects() {
    forEach(doc.layers, unlockContainer);
  }

  // Unlock a layer or group if visible and locked, as well as any locked and visible
  // clipping masks
  // unlocks every single thing in the ai doc
  // o: GroupItem or Layer
  function unlockContainer(o) {
    const type = o.typename;
    let i, item, pathCount;
    if (o.hidden === true || o.visible === false) return;
    if (o.locked) {
      unlockObject(o);
    }

    // unlock locked clipping paths (so contents can be selected later)
    // optimization: Layers containing hundreds or thousands of paths are unlikely
    //    to contain a clipping mask and are slow to scan -- skip these
    pathCount = o.pathItems.length;
    // plain ifs: ExtendScript misevaluates a || b && c
    var scanForClip = false;
    if (type == "Layer" && pathCount < 500) {
      scanForClip = true;
    } else if (type == "GroupItem" && o.clipped) {
      scanForClip = true;
    }
    if (scanForClip) {
      for (i = 0; i < pathCount; i++) {
        item = o.pathItems[i];
        if (!item.hidden && item.clipping && item.locked) {
          unlockObject(item);
          break;
        }
      }
    }

    // recursively unlock sub-layers and groups
    forEach(o.groupItems, unlockContainer);
    if (o.typename == "Layer") {
      forEach(o.layers, unlockContainer);
    }
  }

  // ==================================
  // ai2svelte program state and settings
  // ==================================

  function runningInNode() {
    return typeof module != "undefined" && !!module.exports;
  }

  // Add internal functions to module.exports for testing in Node.js
  function exportFunctionsForTesting() {
    [
      testBoundsIntersection,
      trim,
      stringToLines,
      contains,
      arraySubtract,
      firstBy,
      zeroPad,
      roundTo,
      pathJoin,
      pathSplit,
      folderExists,
      formatCssRule,
      getCssColor,
      applyTemplate,
      cleanHtmlText,
      encodeHtmlEntities,
      addEnclosingTag,
      stripTag,
      cleanCodeBlock,
      findHtmlTag,
      cleanHtmlTags,
      parseDataAttributes,
      parseObjectName,
      cleanObjectName,
      // initDocumentSettings,
      uniqAssetName,
      replaceSvgIds,
      compareVersions,
    ].forEach(function (f) {
      module.exports[f.name] = f;
    });
  }

  function isTestedIllustratorVersion(version) {
    var majorNum = parseInt(version);
    return majorNum >= 18 && majorNum <= 31; // Illustrator CC 2014 through 2027
  }

  function groupArtboardsForOutput(settings) {
    var groups = [];
    forEachUsableArtboard(function (ab) {
      var group, groupName;
      if (settings.output == "one-file") {
        // single-file output: artboards share a single group
        groupName = getRawDocumentName();
        group = groups[0];
      } else {
        // multiple-file output: artboards are grouped by name
        groupName = getDocumentArtboardName(ab);
        group = find(groups, function (o) {
          return o.groupName == groupName;
        });
      }
      if (!group) {
        group = {
          groupName: groupName,
          artboards: [],
        };
        groups.push(group);
      }
      group.artboards.push(ab);
    });

    return groups;
  }

  // warn about duplicate artboard names
  function validateArtboardNames(settings) {
    var names = [];
    forEachUsableArtboard(function (ab) {
      var name = getArtboardName(ab);
      var isDupe = contains(names, name);
      if (isDupe) {
        // kludge: modify settings if same-name artboards are found
        // (used to prevent duplicate image names)
        settings.grouped_artboards = true;
        if (settings.output == "one-file") {
          warnOnce(
            'Artboards should have unique names. "' + name + '" is duplicated.',
          );
        } else {
          warnOnce('Found a group of artboards named "' + name + '".');
        }
      }
      names.push(name);
    });
  }

  // Generic image settings also drive webp. Old names still work; the new name
  // wins if both are set.
  // Removed no-op settings are dropped silently so old documents don't warn
  // "unused parameter" on every export. Keep in sync with CLAUDE.md "Removed Settings".
  // The list lives inside the function: main() calls this before a sibling
  // top-level var would be assigned.
  function renameLegacySettings(obj) {
    var REMOVED_SETTINGS = ["html_output_extension"];
    if (!obj) return;
    if ("jpg_quality" in obj) {
      if (!("image_quality" in obj)) obj.image_quality = obj.jpg_quality;
      delete obj.jpg_quality;
    }
    if ("png_transparent" in obj) {
      if (!("image_transparent" in obj))
        obj.image_transparent = obj.png_transparent;
      delete obj.png_transparent;
    }
    for (var i = 0; i < REMOVED_SETTINGS.length; i++) {
      delete obj[REMOVED_SETTINGS[i]];
    }
  }

  function initSettings(settingsObj) {
    // if for any reasons, settingsArg is empty,
    // pass default settings
    if (!settingsObj.settings) {
      warn("No settings found, passed default settings.");
      return {
        settings: placeholderSettings,
        code: settingsObj.code || {},
      };
    }

    renameLegacySettings(settingsObj.settings);

    // convert image_format arg to array
    if (settingsObj.settings["image_format"]) {
      settingsObj.settings["image_format"] = parseAsArray(
        settingsObj.settings["image_format"],
      );
    }
    return settingsObj;
  }

  // Derive ai2svelte program settings by merging default settings and overrides.
  function initDocumentSettings(textBlockSettings) {
    var settings = extend({}, defaultSettings); // copy default settings

    // merge settings from text block
    // TODO: consider parsing strings to booleans when relevant, (e.g. "false" -> false)
    if (textBlockSettings) {
      renameLegacySettings(textBlockSettings);
      for (var key in textBlockSettings) {
        if (key in settings === false) {
          warn("Settings block contains an unused parameter: " + key);
        }
        settings[key] = textBlockSettings[key];
      }
    }

    validateDocumentSettings(settings);
    return settings;
  }

  // Trigger errors and warnings for some common problems
  function validateDocumentSettings(settings) {
    if (!(
      settings.responsiveness == "fixed" || settings.responsiveness == "dynamic"
    )) {
      warn(
        'Unsupported "responsiveness" setting: ' +
          (settings.responsiveness || "[]"),
      );
    }
  }

  // assumes three-part version, e.g. 1.5.0
  function compareVersions(a, b) {
    a = map(a.split("."), parseFloat);
    b = map(b.split("."), parseFloat);
    var diff = a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || 0;
    if (diff < 0) return -1;
    if (diff > 0) return 1;
    return 0;
  }

  function initJSON() {
    // Minified json2.js from https://github.com/douglascrockford/JSON-js
    // This code is in the public domain.

    if (typeof JSON !== "object") {
      JSON = {};
    }
    /* eslint-disable no-useless-escape, no-control-regex, no-misleading-character-class -- vendored json2 */
    (function () {
      "use strict";
      var rx_one = /^[\],:{}\s]*$/;
      var rx_two = /\\(?:["\\\/bfnrt]|u[0-9a-fA-F]{4})/g;
      var rx_three =
        /"[^"\\\n\r]*"|true|false|null|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?/g;
      var rx_four = /(?:^|:|,)(?:\s*\[)+/g;
      var rx_escapable =
        /[\\"\u0000-\u001f\u007f-\u009f\u00ad\u0600-\u0604\u070f\u17b4\u17b5\u200c-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufff0-\uffff]/g;
      var rx_dangerous =
        /[\u0000\u00ad\u0600-\u0604\u070f\u17b4\u17b5\u200c-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufff0-\uffff]/g;
      /* eslint-enable no-useless-escape, no-control-regex, no-misleading-character-class */
      function f(n) {
        return n < 10 ? "0" + n : n;
      }
      function this_value() {
        return this.valueOf();
      }
      if (typeof Date.prototype.toJSON !== "function") {
        Date.prototype.toJSON = function () {
          return isFinite(this.valueOf())
            ? this.getUTCFullYear() +
                "-" +
                f(this.getUTCMonth() + 1) +
                "-" +
                f(this.getUTCDate()) +
                "T" +
                f(this.getUTCHours()) +
                ":" +
                f(this.getUTCMinutes()) +
                ":" +
                f(this.getUTCSeconds()) +
                "Z"
            : null;
        };
        Boolean.prototype.toJSON = this_value;
        Number.prototype.toJSON = this_value;
        String.prototype.toJSON = this_value;
      }
      var gap;
      var indent;
      var meta;
      var rep;
      function quote(string) {
        rx_escapable.lastIndex = 0;
        return rx_escapable.test(string)
          ? '"' +
              string.replace(rx_escapable, function (a) {
                var c = meta[a];
                return typeof c === "string"
                  ? c
                  : "\\u" + ("0000" + a.charCodeAt(0).toString(16)).slice(-4);
              }) +
              '"'
          : '"' + string + '"';
      }
      function str(key, holder) {
        var i;
        var k;
        var v;
        var length;
        var mind = gap;
        var partial;
        var value = holder[key];
        if (
          value &&
          typeof value === "object" &&
          typeof value.toJSON === "function"
        ) {
          value = value.toJSON(key);
        }
        if (typeof rep === "function") {
          value = rep.call(holder, key, value);
        }
        switch (typeof value) {
          case "string":
            return quote(value);
          case "number":
            return isFinite(value) ? String(value) : "null";
          case "boolean":
          case "null":
            return String(value);
          case "object":
            if (!value) {
              return "null";
            }
            gap += indent;
            partial = [];
            if (Object.prototype.toString.apply(value) === "[object Array]") {
              length = value.length;
              for (i = 0; i < length; i += 1) {
                partial[i] = str(i, value) || "null";
              }
              v =
                partial.length === 0
                  ? "[]"
                  : gap
                    ? "[\n" +
                      gap +
                      partial.join(",\n" + gap) +
                      "\n" +
                      mind +
                      "]"
                    : "[" + partial.join(",") + "]";
              gap = mind;
              return v;
            }
            if (rep && typeof rep === "object") {
              length = rep.length;
              for (i = 0; i < length; i += 1) {
                if (typeof rep[i] === "string") {
                  k = rep[i];
                  v = str(k, value);
                  if (v) {
                    partial.push(quote(k) + (gap ? ": " : ":") + v);
                  }
                }
              }
            } else {
              for (k in value) {
                if (Object.prototype.hasOwnProperty.call(value, k)) {
                  v = str(k, value);
                  if (v) {
                    partial.push(quote(k) + (gap ? ": " : ":") + v);
                  }
                }
              }
            }
            v =
              partial.length === 0
                ? "{}"
                : gap
                  ? "{\n" + gap + partial.join(",\n" + gap) + "\n" + mind + "}"
                  : "{" + partial.join(",") + "}";
            gap = mind;
            return v;
        }
      }
      if (typeof JSON.stringify !== "function") {
        meta = {
          "\b": "\\b",
          "\t": "\\t",
          "\n": "\\n",
          "\f": "\\f",
          "\r": "\\r",
          '"': '\\"',
          "\\": "\\\\",
        };
        JSON.stringify = function (value, replacer, space) {
          var i;
          gap = "";
          indent = "";
          if (typeof space === "number") {
            for (i = 0; i < space; i += 1) {
              indent += " ";
            }
          } else if (typeof space === "string") {
            indent = space;
          }
          rep = replacer;
          if (
            replacer &&
            typeof replacer !== "function" &&
            (typeof replacer !== "object" ||
              typeof replacer.length !== "number")
          ) {
            throw new Error("JSON.stringify");
          }
          return str("", { "": value });
        };
      }
      if (typeof JSON.parse !== "function") {
        JSON.parse = function (text, reviver) {
          var j;
          function walk(holder, key) {
            var k;
            var v;
            var value = holder[key];
            if (value && typeof value === "object") {
              for (k in value) {
                if (Object.prototype.hasOwnProperty.call(value, k)) {
                  v = walk(value, k);
                  if (v !== undefined) {
                    value[k] = v;
                  } else {
                    delete value[k];
                  }
                }
              }
            }
            return reviver.call(holder, key, value);
          }
          text = String(text);
          rx_dangerous.lastIndex = 0;
          if (rx_dangerous.test(text)) {
            text = text.replace(rx_dangerous, function (a) {
              return "\\u" + ("0000" + a.charCodeAt(0).toString(16)).slice(-4);
            });
          }
          if (
            rx_one.test(
              text
                .replace(rx_two, "@")
                .replace(rx_three, "]")
                .replace(rx_four, ""),
            )
          ) {
            j = eval("(" + text + ")");
            return typeof reviver === "function" ? walk({ "": j }, "") : j;
          }
          throw new SyntaxError("JSON.parse");
        };
      }
    })(); // jshint ignore:line
  }

  // Clean the contents of custom JS, CSS and HTML blocks
  // (e.g. undo Illustrator's automatic quote conversion, where applicable)
  function cleanCodeBlock(type, raw) {
    var clean = "";
    if (type.indexOf("html") >= 0) {
      clean = cleanHtmlText(straightenCurlyQuotesInsideAngleBrackets(raw));
    } else if (type == "js") {
      // TODO: consider preserving curly quotes inside quoted strings
      clean = straightenCurlyQuotes(raw);
      clean = addEnclosingTag("script", clean);
    } else if (type == "css") {
      clean = straightenCurlyQuotes(raw);
      clean = stripTag("style", clean);
    }
    return clean;
  }

  function parseAsArray(str) {
    str = trim(str).replace(/[\s,]+/g, ",");
    return str.length === 0 ? [] : str.split(",");
  }

  // Show alert or prompt; return true if promo image should be generated
  // Closes the progress bar and shows the completion alert. summary: counts
  // from the panel's image pass (empty when there was none)
  function completeExport(summary) {
    if (progressBar) progressBar.close();
    if (summary.converted) {
      message(summary.converted + " image(s) converted to WebP");
    }
    if (summary.dropped) {
      message(summary.dropped + " fully transparent tile(s) dropped");
    }
    if (summary.failed) {
      warn(
        summary.failed +
          " image(s) couldn't be processed; their exported PNGs were kept",
      );
    }
    if (summary.keptAsPng) {
      warn(
        "WebP isn't supported in this version of Illustrator: " +
          summary.keptAsPng +
          " image(s) were saved as PNG instead",
      );
    }
    if (errors.length > 0) {
      showCompletionAlert();
    } else if (isTrue(docSettings.show_completion_dialog_box)) {
      message(
        "Script ran in",
        ((+new Date() - startTime) / 1000).toFixed(1),
        "seconds",
      );
      showCompletionAlert();
    }
  }

  function showCompletionAlert() {
    // silent: the caller reads errors/warnings from the return value (the MCP
    // server) -- a modal alert would block it until someone clicks OK
    if (settingsArg.silent) return;
    var rule = "\n================\n";
    var alertText, alertHed;

    if (errors.length > 0) {
      alertHed = "The Script Was Unable to Finish";
    } else {
      alertHed = "Nice work!";
    }
    alertText = makeList(errors, "Error", "Errors");
    alertText += makeList(warnings, "Warning", "Warnings");
    alertText += makeList(feedback, "Information", "Information");
    alertText += "\n";

    alertText += rule + "ai2svelte v" + scriptVersion;
    alert(alertHed + alertText);
    function makeList(items, singular, plural) {
      var list = "";
      if (items.length > 0) {
        list += "\r" + (items.length == 1 ? singular : plural) + rule;
        for (var i = 0; i < items.length; i++) {
          list += "\u2022 " + items[i] + "\r";
        }
      }
      return list;
    }
  }

  function restoreDocumentState() {
    var i;
    // remove the converted copies first, then show the original point text
    for (i = tempTextFrames.length - 1; i >= 0; i--) {
      try {
        tempTextFrames[i].remove();
      } catch (e) {
        // stale reference, skip
      }
    }
    tempTextFrames = [];
    for (i = 0; i < textFramesToUnhide.length; i++) {
      try {
        textFramesToUnhide[i].hidden = false;
      } catch (e) {
        // stale reference, skip
      }
    }
    textFramesToUnhide = [];
    // each guarded separately: references can be stale after temp cleanup
    for (i = objectsToRelock.length - 1; i >= 0; i--) {
      try {
        objectsToRelock[i].locked = true;
      } catch (e) {
        // stale reference, skip
      }
    }
    for (i = 0; i < layersToRestoreVisibility.length; i++) {
      try {
        layersToRestoreVisibility[i].layer.visible =
          layersToRestoreVisibility[i].visible;
      } catch (e) {
        // stale reference, skip
      }
    }
  }

  function ProgressBar(opts) {
    opts = opts || {};
    var steps = opts.steps || 0;
    var step = 0;
    var pctText = "0%";
    var detail = ""; // e.g. "tile 3 of 7", shown after the percentage
    var ui = createProgressWindow(opts.name || "Progress");

    function update() {
      ui.window.update();
      checkAbort();
    }

    this.step = function () {
      step = Math.min(step + 1, steps);
      this.setProgress(step / steps);
    };

    this.setProgress = function (progress) {
      var max = ui.bar.maxvalue;
      // progress is always 0.0 to 1.0
      var pct = progress * max;
      ui.bar.value = pct;
      pctText = Math.round(pct) + "%";
      this.setDetail(detail);
    };

    this.setDetail = function (text) {
      detail = text || "";
      ui.label.text = detail ? pctText + "  \u00b7  " + detail : pctText;
      update();
    };

    this.setTitle = function (title) {
      ui.panel.text = title;
      this.setDetail("");
    };

    this.close = function () {
      ui.window.close();
    };
  }

  // ======================================
  // ai2svelte AI document reading functions
  // ======================================

  // Convert bounds coordinates (e.g. artboardRect, geometricBounds) to CSS-style coords
  function convertAiBounds(rect) {
    var x = rect[0],
      y = -rect[1],
      w = Math.round(rect[2] - x),
      h = -rect[3] - y;
    return {
      left: x,
      top: y,
      width: w,
      height: h,
    };
  }

  // Remove any annotations and colon separator from an object name
  // Name of a tagged :png/:png24/:webp layer as used in its file names and ids.
  // Illustrator's exportFile writes spaces as "-", so a raw name with spaces
  // pointed the .svelte file (and the webp step) at a file that didn't exist.
  // Keep in sync with getSelectorIdentifier in ilstUtils.ts (Styles tab).
  function getTaggedImageName(rawName) {
    return trim(rawName)
      .replace(/ +/g, "-")
      .replace(/\/+/g, "_")
      .replace(/\\+/g, "_")
      .replace(/\.\./g, "_");
  }

  function cleanObjectName(name) {
    return makeKeyword(name.replace(/^(.+):.*$/, "$1"));
  }

  // TODO: prevent duplicate names? or treat duplicate names an an error condition?
  // (artboard name is assumed to be unique in several places)
  function getArtboardName(ab) {
    return cleanObjectName(ab.name);
  }

  function getLayerName(lyr) {
    return cleanObjectName(lyr.name);
  }

  function getDocumentSlug() {
    return docSlug;
  }

  function makeDocumentSlug(rawName) {
    return makeKeyword(rawName.replace(/ +/g, "-"));
  }

  function getRawDocumentName() {
    return doc.name.replace(/(.+)\.[aieps]+$/, "$1");
  }

  function getGroupContainerId(groupName) {
    return nameSpace + makeKeyword(groupName) + "-box";
  }

  // Prevent duplicate artboard names by appending width
  // (Assumes dupes have different widths and have been named to form a group)
  function getArtboardUniqueName(ab, settings) {
    var suffix = "";
    if (settings.grouped_artboards) {
      suffix = "-" + Math.round(convertAiBounds(ab.artboardRect).width);
    }
    return getDocumentArtboardName(ab) + suffix;
  }

  function getDocumentArtboardName(ab) {
    return getDocumentSlug() + "-" + getArtboardName(ab);
  }

  // return the effective width of an artboard (the actual width, overridden by optional setting)
  function getArtboardWidth(ab) {
    var abSettings = getArtboardSettings(ab);
    return abSettings.width || convertAiBounds(ab.artboardRect).width;
  }

  // get range of container widths that an ab is visible as a [min,max] array
  // smallest artboard starts with 0, largest artboard ends with Infinity
  // values are inclusive and rounded
  // example: [0, 599]  [600, Infinity]
  //
  function getArtboardVisibilityRange(ab, group, settings) {
    var thisWidth = getArtboardWidth(ab);
    var minWidth, nextWidth;
    // find widths of smallest ab and next widest ab (if any)
    forEach(getSortedArtboardInfo(group.artboards, settings), function (info) {
      var w = info.effectiveWidth;
      if (w > thisWidth && (!nextWidth || w < nextWidth)) {
        nextWidth = w;
      }
      minWidth = Math.min(w, minWidth || Infinity);
    });
    return [
      thisWidth == minWidth ? 0 : thisWidth,
      nextWidth ? nextWidth - 1 : Infinity,
    ];
  }

  // Get range of widths that an ab can be sized
  function getArtboardWidthRange(ab, group, settings) {
    var responsiveness = getArtboardResponsiveness(ab, settings);
    var w = getArtboardWidth(ab);
    var visibleRange = getArtboardVisibilityRange(ab, group, settings);
    if (responsiveness == "fixed") {
      return [visibleRange[0] === 0 ? 0 : w, w];
    }
    return visibleRange;
  }

  // Parse data that is encoded in a name
  // This data is appended to the name of an object (layer or artboard).
  // Examples: Artboard1:600,fixed  Layer1:svg  Layer2:png
  function parseObjectName(name) {
    // capture portion of name after colon
    var settingsStr = (/:(.*)/.exec(name) || [])[1] || "";
    var settings = {};
    // parse old-style width declaration
    var widthStr = (/^ai2svelte-(\d+)/.exec(name) || [])[1];
    if (widthStr) {
      settings.width = parseFloat(widthStr);
    }
    // remove suffixes added by copying
    settingsStr = settingsStr.replace(/ copy.*/i, "");
    // parse comma-delimited variables
    forEach(settingsStr.split(","), function (part) {
      var eq = part.indexOf("=");
      var name, value;
      if (/^\d+$/.test(part)) {
        name = "width";
        value = part;
      } else if (eq > 0) {
        name = part.substr(0, eq);
        value = part.substr(eq + 1);
      } else if (part) {
        // assuming setting is a flag
        name = part;
        value = "true";
      }
      if (name && value) {
        if (/^\d+$/.test(value)) {
          value = parseFloat(value);
        } else if (isTrue(value)) {
          value = true;
        }
        settings[name] = value;
      }
    });
    return settings;
  }

  // Get artboard-specific settings by parsing the artboard name
  // (e.g.  Artboard_1:responsive)
  function getArtboardSettings(ab) {
    return parseObjectName(ab.name);
  }

  function getArtboardResponsiveness(ab, settings) {
    var opts = getArtboardSettings(ab);
    var r = settings.responsiveness; // Default to document's responsiveness setting
    if (opts.dynamic) r = "dynamic"; // ab name has ":dynamic" appended
    if (opts.fixed) r = "fixed"; // ab name has ":fixed" appended
    return r;
  }

  // return array of data records about each artboard, sorted from narrow to wide
  function getSortedArtboardInfo(artboards, settings) {
    var arr = [];
    forEach(artboards, function (ab) {
      arr.push({
        effectiveWidth: getArtboardWidth(ab),
        responsiveness: getArtboardResponsiveness(ab, settings),
      });
    });
    arr.sort(function (a, b) {
      return a.effectiveWidth - b.effectiveWidth;
    });
    return arr;
  }

  function forEachUsableArtboard(cb) {
    let ab;
    for (let i = 0; i < doc.artboards.length; i++) {
      ab = doc.artboards[i];
      if (!/^-/.test(ab.name)) {
        // exclude artboards with names starting w/ "-"
        cb(ab, i);
      }
    }
  }

  function findArtboardIndex(ab) {
    return indexOf(doc.artboards, ab);
  }

  function findLayers(layers, test) {
    var retn = [];
    forEach(layers, function (lyr) {
      var found = null;
      if (objectIsHidden(lyr)) {
        // skip
      } else if (!test || test(lyr)) {
        found = [lyr];
      } else if (lyr.layers.length > 0) {
        // examine sublayers (only if layer didn't test positive)
        found = findLayers(lyr.layers, test);
      }
      if (found) {
        retn = retn ? retn.concat(found) : found;
      }
    });
    // Reverse the order of found layers:
    // Layers seem to be fetched from top to bottom in the AI layer stack...
    // We want separately-rendered layers (like :svg or :symbol) to be
    // converted to HTML from bottom to top
    retn.reverse();
    return retn;
  }

  function unhideLayer(lyr) {
    while (lyr.typename == "Layer") {
      lyr.visible = true;
      lyr = lyr.parent;
    }
  }

  function layerIsChildOf(lyr, lyr2) {
    if (lyr == lyr2) return false;
    while (lyr.typename == "Layer") {
      if (lyr == lyr2) return true;
      lyr = lyr.parent;
    }
    return false;
  }

  function clearSelection() {
    // setting selection to null doesn't always work:
    // it doesn't deselect text range selection and also seems to interfere with
    // subsequent mask operations using executeMenuCommand().
    // doc.selection = null;
    // the following seems to work reliably.
    app.executeMenuCommand("deselectall");
  }

  function objectOverlapsArtboard(obj, ab) {
    return testBoundsIntersection(ab.artboardRect, obj.geometricBounds);
  }

  function objectIsHidden(obj) {
    var hidden = false;
    while (!hidden && obj && obj.typename != "Document") {
      if (obj.typename == "Layer") {
        hidden = !obj.visible;
      } else {
        hidden = obj.hidden;
      }
      // The following line used to throw an MRAP error if the document
      // contained a raster opacity mask... please file a GitHub issue if the
      // problem recurs.
      track("reading parent of", obj);
      obj = obj.parent;
    }
    return hidden;
  }

  function unlockObject(obj) {
    // unlock parent first, to avoid "cannot be modified" error
    if (obj && obj.typename != "Document") {
      unlockObject(obj.parent);
      if (obj.locked) {
        obj.locked = false;
        objectsToRelock.push(obj);
      }
    }
  }

  function getComputedOpacity(obj) {
    var opacity = 1;
    while (obj && obj.typename != "Document") {
      opacity *= obj.opacity / 100;
      obj = obj.parent;
    }
    return opacity * 100;
  }

  // Return array of layer objects, including both PageItems and sublayers, in z order
  function getSortedLayerItems(lyr) {
    var items = toArray(lyr.pageItems).concat(toArray(lyr.layers));
    if (lyr.layers.length > 0 && lyr.pageItems.length > 0) {
      // only need to sort if layer contains both layers and page objects
      items.sort(function (a, b) {
        return b.absoluteZOrderPosition - a.absoluteZOrderPosition;
      });
    }
    return items;
  }

  // a, b: Layer objects
  function findCommonLayer(a, b) {
    var p = null;
    if (a == b) {
      p = a;
    }
    if (!p && a.parent.typename == "Layer") {
      p = findCommonLayer(a.parent, b);
    }
    if (!p && b.parent.typename == "Layer") {
      p = findCommonLayer(a, b.parent);
    }
    return p;
  }

  function findCommonAncestorLayer(items) {
    let layers = [],
      ancestorLyr = null,
      item;
    for (let i = 0, n = items.length; i < n; i++) {
      item = items[i];
      if (item.parent.typename != "Layer" || contains(layers, item.parent)) {
        continue;
      }
      // remember layer, to avoid redundant searching (is this worthwhile?)
      layers.push(item.parent);
      if (!ancestorLyr) {
        ancestorLyr = item.parent;
      } else {
        ancestorLyr = findCommonLayer(ancestorLyr, item.parent);
        if (!ancestorLyr) {
          // Failed to find a common ancestor
          return null;
        }
      }
    }
    return ancestorLyr;
  }

  // Test if a mask can be ignored
  // (An optimization -- currently only finds group masks with no text frames)
  function maskIsRelevant(mask) {
    let parent = mask.parent;
    if (parent.typename == "GroupItem") {
      if (parent.textFrames.length === 0) {
        return false;
      }
    }
    return true;
  }

  // Get information about masks in the document
  // (Used when identifying visible text fields and also when exporting SVG)
  function findMasks() {
    let found = [],
      allMasks,
      relevantMasks;
    // JS API does not support finding masks -- need to call a menu command for this
    // Assumes clipping paths have been unlocked
    app.executeMenuCommand("Clipping Masks menu item");
    allMasks = toArray(doc.selection);
    clearSelection();
    relevantMasks = filter(allMasks, maskIsRelevant);
    // Lock all masks; then unlock each mask in turn and identify its contents.
    forEach(allMasks, function (mask) {
      mask.locked = true;
    });
    forEach(relevantMasks, function (mask) {
      var obj = { mask: mask };

      // Select items in this mask
      mask.locked = false;
      // In earlier AI versions, executeMenuCommand() was more reliable
      // than assigning to a selection... this problem has apparently been fixed
      // app.executeMenuCommand('Clipping Masks menu item');
      doc.selection = [mask];
      // Switch selection to all masked items using a menu command
      app.executeMenuCommand("editMask"); // Object > Clipping Mask > Edit Contents

      // stash both objects and textframes
      // (optimization -- addresses poor performance when many objects are masked)
      // //  obj.items = toArray(doc.selection || []); // Stash masked items
      storeSelectedItems(obj, doc.selection || []);

      if (mask.parent.typename == "GroupItem") {
        obj.group = mask.parent; // Group mask -- stash the group
      } else if (mask.parent.typename == "Layer") {
        // Find masking layer -- the common ancestor layer of all masked items is assumed
        // to be the masked layer
        // passing in doc.selection is _much_ faster than obj.items (why?)
        obj.layer = findCommonAncestorLayer(doc.selection || []);
      } else {
        message("Unknown mask type in findMasks()");
      }

      // Clear selection and re-lock mask
      // oddly, 'deselectall' sometimes fails here -- using alternate method
      // for clearing the selection
      // app.executeMenuCommand('deselectall');
      mask.locked = true;
      doc.selection = null;

      if (obj.items.length > 0 && (obj.group || obj.layer)) {
        found.push(obj);
      }
    });

    // restore masks to unlocked state
    forEach(allMasks, function (mask) {
      mask.locked = false;
    });
    return found;
  }

  function storeSelectedItems(obj, selection) {
    var items = (obj.items = []);
    var texts = (obj.textframes = []);
    var item;
    for (var i = 0, n = selection.length; i < n; i++) {
      item = selection[i];
      items[i] = item; // faster than push() in this JS engine
      if (item.typename == "TextFrame") {
        texts.push(item);
      }
    }
  }

  // ==============================
  // ai2svelte text functions
  // ==============================

  function textIsRotated(textFrame) {
    var m = textFrame.matrix;
    var angle;
    if (m.mValueA == 1 && m.mValueB === 0 && m.mValueC === 0 && m.mValueD == 1)
      return false;
    angle = (Math.atan2(m.mValueB, m.mValueA) * 180) / Math.PI;
    // Treat text rotated by < 1 degree as unrotated.
    // (It's common to accidentally rotate text and then try to unrotate manually).
    return Math.abs(angle) > 1;
  }

  // color: a color object, e.g. RGBColor
  // opacity (optional): opacity [0-100]
  function convertAiColor(color, opacity) {
    // If all three RBG channels (0-255) are below this value, convert text fill to pure black.
    var rgbBlackThreshold = 36;
    var o = {};
    var r, g, b;
    if (color.typename == "SpotColor") {
      color = color.spot.color; // expecting AI to return an RGBColor because doc is in RGB mode.
    }
    if (color.typename == "RGBColor") {
      r = color.red;
      g = color.green;
      b = color.blue;
      if (
        r < rgbBlackThreshold &&
        g < rgbBlackThreshold &&
        b < rgbBlackThreshold
      ) {
        r = g = b = 0;
      }
    } else if (color.typename == "GrayColor") {
      r = g = b = Math.round(((100 - color.gray) / 100) * 255);
    } else if (color.typename == "NoColor") {
      g = 255;
      r = b = 0;
      // warnings are processed later, after ranges of same-style chars are identified
      // TODO: add text-fill-specific warnings elsewhere
      o.warning =
        'The text "%s" has no fill. Please fill it with an RGB color. It has been filled with green.';
    } else {
      r = g = b = 0;
      o.warning =
        'The text "%s" has ' +
        color.typename +
        " fill. Please fill it with an RGB color.";
    }
    o.color = getCssColor(r, g, b, opacity);
    return o;
  }

  // Parse an AI CharacterAttributes object
  function getCharStyle(c) {
    var o = convertAiColor(c.fillColor);
    var caps = String(c.capitalization);
    o.aifont = c.textFont.name;
    o.size = Math.round(c.size);
    o.capitalization = caps == "FontCapsOption.NORMALCAPS" ? "" : caps;
    o.tracking = c.tracking;
    o.superscript = c.baselinePosition == FontBaselineOption.SUPERSCRIPT;
    o.subscript = c.baselinePosition == FontBaselineOption.SUBSCRIPT;
    return o;
  }

  // p: an AI paragraph (appears to be a TextRange object with mixed-in ParagraphAttributes)
  // opacity: Computed opacity (0-100) of TextFrame containing this pg
  function getParagraphStyle(p) {
    return {
      leading: Math.round(p.leading),
      spaceBefore: Math.round(p.spaceBefore),
      spaceAfter: Math.round(p.spaceAfter),
      justification: String(p.justification), // coerce from object
    };
  }

  // s: object containing CSS text properties
  function getStyleKey(s) {
    var key = "";
    for (var i = 0, n = cssTextStyleProperties.length; i < n; i++) {
      key += "~" + (s[cssTextStyleProperties[i]] || "");
    }
    return key;
  }

  function getTextStyleClass(style, classes, name) {
    var key = getStyleKey(style);
    var cname = nameSpace + (name || "style");
    var o, i;
    for (i = 0; i < classes.length; i++) {
      o = classes[i];
      if (o.key == key) {
        return o.classname;
      }
    }
    o = {
      key: key,
      style: style,
      classname: cname + i,
    };
    classes.push(o);
    return o.classname;
  }

  // Divide a paragraph (TextRange object) into an array of
  // data objects describing text strings having the same style.
  function getParagraphRanges(p) {
    var segments = [];
    var currRange;
    var prev, curr, c;
    for (var i = 0, n = p.characters.length; i < n; i++) {
      c = p.characters[i];
      curr = getCharStyle(c);
      if (!prev || objectDiff(curr, prev)) {
        currRange = {
          text: "",
          aiStyle: curr,
        };
        segments.push(currRange);
      }
      if (curr.warning) {
        currRange.warning = curr.warning;
      }
      currRange.text += c.contents;
      prev = curr;
    }
    return segments;
  }

  // Convert a TextFrame to an array of data records for each of the paragraphs
  //   contained in the TextFrame.
  function importTextFrameParagraphs(textFrame) {
    // The scripting API doesn't give us access to opacity of TextRange objects
    //   (including individual characters). The best we can do is get the
    //   computed opacity of the current TextFrame
    var opacity = getComputedOpacity(textFrame);
    var blendMode = getBlendMode(textFrame);
    var charsLeft = textFrame.characters.length;
    var rotated = textIsRotated(textFrame);
    var data = [];
    var p, plen, d;
    for (
      var k = 0, n = textFrame.paragraphs.length;
      k < n && charsLeft > 0;
      k++
    ) {
      // trailing newline in a text block adds one to paragraphs.length, but
      // an error is thrown when such a pg is accessed. charsLeft test is a workaround.
      p = textFrame.paragraphs[k];
      plen = p.characters.length;
      if (plen === 0) {
        d = {
          text: "",
          aiStyle: {},
          ranges: [],
        };
      } else {
        d = {
          text: p.contents,
          aiStyle: getParagraphStyle(p),
          ranges: getParagraphRanges(p),
        };
        d.aiStyle.rotated = rotated;
        d.aiStyle.opacity = opacity;
        d.aiStyle.blendMode = blendMode;
        d.aiStyle.frameType =
          textFrame.kind == TextType.POINTTEXT ? "point" : "area";
      }
      data.push(d);
      charsLeft -= plen + 1; // char count + newline
    }
    return data;
  }

  function cleanHtmlTags(str) {
    var tagName = findHtmlTag(str);
    // only warn for certain tags
    if (
      tagName &&
      contains("i,span,b,strong,em".split(","), tagName.toLowerCase())
    ) {
      warnOnce(
        "Found a <" +
          tagName +
          "> tag. Try using Illustrator formatting instead.",
      );
    }
    return tagName ? straightenCurlyQuotesInsideAngleBrackets(str) : str;
  }

  function generateParagraphHtml(
    pData,
    baseStyle,
    pStyles,
    cStyles,
    translationStyleMap,
  ) {
    var html, diff, range, rangeHtml;
    if (pData.text.length === 0) {
      // empty pg
      // TODO: Calculate the height of empty paragraphs and generate
      // CSS to preserve this height (not supported by Illustrator API)
      return "<p>&nbsp;</p>";
    }
    diff = objectDiff(pData.cssStyle, baseStyle);
    // Give the pg a class, if it has a different style than the base pg class
    if (diff) {
      html = '<p class="' + getTextStyleClass(diff, pStyles, "pstyle") + '">';
    } else {
      html = "<p>";
    }
    for (var j = 0; j < pData.ranges.length; j++) {
      range = pData.ranges[j];
      rangeHtml = escapeBraces(cleanHtmlText(cleanHtmlTags(range.text)));
      diff = objectDiff(range.cssStyle, pData.cssStyle);
      var className = "";
      var spaceEncodedHtml = rangeHtml;
      if (diff) {
        className = getTextStyleClass(diff, cStyles, "cstyle");
        spaceEncodedHtml = rangeHtml
          .replace(/^ +/, () => "&nbsp;")
          .replace(/ +$/, () => "&nbsp;");
      }
      if (translationStyleMap && range.translationStyleKeys) {
        for (var k = 0; k < range.translationStyleKeys.length; k++) {
          translationStyleMap[range.translationStyleKeys[k]] = className;
        }
      }
      if (diff) {
        rangeHtml =
          '<span class="' + className + '">' + spaceEncodedHtml + "</span>";
      }
      html += rangeHtml;
    }
    html += "</p>";
    return html;
  }

  function generateTextFrameHtml(
    paragraphs,
    baseStyle,
    pStyles,
    cStyles,
    translationStyleMap,
  ) {
    var html = "";
    for (var i = 0; i < paragraphs.length; i++) {
      html +=
        "\r\t\t\t" +
        generateParagraphHtml(
          paragraphs[i],
          baseStyle,
          pStyles,
          cStyles,
          translationStyleMap,
        );
    }
    return html;
  }

  function assignTranslationStyleKeys(paragraphs, styleRuns) {
    var runIndex = 0;
    var runOffset = 0;
    var i, j, range, remaining, overlap, run, keys;
    for (i = 0; i < paragraphs.length; i++) {
      for (j = 0; j < paragraphs[i].ranges.length; j++) {
        range = paragraphs[i].ranges[j];
        remaining = range.text.length;
        keys = [];
        while (remaining > 0 && runIndex < styleRuns.length) {
          run = styleRuns[runIndex];
          overlap = Math.min(remaining, run.text.length - runOffset);
          var semanticKey = run.styleKey || "__base__";
          if (contains(keys, semanticKey) === false) {
            keys.push(semanticKey);
          }
          remaining -= overlap;
          runOffset += overlap;
          if (runOffset >= run.text.length) {
            runIndex++;
            runOffset = 0;
          }
        }
        range.translationStyleKeys = keys;
      }
      if (i < paragraphs.length - 1 && runIndex < styleRuns.length) {
        run = styleRuns[runIndex];
        if (run.text.charAt(runOffset) == "\r") {
          runOffset++;
          if (runOffset >= run.text.length) {
            runIndex++;
            runOffset = 0;
          }
        }
      }
    }
  }

  function firstParagraphStyleClass(paragraphs, baseStyle, pStyles) {
    for (var i = 0; i < paragraphs.length; i++) {
      if (!paragraphs[i].text) continue;
      var diff = objectDiff(paragraphs[i].cssStyle, baseStyle);
      return diff ? getTextStyleClass(diff, pStyles, "pstyle") : "";
    }
    return "";
  }

  function translationStyleMapHasStyles(styleMap) {
    for (var key in styleMap) {
      if (Object.prototype.hasOwnProperty.call(styleMap, key) && styleMap[key])
        return true;
    }
    return false;
  }

  function makeTranslationStyleMapName(styleMap) {
    var key = safeJsonLiteral(styleMap);
    for (var i = 0; i < translationStyleMaps.length; i++) {
      if (translationStyleMaps[i].key === key)
        return translationStyleMaps[i].name;
    }
    var name = translationRuntimeName("Styles") + translationStyleMaps.length;
    translationStyleMaps.push({ name: name, key: key, map: styleMap });
    return name;
  }

  function generateTranslatedTextHtml(message, styleMapName, paragraphClass) {
    var translationFunction = translationRuntimeName("GetTextTranslation");
    var resolvedLanguage = translationRuntimeName("ResolvedLanguage");
    var sourceLanguage = translationRuntimeName("SourceLanguage");
    var snippetName = translationRuntimeName(
      styleMapName ? "StyledText" : "Text",
    );
    if (styleMapName) usesStyledTextSnippet = true;
    else usesPlainTextSnippet = true;
    return (
      "{#if " +
      translationFunction +
      '("' +
      message.id +
      '")}{@render ' +
      snippetName +
      '("' +
      message.id +
      '", "' +
      (paragraphClass || "") +
      '"' +
      (styleMapName ? ", " + styleMapName : "") +
      ")}{:else}{#if " +
      resolvedLanguage +
      " === " +
      sourceLanguage +
      "}\r"
    );
  }

  // Shared markup for every translated text frame, rendered via {@render}
  function generateTranslationSnippets() {
    var translationFunction = translationRuntimeName("GetTextTranslation");
    var linesFunction = translationRuntimeName("Lines");
    var resolvedLanguage = translationRuntimeName("ResolvedLanguage");
    var out = "";
    function snippet(name, params, inner) {
      return (
        "{#snippet " +
        name +
        "(" +
        params +
        ")}\r{#each " +
        linesFunction +
        "(" +
        translationFunction +
        "(id)) as line}\r\t<p class={paragraphClass || undefined} lang={" +
        resolvedLanguage +
        '} dir="auto" style="white-space: pre-wrap;">' +
        "{#if line.length === 0}&nbsp;{:else}{#each line as segment}" +
        inner +
        "{/each}{/if}</p>\r{/each}\r{/snippet}\r"
      );
    }
    if (usesPlainTextSnippet) {
      out += snippet(
        translationRuntimeName("Text"),
        "id, paragraphClass",
        "{segment.text}",
      );
    }
    if (usesStyledTextSnippet) {
      var styleClass = "styles[segment.styleKey || '__base__']";
      out += snippet(
        translationRuntimeName("StyledText"),
        "id, paragraphClass, styles",
        "{#if " +
          styleClass +
          "}<span class={" +
          styleClass +
          "}>{segment.text}</span>{:else}{segment.text}{/if}",
      );
    }
    return out ? "<!-- Translated text templates -->\r" + out + "\r" : "";
  }

  function generateTaggedTextFrameHtml(
    paragraphs,
    text,
    baseStyle,
    pStyles,
    tagType,
    propName,
  ) {
    var html = "",
      diff;

    if (text.length === 0) {
      // empty pg
      // TODO: Calculate the height of empty paragraphs and generate
      // CSS to preserve this height (not supported by Illustrator API)
      return "<p>&nbsp;</p>";
    }

    if (paragraphs[0].cssStyle) {
      diff = objectDiff(paragraphs[0].cssStyle, baseStyle);
    }
    // Give the pg a class, if it has a different style than the base pg class
    if (diff) {
      html =
        '<p class="' +
        getTextStyleClass(diff, pStyles, "pstyle") +
        " " +
        nameSpace +
        "taggedText " +
        nameSpace +
        tagType +
        '" data-tagged-type="' +
        tagType.toUpperCase() +
        '" data-tagged-prop="' +
        propName +
        '">';
    } else {
      html =
        '<p class="' +
        nameSpace +
        "taggedText " +
        nameSpace +
        tagType +
        '" data-tagged-type="' +
        tagType.toUpperCase() +
        '" data-tagged-prop="' +
        propName +
        '">';
    }

    html += cleanHtmlText(cleanHtmlTags(text));

    html += "</p>";

    return html;
  }

  function checkTextframeForTags(textframe) {
    let isTagged = false;
    let objName = null;
    let propName = null;
    let isText = false;
    let isHText = false;

    let textRegex = /(.*):text/;
    let htextRegex = /(.*):htext/;
    if (
      textRegex.test(textframe.layer.name) ||
      htextRegex.test(textframe.layer.name)
    ) {
      isTagged = true;
      isText = textRegex.test(textframe.layer.name);
      isHText = htextRegex.test(textframe.layer.name);
      let regex = isText ? textRegex : htextRegex;

      var layerName = textframe.layer.name.match(regex)[1];

      if (!(layerName in taggedTextLayers[isText ? "text" : "htext"])) {
        taggedTextLayers[isText ? "text" : "htext"][layerName] = {};
      }

      taggedTextLayers[isText ? "text" : "htext"][layerName][textframe.name] =
        "";

      if (isText) {
        objName =
          "{" +
          "taggedText?.text?.[" +
          JSON.stringify(layerName) +
          "]?.[" +
          JSON.stringify(textframe.name) +
          "] || ''}";
      } else if (isHText) {
        objName =
          "{@html " +
          "taggedText?.htext?.[" +
          JSON.stringify(layerName) +
          "]?.[" +
          JSON.stringify(textframe.name) +
          "] || ''}";
      }

      propName = layerName + "." + textframe.name;
    }

    return {
      isTagged: isTagged,
      objName: objName,
      propName: propName,
      tagType: isText ? "text" : "htext",
    };
  }

  // convert all POINTTEXT textframes to AREATEXT textframes
  // helps in managing text for tagged text layers
  function convertPointToArea(textframes) {
    let textRegex = /(.*):text/;
    let htextRegex = /(.*):htext/;
    forEach(textframes, function (tf) {
      if (
        tf.kind == TextType.POINTTEXT &&
        (textRegex.test(tf.layer.name) || htextRegex.test(tf.layer.name))
      ) {
        track("converting point text to area text", tf);
        // work on a copy so the user's point text is left untouched; the
        // original is hidden (so it isn't re-fetched) until restoreDocumentState
        var original = tf;
        tf = original.duplicate(original, ElementPlacement.PLACEBEFORE);
        tempTextFrames.push(tf);
        original.hidden = true;
        textFramesToUnhide.push(original);
        var tfWidth = tf.width;
        var group = tf.parent.groupItems.add();
        group.move(tf, ElementPlacement.PLACEBEFORE);
        tf.move(group, ElementPlacement.PLACEATEND);
        tf.convertAreaObjectToPointObject();
        tf = group.pageItems[0];
        tf.convertPointObjectToAreaObject();
        tf = group.pageItems[0];
        tf.move(group, ElementPlacement.PLACEBEFORE);
        tf.contents = tf.contents.replace("\r", " ").replace(/\s+/g, " ");
        tf.width = tfWidth;
        // the converted frame is a new object (the duplicate may be replaced)
        tempTextFrames[tempTextFrames.length - 1] = tf;
        group.remove();
      }
    });
  }

  // Convert a collection of TextFrames to HTML and CSS
  function convertTextFrames(textFrames, ab, settings) {
    var frameData = map(textFrames, function (frame) {
      var data = {
        paragraphs: importTextFrameParagraphs(frame),
      };
      if (textTranslationsEnabled) {
        data.translationStyleRuns = getTextFrameStyleRuns(frame);
        assignTranslationStyleKeys(data.paragraphs, data.translationStyleRuns);
      }
      return data;
    });
    var availableStyleKeys = getTranslationStyleKeysForFrames(textFrames);
    var pgStyles = [];
    var charStyles = [];
    var translationStyleMapsForArtboard = [];
    var baseStyle = deriveTextStyleCss(frameData);
    var idPrefix = nameSpace + "ai" + findArtboardIndex(ab) + "-";
    var abBox = convertAiBounds(ab.artboardRect);
    var divs = map(frameData, function (obj, i) {
      var frame = textFrames[i];
      var divId = frame.name
        ? nameSpace + makeKeyword(frame.name)
        : idPrefix + (i + 1);
      var positionCss = getTextFrameCss(frame, abBox, obj.paragraphs, settings);

      var { isTagged, objName, tagType, propName } =
        checkTextframeForTags(frame);
      //   var isTagged = false;

      var html = "";
      var translationMessage = translationMessageForFrame(
        frame,
        availableStyleKeys,
      );
      var translationStyleMap = {};
      translationStyleMapsForArtboard.push(translationStyleMap);
      var sourceHtml = "";

      if (isTagged && objName && isTrue(settings.override_text)) {
        if (translationMessage) {
          warnOnce(
            "A translated text group is tagged. Its taggedText value takes precedence; the Illustrator text stays as the source language.",
            "tagged-translation-" + translationMessage.id,
          );
        }
        html += "\r\t\t\t";
        html += generateTaggedTextFrameHtml(
          obj.paragraphs,
          objName,
          baseStyle,
          pgStyles,
          tagType,
          propName,
        );
      } else {
        sourceHtml = generateTextFrameHtml(
          obj.paragraphs,
          baseStyle,
          pgStyles,
          charStyles,
          translationStyleMap,
        );
        if (translationMessage) {
          var translationBaseStyleKey = getTextFrameBaseStyleKey(frame);
          if (
            translationUsesStyleKey(
              translationMessage,
              translationBaseStyleKey,
            ) &&
            Object.prototype.hasOwnProperty.call(
              translationStyleMap,
              "__base__",
            )
          ) {
            translationStyleMap[translationBaseStyleKey] =
              translationStyleMap.__base__;
          }
          usedTranslationMessages[translationMessage.id] = translationMessage;
          var styleMapName = translationStyleMapHasStyles(translationStyleMap)
            ? makeTranslationStyleMapName(translationStyleMap)
            : null;
          html =
            generateTranslatedTextHtml(
              translationMessage,
              styleMapName,
              firstParagraphStyleClass(obj.paragraphs, baseStyle, pgStyles),
            ) +
            sourceHtml +
            "{/if}{/if}";
        } else {
          html = sourceHtml;
        }
      }

      return {
        html:
          '\t\t<div id="' +
          divId +
          '" ' +
          (textTranslationsEnabled ? 'dir="auto" ' : "") +
          getNoteDataAttributes(frame.note) +
          positionCss +
          ">" +
          html +
          "\r\t\t</div>\r",
        z: frame.layer.zOrderPosition,
      };
    });

    for (
      var translationMapIndex = 0;
      translationMapIndex < translationStyleMapsForArtboard.length;
      translationMapIndex++
    ) {
      var translationTargetMap =
        translationStyleMapsForArtboard[translationMapIndex];
      for (
        var sourceMapIndex = 0;
        sourceMapIndex < translationStyleMapsForArtboard.length;
        sourceMapIndex++
      ) {
        var translationSourceMap =
          translationStyleMapsForArtboard[sourceMapIndex];
        for (var translationStyleKey in translationSourceMap) {
          if (
            Object.prototype.hasOwnProperty.call(
              translationSourceMap,
              translationStyleKey,
            ) &&
            !Object.prototype.hasOwnProperty.call(
              translationTargetMap,
              translationStyleKey,
            )
          ) {
            translationTargetMap[translationStyleKey] =
              translationSourceMap[translationStyleKey];
          }
        }
      }
    }

    var allStyles = pgStyles.concat(charStyles);
    var cssBlocks = map(allStyles, function (obj) {
      return formatCssRule("." + obj.classname, obj.style);
    });
    if (divs.length > 0) {
      cssBlocks.unshift(formatCssRule("p", baseStyle));
    }

    return {
      styles: cssBlocks,
      html: divs,
    };
  }

  // Compute the base paragraph style by finding the most common style in frameData
  // Side effect: adds cssStyle object alongside each aiStyle object
  // frameData: Array of data objects parsed from a collection of TextFrames
  // Returns object containing css text style properties of base pg style
  function deriveTextStyleCss(frameData) {
    var pgStyles = [];
    var baseStyle = {};
    // override detected settings with these style properties
    var defaultCssStyle = {
      "text-align": "left",
      "text-transform": "none",
      "padding-bottom": 0,
      "padding-top": 0,
      "mix-blend-mode": "normal",
      "font-style": "normal",
      "font-weight": "regular",
      height: "auto",
      opacity: 1,
      position: "static", // 'relative' also used (to correct baseline misalignment)
    };
    var currCharStyles;

    forEach(frameData, function (frame) {
      forEach(frame.paragraphs, analyzeParagraphStyle);
    });

    // initialize the base <p> style to be equal to the most common pg style
    if (pgStyles.length > 0) {
      pgStyles.sort(compareCharCount);
      extend(baseStyle, pgStyles[0].cssStyle);
    }
    // override certain base style properties with default values
    extend(baseStyle, defaultCssStyle);
    return baseStyle;

    function compareCharCount(a, b) {
      return b.count - a.count;
    }
    function analyzeParagraphStyle(pdata) {
      currCharStyles = [];
      forEach(pdata.ranges, convertRangeStyle);
      if (currCharStyles.length > 0) {
        // add most common char style to the pg style, to avoid applying
        // <span> tags to all the text in the paragraph
        currCharStyles.sort(compareCharCount);
        extend(pdata.aiStyle, currCharStyles[0].aiStyle);
      }
      pdata.cssStyle = analyzeTextStyle(pdata.aiStyle, pdata.text, pgStyles);
      if (pdata.aiStyle.blendMode && !pdata.cssStyle["mix-blend-mode"]) {
        warnOnce(
          "Missing a rule for converting " +
            pdata.aiStyle.blendMode +
            " to CSS.",
        );
      }
    }

    function convertRangeStyle(range) {
      range.cssStyle = analyzeTextStyle(
        range.aiStyle,
        range.text,
        currCharStyles,
      );
      if (range.warning) {
        warn(range.warning.replace("%s", truncateString(range.text, 35)));
      }
      if (range.aiStyle.aifont && !range.cssStyle["font-family"]) {
        warnOnce(
          "Missing a rule for converting font: " +
            "\nfont-family: " +
            range.aiStyle.aifont.split("-")[0] +
            "\nfont: " +
            range.aiStyle.aifont +
            ". \nSample text: " +
            truncateString(range.text, 35),
          range.aiStyle.aifont,
        );
      }
    }

    function analyzeTextStyle(aiStyle, text, stylesArr) {
      var cssStyle = convertAiTextStyle(aiStyle);
      var key = getStyleKey(cssStyle);
      var o;
      if (text.length === 0) {
        return {};
      }
      for (var i = 0; i < stylesArr.length; i++) {
        if (stylesArr[i].key == key) {
          o = stylesArr[i];
          break;
        }
      }
      if (!o) {
        o = {
          key: key,
          aiStyle: aiStyle,
          cssStyle: cssStyle,
          count: 0,
        };
        stylesArr.push(o);
      }
      o.count += text.length;
      // o.count++; // each occurence counts equally
      return cssStyle;
    }
  }

  // this function regex matches various aspects of a font: family, weight and style.
  function matchFont(aifont) {
    if (!aifont) {
      return null;
    }
    // testStr += aifont + ", ";

    // all i could find on my illustrator in the above fonts.
    var weights = {
      bold: "700",
      black: "900",
      light: "300",
      extralight: "200",
      "extra-light": "200",
      regular: "400",
      semibold: "600",
      "semi-bold": "600",
      medium: "500",
      "ultra-light": "100",
      ultralight: "100",
    };

    var findWeight = function () {
      var weight = aifont.match(
        /(semi-?bold|bold|black|extra-?light|light|regular|medium|ultra-?light)/gi,
      );
      if (weight && weights[weight[0].toLowerCase()]) {
        return weights[weight[0].toLowerCase()];
      }
      return "400";
    };

    // is there anything apart from italic here?
    var findStyle = function () {
      // Source has semibold/bold/black"It" name for italics
      // so source semibold italic shows up as Source-SemiBoldIt. weird.
      var style = aifont.match(
        /(italic|(?:semi-?bold|bold|black|extra-?light|light|regular)it)/gi,
      );
      if (style) {
        return "italic";
      }
      return "";
    };

    var findFamily = function () {
      if (fontsConfig && aifont) {
        let aiFontName = aifont.split("-")[0];
        if (fontsConfig[aiFontName]) {
          return fontsConfig[aiFontName];
        } else {
          if (!contains(missingFontFamilies, aiFontName)) {
            missingFontFamilies.push(aiFontName);
          }
          return "";
        }
      }
      return "";
    };

    // the ai2svelte script automatically handles empty keys here and shows them on the final alert. so we don't need to worry about fallback fonts. (unless we want specific fallback fonts)
    return {
      aifont: aifont,
      family: findFamily(),
      weight: findWeight(),
      style: findStyle(),
    };
  }

  // Lookup an AI font name in the font table
  function findFontInfo(aifont) {
    var info = null;

    info = matchFont(aifont);
    if (!info) {
      // font not found... parse the AI font name to give it a weight and style
      info = {};
      if (aifont.indexOf("Italic") > -1) {
        info.style = "italic";
      }
      if (aifont.indexOf("Bold") > -1) {
        info.weight = 700;
      } else {
        info.weight = 500;
      }
    }
    return info;
  }

  // ai: AI justification value
  function getJustificationCss(ai) {
    for (var k = 0; k < align.length; k++) {
      if (ai == align[k].ai) {
        return align[k].html;
      }
    }
    return "initial"; // CSS default
  }

  // ai: AI capitalization value
  function getCapitalizationCss(ai) {
    for (var k = 0; k < caps.length; k++) {
      if (ai == caps[k].ai) {
        return caps[k].html;
      }
    }
    return "";
  }

  function getBlendModeCss(ai) {
    for (var k = 0; k < blendModes.length; k++) {
      if (ai == blendModes[k].ai) {
        return blendModes[k].html;
      }
    }
    return "";
  }

  function getBlendMode(obj) {
    // Limitation: returns first found blending mode, ignores any others that
    //   might be applied a parent object
    while (obj && obj.typename != "Document") {
      if (obj.blendingMode && obj.blendingMode != BlendModes.NORMAL) {
        return obj.blendingMode;
      }
      obj = obj.parent;
    }
    return null;
  }

  // convert an object containing parsed AI text styles to an object containing CSS style properties
  function convertAiTextStyle(aiStyle) {
    var cssStyle = {};
    var fontSize = aiStyle.size;
    var fontInfo, tmp;
    if (aiStyle.aifont) {
      fontInfo = findFontInfo(aiStyle.aifont);
      if (fontInfo.family) {
        cssStyle["font-family"] = fontInfo.family;
      }
      if (fontInfo.weight) {
        cssStyle["font-weight"] = fontInfo.weight;
      }
      if (fontInfo.style) {
        cssStyle["font-style"] = fontInfo.style;
      }
    }
    if ("leading" in aiStyle) {
      cssStyle["line-height"] = aiStyle.leading + "px";
      // Fix for line height error affecting point text in Chrome/Safari at certain browser zooms.
      if (aiStyle.frameType == "point") {
        cssStyle.height = cssStyle["line-height"];
      }
    }
    // if (('opacity' in aiStyle) && aiStyle.opacity < 100) {
    if ("opacity" in aiStyle) {
      cssStyle.opacity = roundTo(aiStyle.opacity / 100, cssPrecision);
    }
    if (aiStyle.blendMode && (tmp = getBlendModeCss(aiStyle.blendMode))) {
      cssStyle["mix-blend-mode"] = tmp;
      // TODO: consider opacity fallback for IE
    }
    if (aiStyle.spaceBefore > 0) {
      cssStyle["padding-top"] = aiStyle.spaceBefore + "px";
    }
    if (aiStyle.spaceAfter > 0) {
      cssStyle["padding-bottom"] = aiStyle.spaceAfter + "px";
    }
    if ("tracking" in aiStyle) {
      cssStyle["letter-spacing"] =
        roundTo(aiStyle.tracking / 1000, cssPrecision) + "em";
    }
    if (aiStyle.superscript) {
      fontSize = roundTo(fontSize * 0.7, 1);
      cssStyle["vertical-align"] = "super";
    }
    if (aiStyle.subscript) {
      fontSize = roundTo(fontSize * 0.7, 1);
      cssStyle["vertical-align"] = "sub";
    }
    if (fontSize > 0) {
      cssStyle["font-size"] = fontSize + "px";
    }
    // kludge: text-align of rotated text is handled as a special case (see also getTextFrameCss())
    if (aiStyle.rotated && aiStyle.frameType == "point") {
      cssStyle["text-align"] = "center";
    } else if (
      aiStyle.justification &&
      (tmp = getJustificationCss(aiStyle.justification))
    ) {
      cssStyle["text-align"] = tmp;
    }
    if (
      aiStyle.capitalization &&
      (tmp = getCapitalizationCss(aiStyle.capitalization))
    ) {
      cssStyle["text-transform"] = tmp;
    }
    if (aiStyle.color) {
      cssStyle.color = aiStyle.color;
    }
    // applying vshift only to point text
    // (based on experience with NYTFranklin)
    if (aiStyle.size > 0 && fontInfo.vshift && aiStyle.frameType == "point") {
      cssStyle.top = vshiftToPixels(fontInfo.vshift, aiStyle.size);
      cssStyle.position = "relative";
    }
    return cssStyle;
  }

  function vshiftToPixels(vshift, fontSize) {
    var i = vshift.indexOf("%");
    var pct = parseFloat(vshift);
    var px = (fontSize * pct) / 100;
    if (!px || i == -1) return "0";
    return roundTo(px, 1) + "px";
  }

  function textFrameIsRenderable(frame, artboardRect) {
    var good = true;
    if (!testBoundsIntersection(frame.visibleBounds, artboardRect)) {
      good = false;
    } else if (
      frame.kind != TextType.AREATEXT &&
      frame.kind != TextType.POINTTEXT
    ) {
      good = false;
    } else if (objectIsHidden(frame)) {
      good = false;
    } else if (frame.contents === "") {
      good = false;
    }
    return good;
  }

  // Find clipped art objects that are inside an artboard but outside the bounding box
  // box of their clipping path
  // items: array of PageItems assocated with a clipping path
  // clipRect: bounding box of clipping path
  // abRect: bounds of artboard to test
  //
  function selectMaskedItems(items, clipRect, abRect) {
    var found = [];
    var itemRect, itemInArtboard, itemInMask, maskInArtboard;
    for (var i = 0, n = items.length; i < n; i++) {
      itemRect = items[i].geometricBounds;
      // capture items that intersect the artboard but are masked...
      itemInArtboard = testBoundsIntersection(abRect, itemRect);
      maskInArtboard = testBoundsIntersection(abRect, clipRect);
      itemInMask = testBoundsIntersection(itemRect, clipRect);
      if (itemInArtboard && (!maskInArtboard || !itemInMask)) {
        found.push(items[i]);
      }
    }
    return found;
  }

  // Find clipped TextFrames that are inside an artboard but outside their
  // clipping path (using bounding box of clipping path to approximate clip area)
  function getClippedTextFramesByArtboard(ab, masks) {
    var abRect = ab.artboardRect;
    var frames = [];
    forEach(masks, function (o) {
      var clipRect = o.mask.geometricBounds;
      if (testSimilarBounds(abRect, clipRect, 5)) {
        // if clip path is masking the current artboard, skip the test
        return;
      }
      if (!testBoundsIntersection(abRect, clipRect)) {
        return; // ignore masks in other artboards
      }
      var texts = o.textframes;
      // var texts = filter(o.items, function(item) {return item.typename == 'TextFrame';});
      texts = selectMaskedItems(texts, clipRect, abRect);
      if (texts.length > 0) {
        frames = frames.concat(texts);
      }
    });
    return frames;
  }

  // Get array of TextFrames belonging to an artboard, excluding text that
  // overlaps the artboard but is hidden by a clipping mask
  function getTextFramesByArtboard(ab, masks, settings) {
    var candidateFrames = findTextFramesToRender(
      doc.textFrames,
      ab.artboardRect,
    );
    var excludedFrames = getClippedTextFramesByArtboard(ab, masks);
    candidateFrames = arraySubtract(candidateFrames, excludedFrames);
    if (settings.render_rotated_skewed_text_as == "image") {
      excludedFrames = filter(candidateFrames, textIsRotated);
      candidateFrames = arraySubtract(candidateFrames, excludedFrames);
    }
    return candidateFrames;
  }

  function findTextFramesToRender(frames, artboardRect) {
    var selected = [];
    for (var i = 0; i < frames.length; i++) {
      if (textFrameIsRenderable(frames[i], artboardRect)) {
        selected.push(frames[i]);
      }
    }
    // Sort frames top to bottom, left to right.
    selected.sort(
      firstBy(function (v1, v2) {
        return v2.top - v1.top;
      }).thenBy(function (v1, v2) {
        return v1.left - v2.left;
      }),
    );
    return selected;
  }

  // Convert a note from Illustrator's Attributes panel (e.g. "foo: bar")
  // into data-* attributes (e.g. 'data-foo="bar" ') for the output markup
  function getNoteDataAttributes(note) {
    var o = parseDataAttributes(note);
    var html = "";
    for (var k in o) {
      if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
      var name = makeKeyword(k.toLowerCase().replace(/^data-/, ""));
      if (!name) continue;
      // braces would be parsed as expressions by Svelte
      var val = encodeHtmlEntities(String(o[k]))
        .replace(/\{/g, "&#123;")
        .replace(/\}/g, "&#125;");
      html += "data-" + name + '="' + val + '" ';
    }
    return html;
  }

  // Calls cb for each visible object with a note inside a layer or group, at
  // any depth (<Layer>.pageItems only lists direct children). Groups are
  // passed to cb too when includeGroups is set.
  function forEachNotedItem(container, includeGroups, cb) {
    forEach(container.pageItems, function (item) {
      if (item.hidden) return;
      if (item.typename == "GroupItem") {
        if (includeGroups && item.note) cb(item);
        forEachNotedItem(item, includeGroups, cb);
      } else if (item.note) {
        cb(item);
      }
    });
    forEach(container.layers || [], function (sublayer) {
      if (sublayer.visible) forEachNotedItem(sublayer, includeGroups, cb);
    });
  }

  // Layers have no note, so a layer's note is the notes of every object and
  // group in it, joined (a later object wins on a shared key)
  function getLayerNote(lyr) {
    var notes = [];
    forEachNotedItem(lyr, true, function (item) {
      notes.push(item.note);
    });
    return notes.join("\r");
  }

  function formatCssPct(part, whole) {
    return roundTo((part / whole) * 100, cssPrecision) + "%";
  }

  function getUntransformedTextBounds(textFrame) {
    track("measuring text bounds of", textFrame);
    var copy = textFrame.duplicate(
      textFrame.parent,
      ElementPlacement.PLACEATEND,
    );
    var matrix = clearMatrixShift(textFrame.matrix);
    copy.transform(app.invertMatrix(matrix));
    var bnds = copy.geometricBounds;
    if (textFrame.kind == TextType.AREATEXT) {
      // prevent offcenter problem caused by extra vertical space in text area
      // TODO: de-kludge
      // this would be much simpler if <TextFrameItem>.convertAreaObjectToPointObject()
      // worked correctly (throws MRAP error when trying to remove a converted object)
      var textWidth = bnds[2] - bnds[0];
      copy.transform(matrix);
      // Transforming outlines avoids the offcenter problem, but width of bounding
      // box needs to be set to width of transformed TextFrame for correct output
      copy = copy.createOutline();
      copy.transform(app.invertMatrix(matrix));
      bnds = copy.geometricBounds;
      var dx = Math.ceil(textWidth - (bnds[2] - bnds[0])) / 2;
      bnds[0] -= dx;
      bnds[2] += dx;
    }
    copy.remove();
    return bnds;
  }

  function getTransformationCss(textFrame, vertAnchorPct) {
    var matrix = clearMatrixShift(textFrame.matrix);
    var horizAnchorPct = 50;
    var transformOrigin = horizAnchorPct + "% " + vertAnchorPct + "%;";
    var transform =
      "matrix(" +
      roundTo(matrix.mValueA, cssPrecision) +
      "," +
      roundTo(-matrix.mValueB, cssPrecision) +
      "," +
      roundTo(-matrix.mValueC, cssPrecision) +
      "," +
      roundTo(matrix.mValueD, cssPrecision) +
      "," +
      roundTo(matrix.mValueTX, cssPrecision) +
      "," +
      roundTo(matrix.mValueTY, cssPrecision) +
      ");";

    // TODO: handle character scaling.
    // One option: add separate CSS transform to paragraphs inside a TextFrame
    var charStyle = textFrame.textRange.characterAttributes;
    var scaleX = charStyle.horizontalScale;
    var scaleY = charStyle.verticalScale;
    if (scaleX != 100 || scaleY != 100) {
      warn(
        "Vertical or horizontal text scaling will be lost. Affected text: " +
          truncateString(textFrame.contents, 35),
      );
    }

    return (
      "transform: " +
      transform +
      "transform-origin: " +
      transformOrigin +
      "-webkit-transform: " +
      transform +
      "-webkit-transform-origin: " +
      transformOrigin +
      "-ms-transform: " +
      transform +
      "-ms-transform-origin: " +
      transformOrigin
    );
  }

  // Create class='' and style='' CSS for positioning the label container div
  // (This container wraps one or more <p> tags)
  function getTextFrameCss(thisFrame, abBox, pgData, settings) {
    var styles = "";
    var classes = "";
    // Using AI style of first paragraph in TextFrame to get information about
    // tracking, justification and top padding
    // TODO: consider positioning paragraphs separately, to handle pgs with different
    //   justification in the same text block
    var firstPgStyle = pgData[0].aiStyle;
    var lastPgStyle = pgData[pgData.length - 1].aiStyle;
    var isRotated = firstPgStyle.rotated;
    var aiBounds = isRotated
      ? getUntransformedTextBounds(thisFrame)
      : thisFrame.geometricBounds;
    var htmlBox = convertAiBounds(
      shiftBounds(aiBounds, -abBox.left, abBox.top),
    );
    var thisFrameAttributes = parseDataAttributes(thisFrame.note);
    // estimated space between top of HTML container and character glyphs
    // (related to differences in AI and CSS vertical positioning of text blocks)
    var marginTopPx =
      (firstPgStyle.leading - firstPgStyle.size) / 2 + firstPgStyle.spaceBefore;
    // estimated space between bottom of HTML container and character glyphs
    var marginBottomPx =
      (lastPgStyle.leading - lastPgStyle.size) / 2 + lastPgStyle.spaceAfter;
    // var trackingPx = firstPgStyle.size * firstPgStyle.tracking / 1000;
    var htmlL = htmlBox.left;
    var htmlT = Math.round(htmlBox.top - marginTopPx);
    var htmlW = htmlBox.width;
    var htmlH = htmlBox.height + marginTopPx + marginBottomPx;
    var alignment, v_align, vertAnchorPct;

    if (firstPgStyle.justification == "Justification.LEFT") {
      alignment = "left";
    } else if (firstPgStyle.justification == "Justification.RIGHT") {
      alignment = "right";
    } else if (firstPgStyle.justification == "Justification.CENTER") {
      alignment = "center";
    }

    if (thisFrame.kind == TextType.AREATEXT) {
      v_align = "top"; // area text aligned to top by default
      // EXPERIMENTAL feature
      // Put a box around the text, if the text frame's textPath is styled
      styles += convertAreaTextPath(thisFrame);
    } else {
      // point text
      // point text aligned to midline (sensible default for chart y-axes, map labels, etc.)
      v_align = "middle";
      htmlW += 22; // add a bit of extra width to try to prevent overflow
    }

    if (thisFrameAttributes.valign && !isRotated) {
      // override default vertical alignment, unless text is rotated (TODO: support other )
      v_align = thisFrameAttributes.valign;
      if (v_align == "center") {
        v_align = "middle";
      }
    }

    if (isRotated) {
      vertAnchorPct = ((marginTopPx + htmlBox.height * 0.5 + 1) / htmlH) * 100; // TODO: de-kludge
      styles += getTransformationCss(thisFrame, vertAnchorPct);
      // Only center alignment currently works well with rotated text
      // TODO: simplify alignment of rotated text (some logic is in convertAiTextStyle())
      v_align = "middle";
      alignment = "center";
      // text-align of point text set to 'center' in convertAiTextStyle()
    }

    if (v_align == "bottom") {
      var bottomPx =
        abBox.height - (htmlBox.top + htmlBox.height + marginBottomPx);
      styles += "bottom:" + formatCssPct(bottomPx, abBox.height) + ";";
    } else if (v_align == "middle") {
      // https://css-tricks.com/centering-in-the-unknown/
      // TODO: consider: http://zerosixthree.se/vertical-align-anything-with-just-3-lines-of-css/
      styles +=
        "top:" +
        formatCssPct(htmlT + marginTopPx + htmlBox.height / 2, abBox.height) +
        ";";
      styles +=
        "margin-top:-" + roundTo(marginTopPx + htmlBox.height / 2, 1) + "px;";
    } else {
      styles += "top:" + formatCssPct(htmlT, abBox.height) + ";";
    }
    if (alignment == "right") {
      styles +=
        "right:" +
        formatCssPct(abBox.width - (htmlL + htmlBox.width), abBox.width) +
        ";";
    } else if (alignment == "center") {
      styles +=
        "left:" + formatCssPct(htmlL + htmlBox.width / 2, abBox.width) + ";";
      // setting a negative left margin for horizontal placement of centered text
      // using percent for area text (because area text width uses percent) and pixels for point text
      if (thisFrame.kind == TextType.POINTTEXT) {
        styles += "margin-left:-" + roundTo(htmlW / 2, 1) + "px;";
      } else {
        styles += "margin-left:" + formatCssPct(-htmlW / 2, abBox.width) + ";";
      }
    } else {
      styles += "left:" + formatCssPct(htmlL, abBox.width) + ";";
    }

    classes =
      nameSpace + getLayerName(thisFrame.layer) + " " + nameSpace + "aiAbs";
    if (thisFrame.kind == TextType.POINTTEXT) {
      classes += " " + nameSpace + "aiPointText";
      // using pixel width with point text, because pct width causes alignment problems -- see issue #63
      // adding extra pixels in case HTML width is slightly less than AI width (affects alignment of right-aligned text)
      styles += "width:" + roundTo(htmlW, cssPrecision) + "px;";
    } else if (settings.text_responsiveness == "fixed") {
      styles += "width:" + roundTo(htmlW, cssPrecision) + "px;";
    } else {
      // area text uses pct width, so width of text boxes will scale
      // TODO: consider only using pct width with wider text boxes that contain paragraphs of text
      styles += "width:" + formatCssPct(htmlW, abBox.width) + ";";
    }
    return 'class="' + classes + '" style="' + styles + '"';
  }

  function convertAreaTextPath(frame) {
    var style = "";
    var path = frame.textPath;
    var obj;
    if (path.stroked || path.filled) {
      style += "padding: 6px 6px 6px 7px;";
      if (path.filled) {
        obj = convertAiColor(path.fillColor, path.opacity);
        style += "background-color: " + obj.color + ";";
      }
      if (path.stroked) {
        obj = convertAiColor(path.strokeColor, path.opacity);
        style += "border: 1px solid " + obj.color + ";";
      }
    }
    return style;
  }

  // =================================
  // ai2svelte symbol functions
  // =================================

  // Return inline CSS for styling a single symbol
  // TODO: create classes to capture style properties that are used repeatedly
  function getBasicSymbolCss(geom, style, abBox, opts) {
    var center = geom.center;
    var styles = [];
    // Round fixed-size symbols to integer size, to prevent pixel-snapping from
    // changing squares and circles to rectangles and ovals.
    var precision = opts.scaled ? 1 : 0;
    var width, height;
    var border;

    if (geom.type == "line") {
      precision = 2;
      width = geom.width;
      height = geom.height;
      if (width > height) {
        // kludge to minimize gaps between segments (found using trial and error)
        width += style.strokeWidth * 0.5;
        center[0] += style.strokeWidth * 0.333;
      }
    } else if (geom.type == "rectangle") {
      width = geom.width;
      height = geom.height;
    } else if (geom.type == "circle") {
      width = geom.radius * 2;
      height = width;
      // styles.push('border-radius: ' + roundTo(geom.radius, 1) + 'px');
      styles.push("border-radius: 50%");
    }

    width = roundTo(width, precision);
    height = roundTo(height, precision);

    if (opts.scaled) {
      styles.push("width: " + formatCssPct(width, abBox.width));
      styles.push("height: " + formatCssPct(height, abBox.height));
      styles.push("margin-left: " + formatCssPct(-width / 2, abBox.width));
      // vertical margin pct is calculated as pct of width
      styles.push("margin-top: " + formatCssPct(-height / 2, abBox.width));
    } else {
      styles.push("width: " + width + "px");
      styles.push("height: " + height + "px");
      styles.push("margin-top: " + -height / 2 + "px");
      styles.push("margin-left: " + -width / 2 + "px");
    }

    if (style.stroke) {
      if (geom.type == "line" && width > height) {
        border = "border-top";
      } else if (geom.type == "line") {
        border = "border-right";
      } else {
        border = "border";
      }
      styles.push(
        border + ": " + style.strokeWidth + "px solid " + style.stroke,
      );
    }
    if (style.fill) {
      styles.push("background-color: " + style.fill);
    }
    if (style.opacity < 1 && style.opacity) {
      styles.push("opacity: " + style.opacity);
    }
    if (style.multiply) {
      styles.push("mix-blend-mode: multiply");
    }
    styles.push("left: " + formatCssPct(center[0], abBox.width));
    styles.push("top: " + formatCssPct(center[1], abBox.height));
    // TODO: use class for colors and other properties
    return 'style="' + styles.join("; ") + ';"';
  }

  function getSymbolClass() {
    return nameSpace + "aiSymbol";
  }

  function exportSymbolAsHtml(item, geometries, abBox, opts) {
    var html = "";
    var style = getBasicSymbolStyle(item);
    var properties = item.name
      ? 'data-name="' + makeKeyword(item.name) + '" '
      : "";
    var geom, x, y;
    var innerBlock = opts.innerBlock || "";
    var symbolClass = getSymbolClass();
    var divId = "";

    if (opts.tagPrefix == "snippet") {
      symbolClass += " " + nameSpace + "aiSnippet";
      properties = 'data-name="' + opts.idName + '" ';
      var id = nameSpace + "snippet-" + opts.idName; // one var, set per branch
      divId = 'id="' + id + '" ';
    } else if (opts.tagPrefix == "div" && item.name) {
      id = nameSpace + "div-" + opts.idName + "-" + makeKeyword(item.name);
      divId = 'id="' + id + '" ';
    } else if (opts.tagPrefix == "symbol" && item.name) {
      id = nameSpace + "symbol-" + opts.idName + "-" + makeKeyword(item.name);
      divId = 'id="' + id + '" ';
    }

    for (var i = 0; i < geometries.length; i++) {
      geom = geometries[i];
      // make center coords relative to top,left of artboard
      x = geom.center[0] - abBox.left;
      y = -geom.center[1] - abBox.top;
      geom.center = [x, y];
      html +=
        "\r\t\t\t" +
        '<div class="' +
        symbolClass +
        '" ' +
        divId +
        properties +
        getNoteDataAttributes(item.note) +
        getBasicSymbolCss(geom, style, abBox, opts) +
        ">" +
        (innerBlock ? "\r\t\t\t\t" + innerBlock + "\r\t\t\t" : "") +
        "</div>";
    }
    return html;
  }

  function testLayerArtboardIntersection(lyr, ab) {
    if (lyr) {
      return layerIsVisible(lyr);
    } else {
      return some(doc.layers, layerIsVisible);
    }

    function layerIsVisible(lyr) {
      if (objectIsHidden(lyr)) return false;
      return (
        some(lyr.layers, layerIsVisible) ||
        some(lyr.pageItems, itemIsVisible) ||
        some(lyr.groupItems, groupIsVisible)
      );
    }

    function itemIsVisible(item) {
      if (item.hidden || item.guides || item.typename == "GroupItem")
        return false;
      return testBoundsIntersection(item.visibleBounds, ab.artboardRect);
    }

    function groupIsVisible(group) {
      if (group.hidden) return;
      return (
        some(group.pageItems, itemIsVisible) ||
        some(group.groupItems, groupIsVisible)
      );
    }
  }

  // Union of a layer's visible page-item bounds (recursing into sublayers),
  // clipped to the artboard. Used to trim tagged :png/:png24/:webp exports to their
  // content instead of exporting the whole (possibly huge) artboard. See #90.
  // Illustrator reports a clipped group's bounds (and any group containing
  // one) as the masked-off content, so a clipped group is measured by its
  // clipping path, and groups are only walked into when they contain one.
  // Other groups use their own visibleBounds, which include group-level
  // effects (e.g. a drop shadow on the group) that their children's bounds
  // miss. Returns null when the layer has no visible content on the artboard.
  // ponytail: an effect on a clipped group itself (e.g. a shadow on a masked
  // image) isn't in any reported bounds, so it can be cropped at the mask edge;
  // layer-level clipping masks aren't special-cased (over-estimates, never crops).
  function getClippingPath(group) {
    return find(toArray(group.pageItems), function (child) {
      // plain ifs on purpose: Babel drops the parens in a || (b && c) and
      // ExtendScript then evaluates c even when a is true (crashes on
      // child.pathItems of a PathItem)
      if (child.clipping) return true;
      if (child.typename != "CompoundPathItem") return false;
      return child.pathItems.length > 0 && child.pathItems[0].clipping;
    });
  }

  function containsClippedGroup(group) {
    return some(toArray(group.pageItems), function (child) {
      return (
        child.typename == "GroupItem" &&
        (child.clipped || containsClippedGroup(child))
      );
    });
  }

  function getLayerContentBounds(lyr, abRect) {
    return unionBoundsInRect(collectContentBounds(lyr, [], false), abRect);
  }

  // Union of the bounds in list that intersect rect, clipped to rect; null if none.
  // (AI bounds: [left, top, right, bottom], top > bottom)
  function unionBoundsInRect(list, rect) {
    var b = null;
    forEach(list, function (bnds) {
      if (!testBoundsIntersection(bnds, rect)) return;
      if (!b) {
        b = [bnds[0], bnds[1], bnds[2], bnds[3]];
        return;
      }
      if (bnds[0] < b[0]) b[0] = bnds[0];
      if (bnds[1] > b[1]) b[1] = bnds[1];
      if (bnds[2] > b[2]) b[2] = bnds[2];
      if (bnds[3] < b[3]) b[3] = bnds[3];
    });
    if (!b) return null;
    return [
      Math.max(b[0], rect[0]),
      Math.min(b[1], rect[1]),
      Math.min(b[2], rect[2]),
      Math.max(b[3], rect[3]),
    ];
  }

  // Visible bounds of a layer's content (see comment above getClippingPath),
  // appended to list. Walked once so chunked exports can clip it per tile.
  // deep: also walk into plain groups (chunked exports), so tiles in the gaps
  // of one big group can be skipped -- unless the group's own bounds reach past
  // its children's, i.e. a group-level effect such as a drop shadow.
  function collectContentBounds(lyr, list, deep) {
    function walkItems(items, out) {
      forEach(items, function (item) {
        if (item.hidden || item.guides) return;
        if (item.typename != "GroupItem") {
          out.push(item.visibleBounds);
          return;
        }
        var clip = item.clipped ? getClippingPath(item) : null;
        // a mask path has no visible stroke/fill, so geometric bounds are exact
        if (clip) {
          out.push(clip.geometricBounds);
        } else if (containsClippedGroup(item)) {
          walkItems(item.pageItems, out);
        } else if (deep) {
          var inner = walkItems(item.pageItems, []);
          var g = item.visibleBounds;
          var u = unionBoundsInRect(inner, g);
          if (!u) return;
          var effect =
            g[0] < u[0] - 0.5 ||
            g[1] > u[1] + 0.5 ||
            g[2] > u[2] + 0.5 ||
            g[3] < u[3] - 0.5;
          if (effect) out.push(g);
          else
            forEach(inner, function (b) {
              out.push(b);
            });
        } else {
          out.push(item.visibleBounds);
        }
      });
      return out;
    }
    function walk(layer) {
      walkItems(layer.pageItems, list);
      forEach(layer.layers, function (sub) {
        if (!objectIsHidden(sub)) walk(sub);
      });
    }
    walk(lyr);
    return list;
  }

  // Convert paths representing simple shapes to HTML and hide them
  function exportSymbols(lyr, ab, masks, opts) {
    var items = [];
    var abBox = convertAiBounds(ab.artboardRect);
    var html = "";
    var tagPrefix = opts.tagPrefix || "symbol";
    forLayer(lyr);

    function forLayer(lyr) {
      // if (lyr.hidden) return; // bug -- layers use visible property, not hidden
      if (objectIsHidden(lyr)) return;
      forEach(lyr.pageItems, forPageItem);
      forEach(lyr.layers, forLayer);
      forEach(lyr.groupItems, forGroup);
    }

    function forGroup(group) {
      if (group.hidden) return;
      forEach(group.pageItems, forPageItem);
      forEach(group.groupItems, forGroup);
    }

    function forPageItem(item) {
      var singleGeom, geometries;

      if (
        item.hidden ||
        item.guides ||
        !testBoundsIntersection(item.visibleBounds, ab.artboardRect)
      )
        return;
      // try to convert to circle or rectangle
      // note: filled shapes aren't necessarily closed
      if (item.typename != "PathItem") return;
      singleGeom =
        getRectangleData(item.pathPoints) || getCircleData(item.pathPoints);
      if (singleGeom) {
        geometries = [singleGeom];
      } else if (opts.scaled && item.stroked && !item.closed) {
        // try to convert to line segment(s)
        geometries = getLineGeometry(item.pathPoints);
      }
      if (!geometries) return; // item is not convertible to an HTML symbol

      var innerBlock = "";

      if (tagPrefix == "snippet") {
        innerBlock += "{@render " + opts.prop + "?.()}";

        opts.innerBlock = innerBlock;
        opts.idName = opts.prop;
      } else if (tagPrefix == "div") {
        opts.idName = opts.divName;
      } else if (tagPrefix == "symbol") {
        opts.idName = opts.symbolName;
      }

      html += exportSymbolAsHtml(item, geometries, abBox, opts);
      items.push(item);

      if (tagPrefix != "snippet") {
        item.hidden = true;
      }
    }

    if (html) {
      html =
        '\t\t<div class="' +
        nameSpace +
        tagPrefix +
        "-layer " +
        nameSpace +
        getLayerName(lyr) +
        '">' +
        html +
        "\r\t\t</div>\r";
    }

    return {
      html: html,
      items: items,
    };
  }

  function getBasicSymbolStyle(item) {
    // TODO: handle opacity
    var style = {};
    var stroke, fill;
    style.opacity = roundTo(getComputedOpacity(item) / 100, 2);
    if (getBlendMode(item) == BlendModes.MULTIPLY) {
      style.multiply = true;
    }
    if (item.filled) {
      fill = convertAiColor(item.fillColor);
      style.fill = fill.color;
    }
    if (item.stroked) {
      stroke = convertAiColor(item.strokeColor);
      style.stroke = stroke.color;
      // Chrome doesn't consistently render borders that are less than 1px, which
      // can cause lines to disappear or flicker as the window is resized.
      style.strokeWidth =
        item.strokeWidth < 1 ? 1 : Math.round(item.strokeWidth);
    }
    return style;
  }

  function getPathBBox(points) {
    var bbox = [Infinity, Infinity, -Infinity, -Infinity];
    var p;
    for (var i = 0, n = points.length; i < n; i++) {
      p = points[i].anchor;
      if (p[0] < bbox[0]) bbox[0] = p[0];
      if (p[0] > bbox[2]) bbox[2] = p[0];
      if (p[1] < bbox[1]) bbox[1] = p[1];
      if (p[1] > bbox[3]) bbox[3] = p[1];
    }
    return bbox;
  }

  function getBBoxCenter(bbox) {
    return [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
  }

  // Return array of line records if path is composed only of vertical and/or
  //   horizontal line segments, else return null;
  function getLineGeometry(points) {
    var bbox, w, h, p;
    var lines = [];
    for (var i = 0, n = points.length; i < n; i++) {
      p = points[i];
      if (!pathPointIsCorner(p)) {
        return null;
      }
      if (i === 0) continue;
      bbox = getPathBBox([points[i - 1], p]);
      w = bbox[2] - bbox[0];
      h = bbox[3] - bbox[1];
      if (w < 1 && h < 1) continue; // double vertex = skip
      if (w > 1 && h > 1) return null; // diagonal line = fail
      lines.push({
        type: "line",
        center: getBBoxCenter(bbox),
        width: w,
        height: h,
      });
    }
    return lines.length > 0 ? lines : null;
  }

  function pathPointIsCorner(p) {
    var xy = p.anchor;
    // Vertices of polylines (often) use PointType.SMOOTH. Need to check control points
    //   to determine if the line is curved or not at p
    // if (p.pointType != PointType.CORNER) return false;
    if (
      xy[0] != p.leftDirection[0] ||
      xy[0] != p.rightDirection[0] ||
      xy[1] != p.leftDirection[1] ||
      xy[1] != p.rightDirection[1]
    )
      return false;
    return true;
  }

  // If path described by points array looks like a rectangle, return data for rendering
  //   as a rectangle; else return null
  // points: an array of PathPoint objects
  function getRectangleData(points) {
    var bbox, p, xy;
    // Some rectangles are 4-point closed paths, some are 5-point open paths
    if (points.length < 4 || points.length > 5) return null;
    bbox = getPathBBox(points);
    for (var i = 0; i < 4; i++) {
      p = points[i];
      xy = p.anchor;
      if (!pathPointIsCorner(p)) return null;
      // point must be a bbox corner
      if (
        xy[0] != bbox[0] &&
        xy[0] != bbox[2] &&
        xy[1] != bbox[1] &&
        xy[1] != bbox[3]
      ) {
        return null;
      }
    }
    return {
      type: "rectangle",
      center: getBBoxCenter(bbox),
      width: bbox[2] - bbox[0],
      height: bbox[3] - bbox[1],
    };
  }

  // If path described by points array looks like a circle, return data for rendering
  //    as a circle; else return null
  // Assumes that circles have four anchor points at the top, right, bottom and left
  //    positions around the circle.
  // points: an array of PathPoint objects
  function getCircleData(points) {
    var bbox, p, xy, edges;
    if (points.length != 4) return null;
    bbox = getPathBBox(points);
    for (var i = 0; i < 4; i++) {
      p = points[i];
      xy = p.anchor;
      // heuristic for identifying circles:
      // * each vertex is "smooth"
      // * either x or y coord of each vertex is on the bbox
      if (p.pointType != PointType.SMOOTH) return null;
      edges = 0;
      if (xy[0] == bbox[0] || xy[0] == bbox[2]) edges++;
      if (xy[1] == bbox[1] || xy[1] == bbox[3]) edges++;
      if (edges != 1) return null;
    }
    return {
      type: "circle",
      center: getBBoxCenter(bbox),
      // radius is the average of vertical and horizontal half-axes
      // ellipses are converted to circles
      radius: (bbox[2] - bbox[0] + bbox[3] - bbox[1]) / 4,
    };
  }

  // =================================
  // ai2svelte image functions
  // =================================

  function getArtboardImageName(ab, settings) {
    return getArtboardUniqueName(ab, settings);
  }

  function getLayerImageName(lyr, ab, settings) {
    return getArtboardImageName(ab, settings) + "-" + getLayerName(lyr);
  }

  function getImageId(imgName) {
    return nameSpace + imgName + "-img";
  }

  function uniqAssetName(name, names) {
    var uniqName = name;
    var num = 2;
    while (contains(names, uniqName)) {
      uniqName = name + "-" + num;
      num++;
    }
    return uniqName;
  }

  // setting: value from ai2svelte settings (e.g. 'auto' 'png')
  function resolveArtboardImageFormat(setting, ab) {
    var fmt;
    if (setting == "auto") {
      fmt = artboardContainsVisibleRasterImage(ab) ? "jpg" : "png";
    } else {
      fmt = setting;
    }
    return fmt;
  }

  function objectHasLayer(obj) {
    var hasLayer = false;
    try {
      hasLayer = !!obj.layer;
    } catch (e) {
      // trying to access the layer property of a placed item that is used as an opacity mask
      // throws an error (as of Illustrator 2018)
    }
    return hasLayer;
  }

  function artboardContainsVisibleRasterImage(ab) {
    function test(item) {
      // Calling objectHasLayer() prevents a crash caused by opacity masks created from linked rasters.
      return (
        objectHasLayer(item) &&
        objectOverlapsArtboard(item, ab) &&
        !objectIsHidden(item)
      );
    }
    // TODO: verify that placed items are rasters
    return contains(doc.placedItems, test) || contains(doc.rasterItems, test);
  }

  // return image and text html based on
  // layer stacking order in the original AI file
  function organiseTextAndImageHTML(imageData, textData) {
    var layerHtml = imageData.concat(textData);

    var sortedLayerHtml = layerHtml.sort(function (a, b) {
      return a.z - b.z;
    });

    // each layer's html ends in its own mix of newlines (or none): trim them
    // and put every layer on its own line
    var html = "";
    forEach(sortedLayerHtml, function (layer) {
      var layerHtml = layer.html.replace(/\s+$/, "");
      if (layerHtml) html += layerHtml + "\r";
    });
    return html;
  }

  // Generate images and return HTML embed code
  function convertArtItems(activeArtboard, textFrames, masks, settings, group) {
    var imgName = getArtboardImageName(activeArtboard, settings);
    var hideTextFrames =
      !isTrue(settings.testing_mode) && settings.render_text_as != "image";
    var textFrameCount = textFrames.length;
    var uniqNames = [];
    var hiddenItems = [];
    var hiddenLayers = [];
    var hiddenTextframes = [];
    var hiddenGroups = [];
    var i;

    // holds layer's HTML code in a separate array
    // to avoid layer order in final HTML
    // by default, layers are ordered as
    // :symbol, :div, :svg, :png, :block
    // this does not allow higher z-indexed svg layer on top of block layer
    var layerHtml = [];

    checkForOutputFolder(getImageFolder(settings), "image_output_path");

    // everything hidden below is restored in the finally, so an error or a
    // time-limit abort doesn't leave the user's layers and text hidden
    try {
      if (hideTextFrames) {
        for (i = 0; i < textFrameCount; i++) {
          textFrames[i].hidden = true;

          hiddenTextframes.push(textFrames[i]);

          if (
            textFrames[i].parent.typename === "GroupItem" &&
            textFrames[i].parent.pageItems.length == 1 &&
            textFrames[i].parent.hidden == false
          ) {
            textFrames[i].parent.hidden = true;
            hiddenGroups.push(textFrames[i].parent);
          }
        }
      }

      // Symbols in :symbol layers are not scaled
      forEach(findTaggedLayers("symbol"), function (lyr) {
        var name = /(.*):symbol/.exec(lyr.name)[1];
        var obj = exportSymbols(lyr, activeArtboard, masks, {
          scaled: false,
          tagPrefix: "symbol",
          symbolName: name,
        });
        var lyrZ = lyr.zOrderPosition;
        layerHtml.push({
          z: lyrZ,
          html: obj.html + "\r",
        });
        hiddenItems = hiddenItems.concat(obj.items);
      });

      // Symbols in :div layers are scaled
      forEach(findTaggedLayers("div"), function (lyr) {
        var name = /(.*):div/.exec(lyr.name)[1];
        var obj = exportSymbols(lyr, activeArtboard, masks, {
          scaled: true,
          tagPrefix: "div",
          divName: name,
        });
        var lyrZ = lyr.zOrderPosition;
        layerHtml.push({
          z: lyrZ,
          html: obj.html + "\r",
        });
        hiddenItems = hiddenItems.concat(obj.items);
      });

      taggedLayerIndex = 0;
      // count now: forEachImageLayer hides layers, and findLayers skips hidden ones
      taggedLayerTotal = countTaggedImageLayers();
      forEach(findTaggedLayers("svg"), function (lyr) {
        stepTaggedLayer(lyr, activeArtboard);
        var opts = extend({}, settings, { tagPrefix: "svg" });
        var uniqName = uniqAssetName(
          getLayerImageName(lyr, activeArtboard, settings),
          uniqNames,
        );
        var abName = activeArtboard.name;
        var svgHtml = exportImage(
          uniqName,
          "svg",
          activeArtboard,
          masks,
          lyr,
          opts,
          group,
        );

        // reset the state
        activeArtboard = app.activeDocument.artboards.getByName(abName);
        restoreAbState(activeArtboard);

        var lyrZ = lyr.zOrderPosition;
        if (svgHtml) {
          uniqNames.push(uniqName);
          layerHtml.push({
            z: lyrZ,
            html: svgHtml + "\r",
          });
        }
        lyr.visible = false;
        hiddenLayers.push(lyr);
        progressBar.step();
      });

      // Embed images tagged :png as separate images
      // Inside this function, layers are hidden and unhidden as needed
      forEachImageLayer(["png", "png24", "webp"], function (lyr) {
        stepTaggedLayer(lyr, activeArtboard);
        var tagName = /.*:(png24|png|webp)/.exec(lyr.name)[1] || "png";

        var opts = extend({}, settings, {
          image_transparent: true,
          tagPrefix: tagName,
          noteAttributes: getNoteDataAttributes(getLayerNote(lyr)),
        });

        var name = getTaggedImageName(/(.*):(.*)/.exec(lyr.name)[1]);
        var imgName = "layer-" + name;

        var fmt = tagName;
        var lyrZ = lyr.zOrderPosition;
        // This test prevents empty images, but is expensive when a layer contains many art objects...
        // consider only testing if an option is set by the user.
        if (
          testLayerArtboardIntersection(lyr, activeArtboard) &&
          getLayerContentBounds(lyr, activeArtboard.artboardRect)
        ) {
          // var grps = `${imgName}-${activeArtboard.name}`.match(/(.*)-(.*)-(.*)/);
          // var importName = `${grps[1]}${grps[2].charAt(0).toUpperCase() + grps[2].slice(1)}${grps[3].toString().toUpperCase()}`;

          var pngHtml =
            exportImage(imgName, fmt, activeArtboard, null, lyr, opts, group) +
            "\r";
          layerHtml.push({
            z: lyrZ,
            html: pngHtml,
          });
        }
        hiddenLayers.push(lyr); // need to unhide this layer later, after base image is captured
        progressBar.step();
      });

      docSettings.snippetProps = [];

      forEach(findSnippets("snippet").reverse(), function (lyr) {
        var lyrZ = lyr.zOrderPosition;
        var snippetProp = lyr.name.match(new RegExp(/(.*):snippet/))[1];

        // the prop name is destructured in the component script
        if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(snippetProp)) {
          warn(
            'Skipped :snippet layer "' +
              lyr.name +
              '": "' +
              snippetProp +
              '" is not a valid JavaScript identifier.',
          );
          return;
        }

        docSettings.snippetProps.push(snippetProp);

        var obj = exportSymbols(lyr, activeArtboard, masks, {
          scaled: true,
          tagPrefix: "snippet",
          prop: snippetProp,
        });

        layerHtml.push({
          z: lyrZ,
          html: obj.html + "\r",
        });

        hiddenItems = hiddenItems.concat(obj.items);
      });

      while (
        containsPrefix(docSettings.snippetProps, translationRuntimePrefix)
      ) {
        translationRuntimePrefix += "_";
      }

      // base artboard image at z = -1
      progressBar.setTitle(
        getDocumentArtboardName(activeArtboard) + ": Capturing image...",
      );
      layerHtml.push({
        z: -1,
        html: captureArtboardImage(
          imgName,
          activeArtboard,
          masks,
          settings,
          group,
        ),
      });
    } finally {
      // a failed restore must not hide the original error
      forEach(hiddenLayers, function (lyr) {
        try {
          lyr.visible = true;
        } catch (e) {
          // object already gone
        }
      });

      if (hideTextFrames) {
        forEach(hiddenTextframes, function (tf) {
          try {
            tf.hidden = false;
          } catch (e) {
            // object already gone
          }
        });
        forEach(hiddenGroups, function (grp) {
          try {
            grp.hidden = false;
          } catch (e) {
            // object already gone
          }
        });
      }

      // items exported as symbols
      forEach(hiddenItems, function (item) {
        try {
          item.hidden = false;
        } catch (e) {
          // object already gone
        }
      });
    }

    return layerHtml;
  }

  // collects all the :tag layers
  function findSnippets(tag) {
    var layers = [];
    var regex = new RegExp("^.+:" + tag + "$");
    for (var i = 0; i < doc.layers.length; i++) {
      if (doc.layers[i].name.match(regex)) {
        layers.push(doc.layers[i]);
      }
    }
    return layers;
  }

  function findTaggedLayers(tag) {
    function test(lyr) {
      return tag && parseObjectName(lyr.name)[tag];
    }
    return findLayers(doc.layers, test) || [];
  }

  function getImageFolder(settings) {
    // return pathJoin(docPath, settings.html_output_path, settings.image_output_path);
    return pathJoin(docPath, settings.image_output_path);
  }

  // tag names (:png, :png24, :webp) whose layers export as separate raster images
  function isTaggedRasterPrefix(prefix) {
    return prefix == "png" || prefix == "png24" || prefix == "webp";
  }

  function getImageFileName(name, fmt) {
    // for file extension, convert png24 -> png; other format names are same as extension
    return name + "." + (fmt == "webp" ? "webp" : fmt.substring(0, 3));
  }

  function getLayerOpacityCSS(layer) {
    var o = getComputedOpacity(layer);
    return o < 100 ? "opacity:" + roundTo(o / 100, 2) + ";" : "";
  }

  // Capture and save an image to the filesystem and return html embed code
  //
  function exportImage(imgName, format, ab, masks, layer, settings, group) {
    var width, height, left, top, abBox; // svg placement (were leaking as globals)
    var imgFile = getImageFileName(imgName, format);
    if (isTaggedRasterPrefix(settings.tagPrefix)) {
      imgFile = getImageFileName(imgName + "-" + getArtboardName(ab), format);
    }

    var outputPath;

    if (
      isTaggedRasterPrefix(settings.tagPrefix) ||
      settings.tagPrefix == "svg"
    ) {
      // get project name
      var pageName = settings.project_name || group.groupName;

      // check if tagged folder exists, if not create it
      var folderPath = pathJoin(getImageFolder(settings), "tagged", pageName);
      ensureFolder(folderPath, "tagged images");

      outputPath = pathJoin(folderPath, imgFile);
    } else {
      outputPath = pathJoin(getImageFolder(settings), imgFile);
    }

    // var outputPath = pathJoin(getImageFolder(settings), imgFile);
    var imgId = getImageId(imgName);

    // imgClass: // remove artboard size (careful not to remove deduplication annotations)
    var imgClass = imgId.replace(/-[1-9][0-9]+-/, "-");
    // all images are now absolutely positioned (before, artboard images were
    // position:static to set the artboard height)
    var check = layer && parseObjectName(layer.name).inline;
    var inlineSvg = isTrue(settings.inline_svg) || check;
    var svgInlineStyle = "",
      svgLayersArg;
    var svgOutput, html;
    var layerBlendMode = "normal";
    var aiLayerBlendMode = "NORMAL";
    // var divId = nameSpace + "svg-" + imgName;

    if (layer) {
      aiLayerBlendMode = layer.blendingMode;
      layerBlendMode = getBlendModeCss(layer.blendingMode);
    }

    // separate id convention for tagged png layers
    if (isTaggedRasterPrefix(settings.tagPrefix)) {
      imgId = nameSpace + settings.tagPrefix + "-" + imgName;
      imgClass = nameSpace + settings.tagPrefix;
    }

    imgClass += " " + nameSpace + "aiImg";

    // change id for tagged svg layer
    // after assigning the original class derived from original id
    if (settings.tagPrefix == "svg") {
      var svgName = /(.*):svg/.exec(layer.name)[1];
      imgId = nameSpace + "svg-" + makeKeyword(svgName);
    }

    if (format == "svg") {
      imgClass += " " + nameSpace + "svg";

      if (layer) {
        svgInlineStyle = getLayerOpacityCSS(layer) ?? "";
        if (layerBlendMode !== "normal") {
          svgInlineStyle += "mix-blend-mode: " + layerBlendMode + ";";
        }
        layer.blendingMode = BlendModes.NORMAL; // temporarily set to normal to avoid AI bug with SVG export
        svgLayersArg = [layer];
      }

      var originalAbName = ab.name; // use raw name for getByName() lookup
      var renamed = [];
      var svgNotes =
        settings.tagPrefix == "svg" && layer
          ? getSvgNotes(layer, renamed)
          : null;
      try {
        svgOutput = exportSVG(outputPath, ab, masks, svgLayersArg, settings);
      } finally {
        forEach(renamed, function (item) {
          item.name = ""; // back to unnamed
        });
      }

      // exportSVG switches doc to temporary document containing the exported SVG,
      // so need to switch back to original artboard state before continuing
      // restore original artboard variable
      ab = app.activeDocument.artboards.getByName(originalAbName);
      restoreAbState(ab);

      if (layer) {
        layer.blendingMode = aiLayerBlendMode; // restore original blend mode
      }
      if (!svgOutput) {
        return ""; // no image was created
      }
      trackOutputFile(outputPath);
      rewriteSVGFile(outputPath, imgId, settings, pageName, svgNotes);

      if (inlineSvg) {
        // Illustrator's SVG export always trims to the artwork's bounding
        // box (see exportSVG), regardless of tagPrefix, so this CSS override
        // is needed for every tagPrefix, not just "svg".
        width = roundTo(svgOutput.width, 3);
        height = roundTo(svgOutput.height, 3);
        left = roundTo(svgOutput.left, 3);
        top = roundTo(svgOutput.top, 3);
        abBox = convertAiBounds(ab.artboardRect);

        svgInlineStyle += "position: absolute;";
        svgInlineStyle += "width: " + formatCssPct(width, abBox.width) + ";";
        svgInlineStyle += "height: " + formatCssPct(height, abBox.height) + ";";
        svgInlineStyle += "top: " + formatCssPct(top, abBox.height) + ";";
        // vertical margin pct is calculated as pct of width
        svgInlineStyle += "left: " + formatCssPct(left, abBox.width) + ";";

        if (settings.tagPrefix == "svg") {
          // remove namespace-aiImg class to avoid other CSS styles
          imgClass = imgClass.replace(" " + nameSpace + "aiImg", "");
        }

        html = generateInlineSvg(
          outputPath,
          imgClass,
          svgInlineStyle,
          settings,
        );

        if (layer) {
          message(
            "Generated inline SVG for layer [" + getLayerName(layer) + "]",
          );
        }
      } else {
        width = roundTo(svgOutput.width, 3);
        height = roundTo(svgOutput.height, 3);
        left = roundTo(svgOutput.left, 3);
        top = roundTo(svgOutput.top, 3);
        abBox = convertAiBounds(ab.artboardRect);

        svgInlineStyle += "width: " + formatCssPct(width, abBox.width) + ";";
        svgInlineStyle += "height: " + formatCssPct(height, abBox.height) + ";";
        svgInlineStyle += "top: " + formatCssPct(top, abBox.height) + ";";
        // vertical margin pct is calculated as pct of width
        svgInlineStyle += "left: " + formatCssPct(left, abBox.width) + ";";

        // generate link to external SVG file
        html = generateImageHtml(
          imgFile,
          imgId,
          imgClass,
          svgInlineStyle,
          ab,
          settings,
          group,
        );

        if (layer) {
          message("Exported an SVG layer as " + outputPath.replace(/.*\//, ""));
        }
      }
    } else {
      // export raster image & generate link

      var pngInlineStyle = "";
      var tilesHtml; // set when the image is exported as chunks

      removeChunkFiles(outputPath, imgFile);

      if (layer && isTaggedRasterPrefix(settings.tagPrefix)) {
        var lyrOpacity = layer.opacity;

        // trim the export to the layer's content instead of the whole artboard (#90)
        var cropRect =
          getLayerContentBounds(layer, ab.artboardRect) || ab.artboardRect;

        // export layer at opacity 100%
        layer.opacity = 100;
        tilesHtml = exportChunkedRaster(
          outputPath,
          imgFile,
          imgId,
          ab,
          format,
          settings,
          group,
          cropRect,
          layer,
        );
        if (tilesHtml === null) {
          exportRasterDensities(outputPath, ab, format, settings, cropRect);
        }

        // position the (now trimmed) image within the artboard
        abBox = convertAiBounds(ab.artboardRect);
        var cropBox = convertAiBounds(cropRect);
        pngInlineStyle += "position:absolute;";
        pngInlineStyle +=
          "left:" + formatCssPct(cropBox.left - abBox.left, abBox.width) + ";";
        pngInlineStyle +=
          "top:" + formatCssPct(cropBox.top - abBox.top, abBox.height) + ";";
        // aiImg sets width:100% !important, so override needs !important too
        pngInlineStyle +=
          "width:" + formatCssPct(cropBox.width, abBox.width) + " !important;";
        pngInlineStyle +=
          "height:" + formatCssPct(cropBox.height, abBox.height) + ";";

        // add style for opacity
        pngInlineStyle += "opacity:" + roundTo(lyrOpacity / 100, 2) + ";";

        // restore original opacity
        layer.opacity = lyrOpacity;

        if (layerBlendMode !== "normal") {
          pngInlineStyle += "mix-blend-mode: " + layerBlendMode + ";";
        }
      } else {
        tilesHtml = exportChunkedRaster(
          outputPath,
          imgFile,
          imgId,
          ab,
          format,
          settings,
          group,
          ab.artboardRect,
          null,
        );
        if (tilesHtml === null) {
          exportRasterDensities(outputPath, ab, format, settings);
        }
      }

      html = generateImageHtml(
        imgFile,
        imgId,
        imgClass,
        pngInlineStyle,
        ab,
        settings,
        group,
        tilesHtml === null ? undefined : tilesHtml,
      );
    }

    return html;
  }

  function generateInlineSvg(imgPath, imgClass, imgStyle, settings) {
    var svg = readFile(imgPath, null, warn) || "";
    var attr = ' class="' + imgClass + '"';
    if (imgStyle) {
      attr += ' style="' + imgStyle + '"';
    }
    svg = svg.replace(/<\?xml.*?\?>/, "");
    svg = svg.replace("<svg", "<svg" + attr);
    svg = replaceSvgIds(svg, settings.svg_id_prefix);
    // Svelte reads { } in markup as expressions: escape them in text nodes only,
    // not inside tags or <style> blocks (odd entries are the captured parts)
    var parts = svg.split(/(<style[\s\S]*?<\/style>|<[^>]*>)/);
    for (var i = 0; i < parts.length; i += 2) {
      parts[i] = escapeBraces(parts[i]);
    }
    return parts.join("");
  }

  // Replace ids generated by Illustrator with ids that are as close as possible to
  // the original names of objects in the document.
  // prefix: optional namespace string (to avoid collisions with other ids on the page)
  var svgIds; // index of ids
  function replaceSvgIds(svg, prefix) {
    var idRxp = /id="([^"]+)_[0-9]+_"/g; // matches ids generated by AI
    var hexRxp = /_x([1-7][0-9A-F])_/g; // matches char codes inserted by AI
    var dupes = [];
    var msg;
    prefix = prefix || "";
    svgIds = svgIds || {};
    svg = svg.replace(idRxp, replaceId);
    if (dupes.length > 0) {
      msg = truncateString(dupes.sort().join(", "), 65, true);
      warnOnce(
        "Found duplicate SVG " +
          (dupes.length == 1 ? "id" : "ids") +
          ": " +
          msg,
      );
    }
    return svg;

    function replaceId(str, id) {
      var fixedId = id.replace(hexRxp, replaceHexCode);
      var uniqId = uniqify(fixedId);
      return 'id="' + prefix + uniqId + '" data-name="' + fixedId + '"';
    }

    function replaceHexCode(str, hex) {
      return String.fromCharCode(parseInt(hex, 16));
    }

    // resolve id collisions by appending a string
    function uniqify(origId) {
      var id = origId,
        n = 1;
      while (id in svgIds) {
        n++;
        id = origId + "-" + n;
      }
      if (n == 2) {
        dupes.push(origId);
      }
      svgIds[id] = true;
      return id;
    }
  }

  // Finds layers that have an image type annotation in their names (e.g. :png)
  //   and passes each tagged layer to a callback, after hiding all other content
  // Side effect: Tagged layers remain hidden after the function completes
  //   (they have to be unhidden later)
  function forEachImageLayer(imageTypes, callback) {
    var targetLayers = [];
    forEach(imageTypes, function (type) {
      var taggedLayers = findTaggedLayers(type);
      targetLayers = toArray(targetLayers).concat(toArray(taggedLayers));
    });
    var hiddenLayers = [];
    if (targetLayers.length === 0) return;

    // Hide all visible layers (image export captures entire artboard)
    forEach(findLayers(doc.layers), function (lyr) {
      // Except: don't hide layers that are children of a targeted layer
      // (inconvenient to unhide these selectively later)
      if (
        find(targetLayers, function (target) {
          return layerIsChildOf(lyr, target);
        })
      )
        return;
      lyr.visible = false;
      hiddenLayers.push(lyr);
    });

    var finished = false;
    try {
      forEach(targetLayers, function (lyr) {
        // show layer (and any hidden parent layers)
        unhideLayer(lyr);
        callback(lyr);
        lyr.visible = false; // hide again
      });
      finished = true;
    } finally {
      // Re-show all layers except image layers. If a callback threw (an error
      // or the time limit) the image layers come back too: the caller never got to
      // track the ones it hadn't reached.
      forEach(hiddenLayers, function (lyr) {
        if (!finished || indexOf(targetLayers, lyr) == -1) {
          try {
            lyr.visible = true;
          } catch (e) {
            // layer already gone
          }
        }
      });
    }
  }

  // ab: artboard (assumed to be the active artboard)
  function captureArtboardImage(imgName, ab, masks, settings, group) {
    var formats = settings.image_format;
    var imgHtml;

    // This test can be expensive... consider enabling the empty artboard test only if an option is set.
    // if (testEmptyArtboard(ab)) return '';

    if (!formats.length) {
      warnOnce(
        "No images were created because no image formats were specified.",
      );
      return "";
    }

    if (baseFormatsSupportTransparency(formats, ab)) {
      if (!testLayerArtboardIntersection(null, ab)) {
        if (isTrue(settings.image_transparent)) {
          message(
            "Skipped the empty base image because image_transparent is enabled. Set artboard_background to add a background color.",
          );
          return "";
        }
        message(
          "This artboard has no artwork in its base image. Set image_transparent to true in this file to skip exporting and decoding that empty image; set artboard_background to add a background color.",
        );
      }
    }

    if (
      formats[0] != "auto" &&
      formats[0] != "jpg" &&
      formats[0] != "webp" && // lossy too, so photos are fine
      artboardContainsVisibleRasterImage(ab)
    ) {
      warnOnce(
        "An artboard contains a raster image -- consider exporting to jpg instead of " +
          formats[0] +
          ".",
      );
    }

    forEach(formats, function (fmt) {
      var html;
      fmt = resolveArtboardImageFormat(fmt, ab);
      html = exportImage(imgName, fmt, ab, masks, null, settings, group);
      if (!imgHtml) {
        // use embed code for first of multiple formats
        imgHtml = html;
      }
    });
    return imgHtml;
  }

  function baseFormatsSupportTransparency(formats, ab) {
    for (var i = 0; i < formats.length; i++) {
      var format = resolveArtboardImageFormat(formats[i], ab);
      if (format != "png" && format != "png24" && format != "webp") {
        return false;
      }
    }
    return formats.length > 0;
  }

  // Create the image div for the artboard image.
  // innerHtml: optional tile divs of a chunked image; the div then wraps them
  // and loads no image of its own.
  function generateImageHtml(
    imgFile,
    imgId,
    imgClass,
    imgStyle,
    ab,
    settings,
    group,
    innerHtml,
  ) {
    var imgDir;

    imgDir = "{processedPath}" + settings.image_source_path;

    // if tagged layer image, adjust path to include 'tagged' folder and project name
    if (
      isTaggedRasterPrefix(settings.tagPrefix) ||
      settings.tagPrefix == "svg"
    ) {
      // get project name
      var pageName = settings.project_name || group.groupName;
      imgDir = pathJoin(imgDir, "tagged", pageName);
    }

    var imgAlt = encodeHtmlEntities(settings.image_alt_text || ""),
      html,
      src;

    src = pathJoin(imgDir, imgFile);
    // svgs are resolution independent: no 2x file
    var src2x = "";
    if (getImageDensities(settings).length > 1) {
      if (!/\.svg$/.test(imgFile)) src2x = at2x(src);
    }

    html =
      '\t\t<div id="' +
      imgId +
      '" class="' +
      imgClass +
      '" ' +
      // a div ignores alt, so label it as an image or hide it from screen readers
      (imgAlt
        ? 'role="img" aria-label="' + imgAlt + '" '
        : 'aria-hidden="true" ') +
      (settings.noteAttributes || "") +
      'style="';

    if (imgStyle) {
      html += imgStyle;
      if (!/;$/.test(imgStyle)) html += ";";
    }

    if (innerHtml !== undefined) {
      return html + '">\r' + innerHtml + "\t\t</div>";
    }

    // priority images load straight away; tiles get priority per row
    var lazy =
      isTrue(settings.use_lazy_loader) && !isTrue(settings.priority_fetch);
    if (lazy) hasLazyImages = true;

    if (isFalse(settings.include_resizer_css)) {
      if (lazy) {
        // artboards here mount via {#if}; the attachment observes each image as it
        // mounts and the style directive sets the image once it's near
        var lazy2x = "";
        if (src2x) lazy2x = 'url("$' + src2x + '")';
        html +=
          '" {@attach lazy} style:background-image={seen["' +
          imgId +
          '"] ? `' +
          cssImageSet('url("$' + src + '")', lazy2x) +
          "` : null}";
      } else {
        var url2x = "";
        if (src2x) url2x = "url(" + src2x + ")";
        html +=
          "background-image: " + cssImageSet("url(" + src + ")", url2x) + ';"';
      }
    } else {
      html += '"' + (lazy ? " {@attach lazy}" : "");
      imgVars[getImgVarKey(imgId, ab, settings)] = {
        artboardId: nameSpace + getArtboardUniqueName(ab, settings),
        src: src,
        src2x: src2x,
        id: imgId,
        lazy: lazy,
      };
    }

    html += "></div>";

    if (isTrue(settings.priority_fetch)) {
      var visibleRange = getArtboardVisibilityRange(ab, group, settings);
      var media = "";

      if (visibleRange) {
        media = "(min-width: " + (visibleRange[0] || 0) + "px)";
        if (visibleRange[1] < Infinity) {
          media += " and (max-width: " + visibleRange[1] + "px)";
        }
      }

      var linkTag =
        '<link rel="preload" as="image" fetchpriority="high" media="' +
        media +
        '" href="' +
        src +
        '"' +
        (src2x ? ' imagesrcset="' + src + " 1x, " + src2x + ' 2x"' : "") +
        "/>";
      priorityFetches.push(linkTag);
    }

    return html;
  }

  // Pixel densities to export: use_2x_images_if_possible true -> [2],
  // false -> [1], both -> [1, 2] (browser picks one via image-set)
  function getImageDensities(settings) {
    var v = settings.use_2x_images_if_possible;
    if (v == "both") return [1, 2];
    if (isTrue(v)) return [2];
    return [1];
  }

  // Density of one export: _density is set per file by exportRasterDensities;
  // otherwise the highest (the chunk grid is laid out at that density)
  function getImageDensity(settings) {
    if (settings._density) return settings._density;
    var d = getImageDensities(settings);
    return d[d.length - 1];
  }

  // name.ext -> name@2x.ext: the 2x file when exporting both densities
  function at2x(path) {
    var dot = path.lastIndexOf(".");
    return path.substring(0, dot) + "@2x" + path.substring(dot);
  }

  function cssImageSet(url1x, url2x) {
    // -webkit- form: unprefixed image-set needs Safari 17; Chrome and Firefox
    // accept both. Inside a CSS var an unsupported value shows no image at all.
    if (!url2x) return url1x;
    return "-webkit-image-set(" + url1x + " 1x, " + url2x + " 2x)";
  }

  // key of an image's CSS var; tagged layers repeat per artboard
  function getImgVarKey(imgId, ab, settings) {
    if (settings.tagPrefix) return imgId + "-" + getArtboardName(ab);
    return imgId;
  }

  // Exports a raster image once per density (1x as imgPath, 2x as name@2x)
  // tile: {id, varKey} of a chunk tile, so the panel can drop it if empty
  function exportRasterDensities(
    imgPath,
    ab,
    format,
    settings,
    cropRect,
    tile,
  ) {
    var ds = getImageDensities(settings);
    if (ds.length == 1) deleteFile(at2x(imgPath)); // stale from a "both" export
    if (!tile) warnIfLargeImage(ab, format, settings);
    forEach(ds, function (d) {
      var path = imgPath;
      if (ds.length > 1) {
        if (d == 2) path = at2x(imgPath);
      }
      exportRasterImage(
        path,
        ab,
        format,
        extend({}, settings, { _density: d }),
        cropRect,
        tile,
      );
    });
  }

  // Warns about one huge image. Not for tiles: a chunked image is decoded tile
  // by tile, which is the fix this warning is about.
  function warnIfLargeImage(ab, format, settings) {
    var abPos = convertAiBounds(ab.artboardRect);
    var k = getImageDensity(settings);
    // thresholds may be obsolete
    // webp gets the jpg limit: it's lossy and newer than the old 5MP png decode cap
    var warnThreshold =
      format == "jpg" || format == "webp" ? 32 * 1024 * 1024 : 5 * 1024 * 1024;
    var pixels = abPos.width * abPos.height * k * k;
    if (pixels > warnThreshold) {
      warn(
        "An output image contains ~" +
          Math.round(pixels / 1e6) +
          " million pixels -- this may cause problems on mobile devices",
      );
    }
  }

  // Export scale in percent (100 = 1 output px per point), as used by exportFile
  function getImageScale(ab, format, settings, imgPath) {
    // This constant is specified in the Illustrator Scripting Reference under ExportOptionsJPEG.
    var MAX_JPG_SCALE = 776.19;
    var abPos = convertAiBounds(ab.artboardRect);
    var imageScale;

    if (settings.image_width) {
      // fixed width (used for promo image output)
      imageScale = (100 * settings.image_width) / abPos.width;
    } else {
      imageScale = 100 * getImageDensity(settings);
    }

    if (format == "jpg" && imageScale > MAX_JPG_SCALE) {
      imageScale = MAX_JPG_SCALE;
      warn(
        (imgPath || "").split("/").pop() +
          " was output at a smaller size than desired because of a limit on jpg exports in Illustrator." +
          " If the file needs to be larger, change the image format to png which does not appear to have limits.",
      );
    }
    return imageScale;
  }

  // Tiles of a chunked image live in chunks/<name>-r<row>c<col>.<ext> next to
  // where the unchunked image would go
  function getChunkPath(outputPath, imgFile, r, c) {
    var dot = imgFile.lastIndexOf(".");
    var file =
      "chunks/" +
      imgFile.substring(0, dot) +
      "-r" +
      r +
      "c" +
      c +
      imgFile.substring(dot);
    return outputPath.substring(0, outputPath.lastIndexOf("/") + 1) + file;
  }

  // Delete tiles left by an earlier export, so a re-export with fewer tiles (or
  // with chunking turned off) doesn't leave stale files behind. Only this
  // format's extension, so a second image_format doesn't delete the first's.
  function removeChunkFiles(outputPath, imgFile) {
    var chunkPath = getChunkPath(outputPath, imgFile, "*", "*");
    var slash = chunkPath.lastIndexOf("/");
    var folder = new Folder(chunkPath.substring(0, slash));
    if (!folder.exists) return;
    forEach(folder.getFiles(chunkPath.substring(slash + 1)), function (f) {
      f.remove();
    });
  }

  // Exports a raster image as a grid of tiles no bigger than
  // image_chunk_width x image_chunk_height output px (#103), so browsers decode
  // tiles instead of one huge texture. Returns the tile divs' html, or null
  // when chunking is off or the image fits (the caller then exports it whole).
  // Tiles are background-image divs made by generateImageHtml, so each gets
  // the usual container-query CSS var and only the active breakpoint loads.
  // rect: AI bounds of the image (artboard, or a tagged layer's content).
  // layer: the tagged layer being exported; null = the artboard image.
  // Empty tiles are skipped here from item bounds; tiles that still come out
  // fully transparent (a sparse item spanning many tiles) are dropped by the
  // panel's alpha scan (rasterJobs.ts).
  function exportChunkedRaster(
    outputPath,
    imgFile,
    imgId,
    ab,
    format,
    settings,
    group,
    rect,
    layer,
  ) {
    var maxW = Number(settings.image_chunk_width) || 0;
    var maxH = Number(settings.image_chunk_height) || 0;
    if (maxW > 0 && maxW < 64) maxW = 64;
    if (maxH > 0 && maxH < 64) maxH = 64;
    var s = getImageScale(ab, format, settings, outputPath) / 100; // px per point
    var wPx = Math.round((rect[2] - rect[0]) * s);
    var hPx = Math.round((rect[1] - rect[3]) * s);
    // chunking is opt-in, so point people at it when an image is big enough to
    // benefit (the chunked images guide's ~4,000 px rule of thumb)
    if (!maxW && !maxH && Math.max(wPx, hPx) > 4096) {
      warnOnce(
        imgFile +
          " exports at " +
          wPx +
          " x " +
          hPx +
          ' px. Images this large are slow for browsers to decode; set image_chunk_width / image_chunk_height (e.g. 4096) to split them into tiles. See "Chunked images" in the ai2svelte docs.',
        "chunk-hint",
      );
    }
    // only skip empty areas when they'd be transparent anyway; a jpg (or
    // opaque png/webp) shows the artboard background there
    var transparent = format != "jpg" && isTrue(settings.image_transparent);

    // Seams (measured in Chromium and WebKit, see #103):
    // - Tiles sit on one shared grid, never trimmed per tile: the browser
    //   rounds each tile box to the pixel grid separately, so tiles in a row
    //   must share their top/bottom (a column its left/right) or a straight
    //   edge steps by 1px where it crosses a seam.
    // - Positions are insets (left/top/right/bottom), so both sides of a seam
    //   come from the same number and round to the same pixel.
    // - Opaque tiles overlap the next tile by ~1 CSS px, which hides the
    //   anti-aliased edge a transform (parallax) gives a seam. Transparent
    //   tiles meet edge to edge: an overlap draws soft pixels twice, a dark
    //   line along each seam and a dot where seams cross.
    // - Tile edges sit on the 16px JPEG block grid, so each tile compresses
    //   like the same area of the whole image would.
    // ponytail: transparent tiles under a sub-pixel translate can still show a
    // faint seam; will-change: transform on the animated element fixes it in
    // Chromium, nothing CSS-only does in WebKit.
    var SNAP = 16;
    var bleed = transparent ? 0 : Math.ceil(s);
    var cols = maxW && wPx > maxW ? Math.ceil(wPx / (maxW - bleed - SNAP)) : 1;
    var rows = maxH && hPx > maxH ? Math.ceil(hPx / (maxH - bleed - SNAP)) : 1;
    if (cols * rows < 2) return null;
    function edge(i, n, total) {
      return i >= n ? total : Math.round((i * total) / n / SNAP) * SNAP;
    }
    // finer than formatCssPct: seams on a 4000px-wide graphic need < 0.01px
    function pct(part, whole) {
      return roundTo((part / whole) * 100, 6) + "%";
    }
    var boundsList = [];
    if (transparent) {
      // artboard image: everything still visible (text, symbols and tagged
      // layers are hidden by now)
      forEach(layer ? [layer] : doc.layers, function (lyr) {
        if (!objectIsHidden(lyr)) collectContentBounds(lyr, boundsList, true);
      });
    }

    var firstTile = getChunkPath(outputPath, imgFile, 0, 0);
    var chunkFolder = new Folder(
      firstTile.substring(0, firstTile.lastIndexOf("/")),
    );
    ensureFolder(chunkFolder.fsName, "image chunks");
    deleteFile(outputPath); // stale unchunked image
    deleteFile(at2x(outputPath));

    var isBase = !isTaggedRasterPrefix(settings.tagPrefix);
    var html = "";
    var count = 0;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var x0 = edge(c, cols, wPx);
        var x1 = Math.min(wPx, edge(c + 1, cols, wPx) + bleed);
        var y0 = edge(r, rows, hPx);
        var y1 = Math.min(hPx, edge(r + 1, rows, hPx) + bleed);
        var tileRect = getRasterTileBounds(rect, [x0, y0, x1, y1], s);
        if (transparent) {
          var b = unionBoundsInRect(boundsList, tileRect);
          // nothing here: no file, no element. A sliver touching the cell's
          // edge (zero area) is nothing too. Plain ifs: ExtendScript evaluates
          // the right side of a || (b && c) even when a is true.
          if (!b) continue;
          if (b[2] <= b[0]) continue;
          if (b[1] <= b[3]) continue;
        }
        var tilePath = getChunkPath(outputPath, imgFile, r, c);
        var tileId = imgId + "-r" + r + "c" + c;
        progressBar.setDetail(
          "tile " + (r * cols + c + 1) + " of " + rows * cols,
        );
        exportRasterDensities(tilePath, ab, format, settings, tileRect, {
          id: tileId,
          varKey: getImgVarKey(tileId, ab, settings),
        });
        count++;
        hasChunkedImages = true;
        html +=
          "\t" +
          generateImageHtml(
            getChunkPath("", imgFile, r, c),
            tileId,
            nameSpace + "aiTile",
            "left:" +
              pct(x0, wPx) +
              ";top:" +
              pct(y0, hPx) +
              ";right:" +
              pct(wPx - x1, wPx) +
              ";bottom:" +
              pct(hPx - y1, hPx),
            ab,
            extend({}, settings, {
              noteAttributes: "",
              image_alt_text: "",
              // preload only the top row of the artboard image
              priority_fetch: isBase && r == 0 && settings.priority_fetch,
            }),
            group,
          ) +
          "\r";
      }
    }
    progressBar.setDetail("");
    message(
      imgFile + ": exported as " + count + " tiles (" + cols + "x" + rows + ")",
    );
    return html;
  }

  // Exports contents of active artboard as an image (without text, unless in test mode)
  // imgPath: full path of output file
  // ab: assumed to be active artboard
  // format: png, png24, jpg, webp
  //
  // cropRect: optional AI bounds to crop the export to (e.g. a tagged layer's
  //   content bounds). Scale is still derived from the full artboard so pixel
  //   density is unchanged; the artboard is temporarily shrunk for the export.
  function exportRasterImage(imgPath, ab, format, settings, cropRect, tile) {
    var imageScale = getImageScale(ab, format, settings, imgPath);
    var exportOptions, fileType;
    var dest = imgPath;

    if (format == "png") {
      fileType = ExportType.PNG8;
      exportOptions = new ExportOptionsPNG8();
      exportOptions.colorCount = settings.png_number_of_colors;
      exportOptions.transparency = isTrue(settings.image_transparent);
    } else if (format == "png24") {
      fileType = ExportType.PNG24;
      exportOptions = new ExportOptionsPNG24();
      exportOptions.transparency = isTrue(settings.image_transparent);
    } else if (format == "webp") {
      // no WebP ExportType: export a PNG24 beside the target; the panel encodes it
      fileType = ExportType.PNG24;
      exportOptions = new ExportOptionsPNG24();
      exportOptions.transparency = isTrue(settings.image_transparent);
      imgPath = imgPath + ".png";
    } else if (format == "jpg") {
      fileType = ExportType.JPEG;
      exportOptions = new ExportOptionsJPEG();
      exportOptions.qualitySetting = settings.image_quality;
    } else {
      warn("Unsupported image format: " + format);
      return;
    }

    exportOptions.horizontalScale = imageScale;
    exportOptions.verticalScale = imageScale;
    exportOptions.artBoardClipping = true;
    exportOptions.antiAliasing = false;

    // trim to content bounds by temporarily shrinking the artboard
    var origRect;
    if (cropRect) {
      origRect = ab.artboardRect;
      track("cropping artboard for image export", ab);
      ab.artboardRect = cropRect;
    }
    try {
      app.activeDocument.exportFile(new File(imgPath), fileType, exportOptions);
      if (format == "webp") {
        trackOutputFile(imgPath);
      } else {
        trackOutputFile(dest);
      }
    } finally {
      if (cropRect) {
        ab.artboardRect = origRect;
      }
    }
    // webp: the panel encodes it. png tiles: the panel drops fully transparent
    // ones and strips alpha from opaque png24s (whole images are skipped: too
    // big to decode in the panel). fsName: absolute OS path -- Node fs in the
    // panel can't expand ~ or ..; svelte is filled in once the file is written
    var queue = format == "webp";
    if (tile) {
      if (format != "jpg") queue = true;
    }
    if (queue) {
      rasterJobs.push({
        src: new File(imgPath).fsName,
        dest: new File(dest).fsName,
        format: format,
        quality: Number(settings.image_quality) || 80,
        tile: tile || null,
        svelte: null,
      });
    }
  }

  function makeTmpDocument(doc, ab) {
    // create temp document (pretty slow -- ~1.5s)
    var artboardBounds = ab.artboardRect;
    var doc2 = app.documents.add(
      DocumentColorSpace.RGB,
      doc.width,
      doc.height,
      1,
    );
    doc2.pageOrigin = doc.pageOrigin; // not sure if needed
    doc2.rulerOrigin = doc.rulerOrigin;
    // The following caused MRAP
    // doc2.artboards[0].artboardRect = ab.artboardRect;
    track("sizing temp document artboard from", ab);
    doc2.artboards[0].artboardRect = artboardBounds;
    return doc2;
  }

  // Copy contents of an artboard to a temporary document, excluding objects
  //   that are hidden by masks
  // items: Optional argument to copy specific layers or items (default is all layers in the doc)
  // Returns a newly-created document containing artwork to export, or null
  //   if no image should be created.
  //
  // TODO: grouped text is copied (but hidden). Avoid copying text in groups, for
  //   smaller SVG output.
  function copyArtboardForImageExport(ab, masks, items) {
    var layerMasks = filter(masks, function (o) {
        return !!o.layer;
      }),
      artboardBounds = ab.artboardRect,
      sourceItems = items || toArray(doc.layers),
      destLayer = doc.layers.add(),
      destGroup = doc.groupItems.add(),
      itemCount = 0,
      groupPos,
      group2,
      doc2;

    // an error below must not leave the temp layer in the user's document or
    // the temp document open (and active)
    try {
      destLayer.name = "ArtboardContent";
      destGroup.move(destLayer, ElementPlacement.PLACEATEND);
      forEach(sourceItems, copyLayerOrItem);

      // kludge: export empty documents if items argument is missing (assuming
      //    this is the main artboard image, which is needed to set the container size)
      if (itemCount > 0 || !items) {
        // need to save group position before copying to second document. Oddly,
        // the reported position of the original group changes after duplication
        groupPos = destGroup.position;
        doc2 = makeTmpDocument(doc, ab);
        track("copying to temp document", destGroup);
        group2 = destGroup.duplicate(
          doc2.layers[0],
          ElementPlacement.PLACEATEND,
        );
        group2.position = groupPos;
      }
    } catch (e) {
      try {
        if (doc2) doc2.close(SaveOptions.DONOTSAVECHANGES);
        doc.activate();
        destLayer.remove();
      } catch (e2) {
        // already gone: keep the original error
      }
      throw e;
    }
    doc.activate();
    // Removing the layer also removes destGroup (its only content) --
    // explicitly calling destGroup.remove() first can throw a PARM/MRAP
    // error for certain groups (e.g. ones with a transparency/opacity
    // mask or blend mode), even though the parent layer's cascading
    // removal of the same group does not.
    track("removing temp layer", destLayer);
    destLayer.remove();
    return doc2 ? { doc: doc2, itemCount: itemCount } : null;

    function copyLayer(lyr) {
      var mask;
      if (lyr.hidden) return; // ignore hidden layers
      mask = findLayerMask(lyr);
      if (mask) {
        copyMaskedLayerAsGroup(lyr, mask);
      } else {
        forEach(getSortedLayerItems(lyr), copyLayerOrItem);
      }
    }

    function removeHiddenItems(group) {
      // only remove text frames, for performance
      // TODO: consider checking all item types
      // TODO: consider checking subgroups (recursively)
      // FIX: convert group.textFrames to array to avoid runtime error 'No such element' in forEach()
      forEach(toArray(group.textFrames), removeItemIfHidden);
    }

    function removeItemIfHidden(item) {
      track("removing hidden text from copy", item);
      if (item.hidden) item.remove();
    }

    // Item: Layer (sublayer) or PageItem
    function copyLayerOrItem(item) {
      if (item.typename == "Layer") {
        copyLayer(item);
      } else {
        copyPageItem(item, destGroup);
      }
    }

    // TODO: locked objects in masked layer may not be included in mask.items array
    //   consider traversing layer in this function ...
    //   make sure doubly masked objects aren't copied twice
    function copyMaskedLayerAsGroup(lyr, mask) {
      var maskBounds = mask.mask.geometricBounds;
      var newMask, newGroup;
      if (!testBoundsIntersection(artboardBounds, maskBounds)) {
        return;
      }
      newGroup = doc.groupItems.add();
      newGroup.move(destGroup, ElementPlacement.PLACEATEND);
      forEach(mask.items, function (item) {
        copyPageItem(item, newGroup);
      });
      if (newGroup.pageItems.length > 0) {
        // newMask = duplicateItem(mask.mask, destGroup);
        // TODO: refactor
        track("duplicating layer mask", mask.mask);
        newMask = mask.mask.duplicate(destGroup, ElementPlacement.PLACEATEND);
        newMask.moveToBeginning(newGroup);
        newGroup.clipped = true;
      } else {
        newGroup.remove();
      }
    }

    // Remove opacity and multiply from an item and add to the item's
    // name property (exported as an SVG id). This prevents AI's SVG exporter
    // from converting these items to images. The styles are later parsed out
    // of the SVG id in reapplyEffectsInSVG().
    // Example names: Z--opacity50  Z--multiply--original-name
    // TODO: handle other styles that cause image conversion
    // (This trick does not work for many other effects, like drop shadows and
    //  styles added via the Appearance panel).
    function handleEffects(item) {
      if (item.typename === "GroupItem") {
        var subItems = item.pageItems;

        if (subItems.length) {
          forEach(subItems, function (subItem) {
            handleEffects(subItem);
          });
        }
      }

      var name = "";
      if (item.opacity && item.opacity < 100) {
        name += "-opacity" + item.opacity;
        item.opacity = 100;
      }
      if (item.blendingMode !== BlendModes.NORMAL) {
        name +=
          "-" +
          item.blendingMode.toString().replace("BlendModes.", "").toLowerCase();
        item.blendingMode = BlendModes.NORMAL;
      }
      if (name) {
        if (item.name) {
          name += "--" + item.name;
        }
        item.name = "Z-" + name;
      }
    }

    // Removes a copied group's children (recursively) that lie fully outside
    // the artboard. Clipping paths are kept so masks stay intact.
    function pruneOutsideArtboard(group) {
      var children = toArray(group.pageItems);
      for (var i = children.length - 1; i >= 0; i--) {
        var child = children[i];
        if (child.parent != group || child.clipping) continue;
        if (!testBoundsIntersection(child.geometricBounds, artboardBounds)) {
          try {
            track("pruning off-artboard item from copy", child);
            child.remove();
          } catch (e) {
            // an unremovable child just stays in the export (bigger file, still clipped by CSS)
            warn(
              "Kept off-artboard " +
                describeItem(child) +
                " in the SVG export -- " +
                e.message,
            );
          }
        } else if (child.typename == "GroupItem") {
          pruneOutsideArtboard(child);
        }
      }
    }

    function findLayerMask(lyr) {
      return find(layerMasks, function (o) {
        return o.layer == lyr;
      });
    }

    function copyPageItem(item, dest) {
      var excluded =
        // item.typename == 'TextFrame' || // text objects should be copied if visible
        !testBoundsIntersection(item.geometricBounds, artboardBounds) ||
        objectIsHidden(item) ||
        item.clipping;
      var copy;
      if (excluded) return;
      // Illustrator can throw a PARM/MRAP error when duplicating certain
      // GroupItems (or reading properties like .pageItems/.textFrames
      // right after duplicating one) -- catch it here so one bad item
      // doesn't crash the whole export.
      try {
        track("duplicating for image export", item);
        copy = item.duplicate(dest, ElementPlacement.PLACEATEND); //  duplicateItem(item, dest);
        if (copy.typename == "GroupItem") {
          // A group spanning several artboards passes the bounds test above
          // as a whole -- drop its descendants that miss this artboard, or
          // the SVG export carries every artboard's artwork.
          pruneOutsideArtboard(copy);
        }
        handleEffects(copy);
        itemCount++;
        if (copy.typename == "GroupItem") {
          removeHiddenItems(copy);
        }
      } catch (e) {
        warn(
          "Skipped " +
            describeItem(item) +
            ", which could not be copied for image export -- " +
            e.message,
        );
      }
    }
  }

  // Returns true if a file was created or else false (because svg document was empty);
  function exportSVG(ofile, ab, masks, items, settings) {
    var left = 0;
    var top = 0;
    //   Illustrator's SVG output contains all objects in a document (it doesn't
    //   clip to the current artboard), so we copy artboard objects to a temporary
    //   document for export.
    var parentArtboardBounds = convertAiBounds(ab.artboardRect);
    var width = parentArtboardBounds.width;
    var height = parentArtboardBounds.height;
    var exported = copyArtboardForImageExport(ab, masks, items);
    var opts = new ExportOptionsSVG();
    if (!exported) return false;
    var exportDoc = exported.doc;

    opts.embedAllFonts = false;
    opts.fontSubsetting = SVGFontSubsetting.None;
    opts.compressed = false;
    opts.documentEncoding = SVGDocumentEncoding.UTF8;
    opts.embedRasterImages = isTrue(settings.svg_embed_images);
    // SVG1_1 exports better for elements with opacity
    opts.DTD = SVGDTDVersion.SVG1_1;
    opts.cssProperties = SVGCSSPropertyLocation.PRESENTATIONATTRIBUTES;

    // SVGTINY* DTD variants:
    //  * Smaller file size (50% on one test file)
    //  * Convert raster/vector effects to external .png images (other DTDs use jpg)

    // the temp doc is closed even if the export throws, so a failed export
    // doesn't leave it open and active
    try {
      exportDoc.activate();

      // Illustrator's SVG exporter always sizes the <svg> to the artwork's
      // bounding box, not the artboard -- it trims whitespace no matter what
      // tagPrefix is set to. Run the same menu command for every export (not
      // just tagPrefix=="svg") so left/top/width/height reflect the real,
      // already-trimmed output for every format.
      // "Fit Artboard to artwork bounds" errors on a doc with no artwork (the
      // base-image export path creates an empty exportDoc for artboards with
      // no visible content) -- skip trimming and keep the full artboard bounds.
      if (exported.itemCount > 0) {
        try {
          app.executeMenuCommand("Fit Artboard to artwork bounds");
          var svgBounds = convertAiBounds(exportDoc.artboards[0].artboardRect);
          // trimming artboard repositions final artboard
          // to artwork's x, y -- keep these even when the artwork overflows
          // the parent artboard: the exported SVG file is trimmed to this same
          // bounding box regardless (see comment above), so reverting here
          // would leave left/top/width/height out of sync with the real file.
          // The root container's overflow:hidden (unless allow_overflow) crops
          // the overflowing part visually.
          left = svgBounds.left - parentArtboardBounds.left;
          top = svgBounds.top - parentArtboardBounds.top;
          width = svgBounds.width;
          height = svgBounds.height;
        } catch (e) {
          // "Fit Artboard to artwork bounds"/"undo" can throw on some artwork
          // (e.g. grouped items) -- fall back to untrimmed artboard bounds
          // rather than crashing the whole export.
          warn(
            "Could not trim SVG export to artwork bounds (" +
              e.message +
              ") -- using full artboard bounds instead.",
          );
          left = 0;
          top = 0;
          width = parentArtboardBounds.width;
          height = parentArtboardBounds.height;
        }
      }

      exportDoc.exportFile(new File(ofile), ExportType.SVG, opts);
    } finally {
      doc.activate();
      //exportDoc.pageItems.removeAll();
      exportDoc.close(SaveOptions.DONOTSAVECHANGES);
    }

    var response = {
      width: width,
      height: height,
      left: left,
      top: top,
    };

    return response;
  }

  //   function rewriteSampleSVG(path) {
  //     var svg = readFile(path);
  //     if (!svg) return;

  //     var newSVG = cropSVG(svg);
  //     saveTextFile(path, newSVG);
  //   }

  function rewriteSVGFile(path, id, settings, pageName, svgNotes) {
    var svg = readFile(path, null, warn);
    var selector;
    if (!svg) return;
    // replace id created by Illustrator (relevant for inline SVG)
    svg = svg.replace(/id="[^"]*"/, 'id="' + id + '"');
    // reapply opacity and multiply effects. Runs before the notes, because it
    // turns the "Z--opacity50--name" ids back into the names they're keyed by
    svg = reapplyEffectsInSVG(svg);
    if (svgNotes) svg = addNoteAttributesInSVG(svg, svgNotes);
    // prevent SVG strokes from scaling
    // (add element id to selector to prevent inline SVG from affecting other SVG on the page)
    selector = map(
      "rect,circle,path,line,polyline,polygon".split(","),
      function (name) {
        return "#" + id + " " + name;
      },
    ).join(", ");
    svg = injectCSSinSVG(
      svg,
      selector + " { vector-effect: non-scaling-stroke; }",
    );
    // remove images from filesystem and SVG file
    // removeImagesInSVG seems to be doing nothing
    // svg = removeImagesInSVG(svg, path);
    // fixes url path for images in SVG
    // uses settings.image_source_path to prepend to image hrefs
    if (!isTrue(settings.svg_embed_images)) {
      svg = checkForImagesInSVG(svg, pageName);
    }
    saveTextFile(path, svg);
  }

  // Add data-* attributes from item notes to the SVG elements made from them.
  // Illustrator builds ids from item names: spaces become "_", other
  // characters "_xHH_", and repeated names get a "_123_" suffix
  // Notes of the objects (not groups) in an :svg layer, keyed by item name
  // with spaces as "_". Illustrator only gives named objects an SVG id, so
  // unnamed objects with a note get a temporary name, pushed to `renamed` so
  // the caller can clear it after the export.
  // a function, not a var, so it's hoisted: getSvgNotes runs before this
  // part of main() would have assigned a var
  function isTmpSvgName(name) {
    return /^ai2snote-[0-9]+$/.test(name);
  }

  function getSvgNotes(layer, renamed) {
    var notes = {};
    forEachNotedItem(layer, false, function (item) {
      var attrs = getNoteDataAttributes(item.note);
      if (!attrs) return;
      if (!item.name) {
        item.name = "ai2snote-" + renamed.length;
        renamed.push(item);
      }
      notes[item.name.replace(/ /g, "_")] = " " + attrs.replace(/ $/, "");
    });
    return notes;
  }

  function addNoteAttributesInSVG(svg, svgNotes) {
    return svg.replace(/ id="([^"]+)"/g, function (str, id) {
      var name = id
        .replace(/_[0-9]+_$/, "")
        .replace(/_x([0-9A-F]{2})_/g, function (s, hex) {
          return String.fromCharCode(parseInt(hex, 16));
        })
        .replace(/ /g, "_");
      if (isTmpSvgName(name) && svgNotes[name]) {
        return svgNotes[name]; // drop the temporary id
      }
      return str + (svgNotes[name] || "");
    });
  }

  function reapplyEffectsInSVG(svg) {
    var rxp = /id="Z-(-[^"]+)"/g;
    var opacityRxp = /-opacity([0-9]+)/;
    // var blendRxp = /-multiply/;
    var blendRxp =
      /-(multiply|screen|color|overlay|darken|lighten|colordodge|colorburn|hardlight|softlight|difference|exclusion|hue|saturation|luminosity)\b/g;

    function replace(a, b) {
      var style = "",
        retn;

      var match;
      var tries = 0;
      var safeLimit = 1000; // prevent infinite loop
      while ((match = blendRxp.exec(b)) !== null && tries < safeLimit) {
        var mode = match[1].toLowerCase();
        if (mode == "softlight") {
          mode = "soft-light";
        } else if (mode == "hardlight") {
          mode = "hard-light";
        } else if (mode == "colordodge") {
          mode = "color-dodge";
        } else if (mode == "colorburn") {
          mode = "color-burn";
        }

        style += "mix-blend-mode:" + mode + ";";
        b = b.replace(match[0], ""); // remove from string to avoid matching again
        tries++;
      }

      if (opacityRxp.test(b)) {
        style += "opacity:" + parseOpacity(b) + ";";
        b = b.replace(opacityRxp, "");
      }
      retn = 'style="' + style + '"';
      if (b.indexOf("--") === 0) {
        // restore original id
        retn = 'id="' + b.substr(2) + '" ' + retn;
      }
      return retn;
    }

    function parseOpacity(str) {
      var found = str.match(opacityRxp);
      return parseInt(found[1]) / 100;
    }
    return svg.replace(rxp, replace);
  }

  function checkForImagesInSVG(content, pageName) {
    var regex = /<image\b[^>]*\bxlink:href="([^"]+)"/g;
    var match;
    var imgDir =
      "{ assetsPath.replace(new RegExp('/([^/.]+)$'), '/$1/') || '/' }" +
      settingsArg.settings.image_source_path;

    match = regex.exec(content);

    if (match !== null) {
      warn(
        "SVG contains linked images that require external image files. Use svg_embed_images setting to embed images in the SVG.",
      );
    }

    if (match !== null && match[1]) {
      var ct = content;
      ct = ct.replace(/\bxlink:href="([^"]+)"/g, function (_, href) {
        return `xlink:href="${imgDir}tagged/${pageName}/${href}"`;
      });
      return ct;
    } else {
      return content;
    }
  }

  // Note: stopped wrapping CSS in CDATA tags (caused problems with NYT cms)
  // TODO: check for XML reserved chars
  function injectCSSinSVG(content, css) {
    var style = "<style>\n" + css + "\n</style>";
    return content.replace("</svg>", style + "\n</svg>");
  }

  // ===================================
  // ai2svelte output generation functions
  // ===================================

  function generateArtboardDiv(ab, group, settings) {
    var id = nameSpace + getArtboardUniqueName(ab, settings);
    var classname = nameSpace + "artboard";
    var widthRange = getArtboardWidthRange(ab, group, settings);
    var visibleRange = getArtboardVisibilityRange(ab, group, settings);
    var abBox = convertAiBounds(ab.artboardRect);
    var aspectRatio = abBox.width / abBox.height;
    var inlineStyle = "";
    var html = "";

    // Set size of graphic using inline CSS
    if (widthRange[0] == widthRange[1]) {
      // fixed width
      // inlineSpacerStyle += "width:" + abBox.width + "px; height:" + abBox.height + "px;";
      inlineStyle +=
        "width:" + abBox.width + "px; height:" + abBox.height + "px;";
    } else {
      if (widthRange[0] > 0) {
        inlineStyle += "min-width: " + widthRange[0] + "px;";
      }
      if (widthRange[1] < Infinity) {
        inlineStyle += "max-width: " + widthRange[1] + "px;";
      }
    }

    inlineStyle += "aspect-ratio: " + abBox.width / abBox.height + ";";

    if (isFalse(settings.include_resizer_css)) {
      if (visibleRange[1] < Infinity) {
        html +=
          "\t{#if aiBoxWidth && (aiBoxWidth >= " +
          visibleRange[0] +
          " && aiBoxWidth < " +
          (Number(visibleRange[1]) + 1) +
          ")}";
      } else {
        html += "\t{#if aiBoxWidth && (aiBoxWidth >= " + visibleRange[0] + ")}";
      }

      html += "\r";
    }

    html +=
      '\t<div id="' +
      id +
      '" class="' +
      classname +
      '" style="' +
      inlineStyle +
      '"';
    html += ' data-aspect-ratio="' + roundTo(aspectRatio, 3) + '"';
    if (isTrue(settings.include_resizer_widths)) {
      html += ' data-min-width="' + visibleRange[0] + '"';
      if (visibleRange[1] < Infinity) {
        html += ' data-max-width="' + visibleRange[1] + '"';
      }
    }
    html += ">\r";
    return html;
  }

  function generateArtboardCss(ab, group, cssRules, settings) {
    var abId = "#" + nameSpace + getArtboardUniqueName(ab, settings);
    var css = "";

    if (isTrue(settings.include_resizer_css)) {
      css += formatCssRule(abId, {
        position: "relative",
        overflow: "hidden",
        display: "none",
      });
    } else if (isFalse(settings.include_resizer_css)) {
      css += formatCssRule(abId, {
        position: "relative",
        overflow: "hidden",
      });
    }

    // classes for paragraph and character styles
    forEach(cssRules, function (cssBlock) {
      css += abId + " " + cssBlock;
    });
    return css;
  }

  // Get CSS styles that are common to all generated content
  function generatePageCss(containerId, group, settings) {
    var css = "";
    var blockStart = "#" + containerId;

    if (isTrue(settings.include_resizer_css) && group.artboards.length > 1) {
      css += formatCssRule(blockStart, {
        "container-type": "inline-size",
        "container-name": containerId,
      });
    }

    if (settings.max_width) {
      css += formatCssRule(blockStart, {
        "max-width": settings.max_width + "px",
      });
    }

    if (isTrue(settings.center_html_output)) {
      css += formatCssRule(
        blockStart + ",\r" + blockStart + " ." + nameSpace + "artboard",
        { margin: "0 auto" },
      );
    }

    var cssObj;

    switch (settings.fit_mode) {
      case "cover":
        cssObj = {
          margin: "0 auto",
          "min-height": "100%",
          "min-width": "unset !important",
          "max-width": "unset !important",
          top: "50%",
          left: "50%",
          transform: "translate(-50%, -50%)",
        };
        css += formatCssRule(
          blockStart + " ." + nameSpace + "artboard",
          cssObj,
        );
        break;
      case "height":
        cssObj = {
          margin: "0 auto",
          height: "100%",
          "min-width": "unset !important",
          "max-width": "unset !important",
        };

        if (!isTrue(settings.allow_overflow)) {
          cssObj["top"] = "50%";
          cssObj["left"] = "50%";
          cssObj["transform"] = "translate(-50%, -50%)";
          cssObj["position"] = "absolute";
        }

        css += formatCssRule(
          blockStart + " ." + nameSpace + "artboard",
          cssObj,
        );
        break;
      default:
        break;
    }

    // if (isTrue(settings.fit_mode == "cover")) {
    //   var cssObj = {
    //     margin: "0 auto",
    //     "min-height": "100%",
    //     "min-width": "unset !important",
    //     "max-width": "unset !important",
    //     top: "50%",
    //     left: "50%",
    //     transform: "translate(-50%, -50%)",
    //   };

    //   css += formatCssRule(blockStart + " ." + nameSpace + "artboard", cssObj);
    // }

    if (settings.alt_text) {
      css += formatCssRule(blockStart + " ." + nameSpace + "aiAltText", {
        position: "absolute",
        left: "-10000px",
        width: "1px",
        height: "1px",
        overflow: "hidden",
        "white-space": "nowrap",
      });
    }

    if (settings.clickable_link !== "") {
      css += formatCssRule(blockStart + " ." + nameSpace + "ai2svelteLink", {
        display: "block",
      });
    }

    // default <p> styles
    css += formatCssRule(blockStart + " p", { margin: "0" });
    if (isTrue(settings.testing_mode)) {
      css += formatCssRule(blockStart + " p", {
        color: "rgba(209, 0, 0, 0.5) !important",
      });
    }

    css += formatCssRule(blockStart + " ." + nameSpace + "aiAbs", {
      position: "absolute",
    });

    // The box's container-type makes it a stacking context, so mix-blend-mode
    // inside it can't see the page. Paint the artboard (like Illustrator's
    // white artboard) so blends over transparent SVG/PNG areas match a JPG.
    var abBackground = trim(String(settings.artboard_background || ""));
    if (abBackground && abBackground != "none") {
      css += formatCssRule(blockStart + " ." + nameSpace + "artboard", {
        "background-color": abBackground,
      });
    }

    css += formatCssRule(blockStart + " ." + nameSpace + "aiImg", {
      position: "absolute",
      top: "0",
      display: "block",
      width: settings.image_format == "svg" ? "100%" : "100% !important",
      height: "100%",
      "background-size": "contain",
      "background-repeat": "no-repeat",
    });

    // tiles of a chunked image (exportChunkedRaster); 100% 100% rather than
    // contain so overlapping seam pixels line up exactly
    if (hasChunkedImages) {
      css += formatCssRule(blockStart + " ." + nameSpace + "aiTile", {
        position: "absolute",
        display: "block",
        "background-size": "100% 100%",
        "background-repeat": "no-repeat",
      });
    }

    css += formatCssRule(blockStart + " ." + getSymbolClass(), {
      position: "absolute",
      "box-sizing": "border-box",
    });

    css += formatCssRule(blockStart + " ." + nameSpace + "aiPointText p", {
      "white-space": "nowrap",
    });

    if (
      (isTrue(settings.fit_mode == "height") ||
        isTrue(settings.fit_mode == "cover")) &&
      isFalse(settings.allow_overflow)
    ) {
      css += formatCssRule(blockStart, {
        height: "100%",
        width: "100%",
        overflow: "hidden",
        position: "relative",
      });
    } else if (
      (isTrue(settings.fit_mode == "height") ||
        isTrue(settings.fit_mode == "cover")) &&
      isTrue(settings.allow_overflow)
    ) {
      css += formatCssRule(blockStart, {
        height: "100%",
        position: "relative",
      });
    }

    if (isTrue(settings.include_resizer_css)) {
      // add container queries for each artboard
      css += blockStart + " {\r";
      css += "\twidth: 100%;\r";
      css += "\tcontainer-type: inline-size;\r";

      forEachUsableArtboard(function (ab) {
        var id = nameSpace + getDocumentArtboardName(ab);
        var visibleRange = getArtboardVisibilityRange(ab, group, settings);

        if (visibleRange[1] < Infinity) {
          css +=
            "\t@container (min-width: " +
            visibleRange[0] +
            "px) and (max-width: " +
            visibleRange[1] +
            "px) {\r";
        } else {
          css += "\t@container (min-width: " + visibleRange[0] + "px) {\r";
        }

        css += "\t\t#" + id + " {\r";
        css += "\t\t\tdisplay: block !important;\r";

        for (var key in imgVars) {
          if (Object.prototype.hasOwnProperty.call(imgVars, key)) {
            if (imgVars[key].artboardId === id) {
              css += "\t\t\t#" + imgVars[key].id + " {\r";
              css += "\t\t\t\tbackground-image: var(--" + key + ");\r";
              css += "\t\t\t}\r";
            }
          }
        }

        css += "\t\t}\r";
        css += "\t}\r";
      });

      css += "}\r";
    }

    return css;
  }

  function addTextBlockContent(output, content) {
    var customCss = content.css
      ? String(content.css).replace(/^\s+/, "").replace(/\s+$/, "")
      : "";
    if (customCss) {
      output.css += "\r/* Custom CSS */\r" + customCss + "\r";
    }
    if (content["html-before"]) {
      output.html +=
        "<!-- Custom HTML -->\r" +
        content["html-before"].join("\r") +
        "\r" +
        output.html +
        "\r";
    }
    if (content["html-after"]) {
      output.html +=
        "\r<!-- Custom HTML -->\r" + content["html-after"].join("\r") + "\r";
    }
    // deprecated
    if (content.html) {
      output.html +=
        "\r<!-- Custom HTML -->\r" + content.html.join("\r") + "\r";
    }
    // TODO: assumed JS contained in <script> tag -- verify this?
    if (content.js) {
      output.js += "\r<!-- Custom JS -->\r" + content.js.join("\r") + "\r";
    }
  }

  function addArtboardChangeEffect(settings) {
    let resizerArtboards =
      "\t\t\tconst currentArtboard = allArtboards.filter((artboard) => {\r" +
      "\t\t\t\tconst minWidth = parseFloat(artboard.dataset.minWidth);\r" +
      "\t\t\t\tconst maxWidth = parseFloat(artboard.dataset.maxWidth) || Infinity;\r" +
      "\t\t\t\treturn minWidth <= aiBoxWidth && maxWidth >= aiBoxWidth;\r" +
      "\t\t\t})[0];\r";

    let nonResizerArtboards =
      "\t\t\tconst currentArtboard = aiBox.querySelectorAll('.g-artboard')[0];\r";

    let resizerBlock = "";

    if (isTrue(settings.include_resizer_css)) {
      resizerBlock = resizerArtboards;
    } else {
      resizerBlock = nonResizerArtboards;
    }

    let effectCode =
      "\t$effect(() => {\r" +
      "\t\tif (aiBoxWidth && onArtboardChange) {\r" +
      resizerBlock +
      "\t\t\tif (currentArtboard?.id !== activeArtboard?.id) {\r" +
      "\t\t\t\tactiveArtboard = untrack(() => currentArtboard);\r" +
      "\t\t\t\tonArtboardChange(activeArtboard);\r" +
      "\t\t\t}\r" +
      "\t\t}\r" +
      "\t});\r";
    return effectCode;
  }

  // ES3 way to get Object.keys().length
  function getObjectKeyCount(obj) {
    var count = 0;

    for (var key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        count++;
      }
    }
    return count;
  }

  function warnSkippedTranslationSummary() {
    if (!textTranslationsEnabled) return;
    var unmatched = 0;
    var notEmitted = 0;
    var messages = textTranslationStore.messages || [];
    for (var i = 0; i < messages.length; i++) {
      var message = messages[i];
      if (!hasSavedTranslations(message)) continue;
      var found = false;
      for (var signature in frameGroupSignatures) {
        if (
          Object.prototype.hasOwnProperty.call(
            frameGroupSignatures,
            signature,
          ) &&
          frameGroupSignatures[signature] === message.signature
        ) {
          found = true;
          break;
        }
      }
      if (!found) {
        unmatched++;
      } else if (!usedTranslationMessages[message.id]) {
        notEmitted++;
      }
    }
    if (unmatched || notEmitted) {
      var reasons = [];
      if (unmatched) reasons.push(unmatched + " unmatched or rotated");
      if (notEmitted) {
        reasons.push(
          notEmitted +
            " not emitted as editable text (for example SVG, raster or image-only output)",
        );
      }
      warnOnce(
        "Some saved translations were not included: " +
          reasons.join(", ") +
          ". Check that source text still matches and inspect the output-layer type.",
        "translation-groups-skipped",
      );
    }
  }

  function getOutputTranslationDictionary() {
    warnSkippedTranslationSummary();
    var dictionary = {};
    for (var i = 0; i < textTranslationStore.languages.length; i++) {
      var language = textTranslationStore.languages[i];
      if (language === sourceLanguage) continue;
      dictionary[language] = {};
      for (var id in usedTranslationMessages) {
        if (!Object.prototype.hasOwnProperty.call(usedTranslationMessages, id))
          continue;
        var translated = usedTranslationMessages[id].translations[language];
        if (translated && translated.length > 0) {
          dictionary[language][id] = translated;
        }
      }
    }
    return dictionary;
  }

  // generates <script> code
  function generateSvelteScript(group, settings) {
    if (contains(docSettings.snippetProps || [], "lang")) {
      error(
        'The snippet prop "lang" conflicts with ai2svelte\'s generated lang prop. Rename the snippet prop before exporting.',
      );
    }
    var script = "<script>\r";

    script +=
      "\tlet { assetsPath = '/', onAiMounted = null, onArtboardChange = null, lang = " +
      safeJsonLiteral(sourceLanguage);

    if (getObjectKeyCount(docSettings.snippetProps) > 0) {
      script += ", " + docSettings.snippetProps.join(", ");
    }

    if (
      (getObjectKeyCount(taggedTextLayers.text) > 0 ||
        getObjectKeyCount(taggedTextLayers.htext) > 0) &&
      isTrue(settings.override_text)
    ) {
      script += ", taggedText = {text: {}, htext: {}}";
      script += ", debugTaggedText = false";
    }

    if (isTrue(settings.allow_overflow)) {
      script += ", artboardWidth = $bindable(undefined)";
    }

    // how far from the viewport lazy images start loading, and the element
    // they're measured against (null = viewport); read once, when the first
    // image mounts. lazyMargin can't reach past a clipping ancestor (overflow,
    // contain: paint): there the host calls reveal() (see lazyScript.js)
    if (hasLazyImages) {
      script += ", lazyMargin = '50% 50%', lazyRoot = null";
    }

    script += " } = $props();\r\r";

    script += "\timport { onMount, untrack } from 'svelte';\r\r";
    if (textTranslationsEnabled) {
      script += "\t// Text translations\r";
      var sourceLanguageName = translationRuntimeName("SourceLanguage");
      var translationDataName = translationRuntimeName("Data");
      var configuredLanguagesName = translationRuntimeName(
        "ConfiguredLanguages",
      );
      var resolveLanguageName = translationRuntimeName("ResolveLanguage");
      var resolvedLanguageName = translationRuntimeName("ResolvedLanguage");
      var getTranslationName = translationRuntimeName("GetTextTranslation");
      var translationLinesName = translationRuntimeName("Lines");
      script +=
        "\tconst " +
        sourceLanguageName +
        " = " +
        safeJsonLiteral(sourceLanguage) +
        ";\r";
      script +=
        "\tconst " +
        translationDataName +
        " = " +
        prettyTranslationData(getOutputTranslationDictionary()) +
        ";\r";
      script +=
        "\tconst " +
        configuredLanguagesName +
        " = " +
        safeJsonLiteral(textTranslationStore.languages) +
        ";\r";
      script +=
        "\t" +
        translationLanguageResolverSource(
          resolveLanguageName,
          sourceLanguageName,
          configuredLanguagesName,
        ) +
        "\r" +
        "\tlet " +
        resolvedLanguageName +
        " = $derived(" +
        resolveLanguageName +
        "(lang));\r" +
        "\tfunction " +
        getTranslationName +
        "(id) {\r" +
        "\t\tconst language = " +
        translationDataName +
        "[" +
        resolvedLanguageName +
        "];\r" +
        "\t\treturn language && language[id] && language[id].length ? language[id] : null;\r" +
        "\t}\r" +
        "\tfunction " +
        translationLinesName +
        "(segments) {\r" +
        "\t\tconst lines = [[]];\r" +
        "\t\tfor (let i = 0; i < segments.length; i++) {\r" +
        "\t\t\tconst segment = segments[i];\r" +
        "\t\t\tconst text = String(segment.text);\r" +
        "\t\t\tlet start = 0;\r" +
        "\t\t\tlet next = text.indexOf('\\n', start);\r" +
        "\t\t\twhile (next >= 0) {\r" +
        "\t\t\t\tlines[lines.length - 1].push({ text: text.slice(start, next), styleKey: segment.styleKey });\r" +
        "\t\t\t\tlines.push([]);\r" +
        "\t\t\t\tstart = next + 1;\r" +
        "\t\t\t\tnext = text.indexOf('\\n', start);\r" +
        "\t\t\t}\r" +
        "\t\t\tlines[lines.length - 1].push({ text: text.slice(start), styleKey: segment.styleKey });\r" +
        "\t\t}\r" +
        "\t\treturn lines;\r" +
        "\t}\r";
      for (
        var styleMapIndex = 0;
        styleMapIndex < translationStyleMaps.length;
        styleMapIndex++
      ) {
        script +=
          "\tconst " +
          translationStyleMaps[styleMapIndex].name +
          " = " +
          safeJsonLiteral(translationStyleMaps[styleMapIndex].map) +
          ";\r";
      }
    }
    script += "\r";
    script += "\tlet processedPath = $derived(\r";
    script +=
      "\t\tassetsPath.replace(new RegExp('/([^/.]+)$'), '/$1/') || '/',\r";
    script += "\t);\r\r";
    script += "\tlet aiBox;\r";

    if (isTrue(settings.allow_overflow)) {
      script += "\tlet screenWidth = $state(0);\r";
      script += "\tlet aiBoxWidth = $derived(artboardWidth ?? screenWidth);\r";
    } else {
      script += "\tlet aiBoxWidth = $state(undefined);\r";
    }

    script += isTrue(settings.include_resizer_css)
      ? "\tlet allArtboards = $state([]);\r"
      : "";
    script += "\tlet activeArtboard = $state(undefined);\r";
    // use_lazy_loader: see lazyScript.js
    if (hasLazyImages) {
      script += LAZY_SCRIPT;
    }
    script += "\r\tonMount(() => {\r";
    if (isTrue(settings.include_resizer_css)) {
      script +=
        "\t\tallArtboards = Array.from(aiBox.querySelectorAll('" +
        "." +
        nameSpace +
        "artboard" +
        "'));\r";
    }
    script += "\t\tonAiMounted?.();\r";
    script += "\t});\r\r";
    script += addArtboardChangeEffect(settings);
    script += "</script>\r";

    return script;
  }

  // CSS for tagged text debugging
  function setTaggedTextCSS() {
    let css = "";

    css = [
      "." + nameSpace + "taggedText:empty::before {",
      "\tcontent: attr(data-tagged-type);",
      "\tpadding: 0px 4px;",
      "\tfont-size: 0.6rem;",
      "\tfont-style: normal;",
      "\tcolor: #fff;",
      "\tbackground-color: #ee0000;",
      "\tdisplay: block;",
      "\tfont-weight: 800;",
      "\tvisibility: var(--debug-tagged-text, hidden);",
      "}",
      "." + nameSpace + "taggedText:empty::after {",
      "\tcontent: attr(data-tagged-prop);",
      "\tpadding: 0px 4px;",
      "\tfont-size: 0.8rem;",
      "\tfont-style: normal;",
      "\tcolor: #fff;",
      "\tfont-weight: 500;",
      "\tvisibility: var(--debug-tagged-text, hidden);",
      "}",
      "." + nameSpace + "taggedText:empty {",
      "\tbackground-color: #440000;",
      "\toutline: 2px solid #ee0000;",
      "\tvisibility: var(--debug-tagged-text, hidden);",
      "}",
      "." + nameSpace + "taggedText:not(:empty)::before {",
      "\tcontent: attr(data-tagged-type);",
      "\tposition: absolute;",
      "\twidth: calc(100% + 4px);",
      "\ttransform: translateY(-100%) translateX(-2px);",
      "\tpadding: 0px 4px;",
      "\tfont-size: 0.6rem;",
      "\tfont-style: normal;",
      "\tcolor: #fff;",
      "\tbackground-color: black;",
      "\tdisplay: block;",
      "\tfont-weight: 800;",
      "\tvisibility: var(--debug-tagged-text, hidden);",
      "\tbox-sizing: border-box;",
      "}",
      "." + nameSpace + "taggedText {",
      "\toutline: var(--debug-stroke, 0px) solid black;",
      "}",
    ].join("\n");

    return css;
  }

  function setTaggedTextComments() {
    let comment = "\r<!--\r\r";
    comment += "TAGGED TEXT PROPS\r\r";

    comment += "taggedText={\r";
    comment += JSON.stringify(taggedTextLayers, null, 2) + "\r";
    comment += "}\r\r";
    comment += "-->\r";

    return comment;
  }

  // Wrap content HTML in a <div>, add styles and resizer script, write to a file
  function generateOutputHtml(content, group, settings) {
    var pageName = settings.project_name || group.groupName;
    var linkSrc = settings.clickable_link || "";
    var containerId = getGroupContainerId(pageName);
    var responsiveJs = "";
    var altTextId = containerId + "-img-desc";
    var textForFile, html, js, css, commentBlock;
    var htmlFileDestinationFolder, htmlFileDestination;
    var containerClasses = "ai2svelte";
    var debugTaggedTextVariable;
    var taggedTextCSS = "";
    var comments = "";

    // accessibility features
    var ariaAttrs = "";
    if (settings.aria_role) {
      ariaAttrs += ' role="' + settings.aria_role + '"';
    }
    if (settings.alt_text) {
      ariaAttrs += ' aria-describedby="' + altTextId + '"';
    }

    progressBar.setTitle("Writing HTML output...");

    commentBlock =
      "<!-- Generated by ai2svelte v" +
      scriptVersion +
      " - " +
      getDateTimeStamp() +
      " -->\r" +
      "<!-- ai file: " +
      doc.name +
      " -->\r";

    // SCRIPT
    html = generateSvelteScript(group, settings);

    html += "\r";

    if (isTrue(settings.priority_fetch)) {
      html += "<svelte:head>\r";
      for (let i = 0; i < priorityFetches.length; i++) {
        html += "\t" + priorityFetches[i] + "\r";
      }
      html += "</svelte:head>\r\r";
    }

    if (
      (getObjectKeyCount(taggedTextLayers.text) > 0 ||
        getObjectKeyCount(taggedTextLayers.htext) > 0) &&
      isTrue(settings.override_text)
    ) {
      debugTaggedTextVariable =
        "style:--debug-tagged-text={debugTaggedText ? 'visible' : 'hidden'}\r\t" +
        "style:--debug-stroke={debugTaggedText ? '2px' : '0px'}";

      taggedTextCSS = setTaggedTextCSS();

      comments += setTaggedTextComments();

      message(
        "Your document contains tagged text layers. Check comments in the file to grab a quick prop.",
      );
    }

    var rootBindings = "";
    var rootLanguageBinding = textTranslationsEnabled
      ? "lang={" + translationRuntimeName("ResolvedLanguage") + "}"
      : "lang={lang}";

    html += generateTranslationSnippets();

    if (isTrue(settings.allow_overflow)) {
      html += "<svelte:window bind:innerWidth={screenWidth} />\r\r";
      rootBindings = "bind:this={aiBox}";
    } else {
      rootBindings = "bind:this={aiBox} bind:clientWidth={aiBoxWidth}";
    }

    var bgVars = [];

    for (var key in imgVars) {
      if (Object.prototype.hasOwnProperty.call(imgVars, key)) {
        var v = imgVars[key];
        var url2x = "";
        if (v.src2x) url2x = 'url("$' + v.src2x + '")';
        var value = "`" + cssImageSet('url("$' + v.src + '")', url2x) + "`";
        // lazy: set the var only once the image nears the viewport (see the
        // IntersectionObserver in generateSvelteScript)
        if (v.lazy) value = 'seen["' + v.id + '"] ? ' + value + " : null";
        // no ";" after the }: Svelte would make it part of the value, and
        // style.setProperty rejects it, so the var could never update after mount
        bgVars.push("style:--" + key + "={" + value + "}");
      }
    }

    // HTML
    html +=
      '<div id="' +
      containerId +
      '" class="' +
      containerClasses +
      '"' +
      ariaAttrs +
      " " +
      rootBindings +
      " " +
      rootLanguageBinding +
      (debugTaggedTextVariable ? " " + debugTaggedTextVariable : "") +
      (bgVars.length > 0 ? "\r\t" + bgVars.join("\r\t") + "\r" : "") +
      ">\r";

    if (settings.alt_text) {
      html +=
        '<div class="' +
        nameSpace +
        'aiAltText" id="' +
        altTextId +
        '">' +
        escapeSvelteText(settings.alt_text) +
        "</div>\r";
    }
    if (linkSrc) {
      // optional link around content
      html +=
        '\t<a class="' + nameSpace + 'ai2svelteLink" href="' + linkSrc + '">\r';
    }

    html += content.html;

    if (linkSrc) {
      html += "\t</a>\r";
    }
    html += "</div>\r";

    // CSS
    css = '<style lang="scss">\r';
    // @use must precede every other rule, so hoist it for shadow mixins
    if (content.css.indexOf("color.alpha(") > -1) {
      css += '@use "sass:color";\r';
    }

    css +=
      generatePageCss(containerId, group, settings) +
      content.css +
      (taggedTextCSS ? taggedTextCSS + "\r" : "") +
      "</style>\r";

    // JS
    js = content.js + responsiveJs;

    textForFile =
      commentBlock +
      css +
      "\r" +
      html +
      (js ? "\r" + js : "") +
      comments +
      "\r<!-- End ai2svelte" +
      " - " +
      getDateTimeStamp() +
      " -->\r";

    textForFile = applyTemplate(textForFile, settings);

    htmlFileDestinationFolder = docPath + settings.html_output_path;

    checkForOutputFolder(htmlFileDestinationFolder, "html_output_path");
    htmlFileDestination = htmlFileDestinationFolder + pageName + ".svelte";

    // write file
    saveTextFile(htmlFileDestination, textForFile);
    trackOutputFile(htmlFileDestination);
    var svelteFsName = new File(htmlFileDestination).fsName;
    forEach(rasterJobs, function (job) {
      if (!job.svelte) job.svelte = svelteFsName;
    });
  }

  function trackOutputFile(path) {
    var filePath = new File(path).fsName;
    for (var i = 0; i < outputFiles.length; i++) {
      if (outputFiles[i] == filePath) return;
    }
    outputFiles.push(filePath);
  }
}
