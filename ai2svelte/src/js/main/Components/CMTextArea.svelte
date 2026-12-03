<script lang="ts">
  import { myTheme } from "../utils/utils";
  import { basicSetup } from "codemirror";
  import {
    Annotation,
    Compartment,
    Prec,
    Transaction,
    EditorState,
  } from "@codemirror/state";
  import { EditorView, keymap } from "@codemirror/view";
  import type { EditorViewConfig } from "@codemirror/view";
  import {
    autocompletion,
    type CompletionSource,
  } from "@codemirror/autocomplete";
  import {
    insertNewlineAndIndent,
    indentLess,
    defaultKeymap,
    indentMore,
  } from "@codemirror/commands";
  import { searchKeymap } from "@codemirror/search";
  import { lintGutter, linter, type Diagnostic } from "@codemirror/lint";
  import { sass } from "@codemirror/lang-sass";
  import { StreamLanguage } from "@codemirror/language";
  import { properties } from "@codemirror/legacy-modes/mode/properties";
  import { vsCodeDark, vsCodeLight } from "@fsegurai/codemirror-theme-bundle";
  import { untrack } from "svelte";
  import { userData } from "../state.svelte";
  import { getSCSSLanguageService } from "vscode-css-languageservice";
  import { TextDocument } from "vscode-languageserver-textdocument";

  let editorEle: HTMLElement | undefined = $state();

  interface Props {
    editor?: EditorView | undefined;
    textValue: string;
    type: string;
    onUpdate?: (value: string) => void;
    autoCompletionTokens?: {
      label: string;
      type: string;
      info: string;
      default?: string | null;
    }[];
    readonly?: boolean;
    ownerKey?: string;
  }

  interface tokenType {
    label: string;
    type: string;
    info: string;
    default?: string | null;
  }
  type tokenTypeArray = tokenType[];

  let {
    editor = $bindable(),
    textValue = $bindable(),
    type = "yaml",
    onUpdate = $bindable(() => {}),
    autoCompletionTokens,
    readonly = false,
    ownerKey = "",
  }: Props = $props();

  const themeConfig = new Compartment();
  const externalUpdate = Annotation.define<boolean>();

  let customCompletions: CompletionSource;

  function setupAutoCompletions(tokens: tokenTypeArray) {
    // Create completion source
    customCompletions = (context) => {
      let word = context.matchBefore(/\w*/);
      if (!word || (word.from == word.to && !context.explicit)) {
        return null;
      }

      return {
        from: word.from,
        options: tokens.map((token) => ({
          label: token.label,
          type: token.type,
          info: `${token.info}\nDefault: ${token.default ?? "(blank)"}`,
        })),
      };
    };
  }

  function getTheme(theme: string) {
    const palette = theme == "dark" ? vsCodeDark : vsCodeLight;
    return palette;
  }

  function changeTheme(theme: string) {
    editor?.dispatch({
      effects: themeConfig.reconfigure([getTheme(theme)]),
    });
  }

  function setupLinter() {
    const cssLinter = linter((view: EditorView) => {
      const document = TextDocument.create(
        "file.scss",
        "scss",
        1,
        view.state.doc.toString(),
      );

      const scssService = getSCSSLanguageService();
      const stylesheet = scssService.parseStylesheet(document);
      const scssDiagnostics = scssService.doValidation(document, stylesheet);

      const diagnostics: Diagnostic[] = [];

      scssDiagnostics.forEach((message) => {
        const fromCol = message.range.start.character ?? 0;
        const toCol = message.range.end.character ?? fromCol;
        diagnostics.push({
          from:
            view.state.doc.line(message.range.start.line + 1).from + fromCol,
          to: view.state.doc.line(message.range.end.line + 1).from + toCol,
          severity: message.severity === 1 ? "error" : "warning",
          message: message.message,
        });
      });

      return diagnostics;
    });

    return cssLinter;
  }

  $effect(() => {
    if (userData.theme) {
      changeTheme(userData.theme);
    }
  });

  $effect(() => {
    const owner = ownerKey;
    const initialText = untrack(() => textValue);
    const notifyUpdate = untrack(() => onUpdate);
    const isReadonly = readonly;
    const mode = type;
    let active = true;
    if (autoCompletionTokens) {
      setupAutoCompletions(autoCompletionTokens);
    }

    const updateListener = EditorView.updateListener.of((cmUpdate) => {
      if (!active || readonly || owner !== ownerKey || !cmUpdate.docChanged)
        return;
      if (cmUpdate.transactions.some((tr) => tr.annotation(externalUpdate)))
        return;
      const value = cmUpdate.state.doc.toString();
      if (value !== textValue) {
        textValue = value;
        notifyUpdate(value);
      }
    });

    const view = new EditorView({
      doc: initialText,
      parent: editorEle,
      extensions: [
        basicSetup,
        Prec.highest(
          keymap.of([
            ...defaultKeymap,
            ...searchKeymap,
            {
              key: "Enter",
              run: (view) => {
                // console.log("Enter command triggered");
                return insertNewlineAndIndent(view);
              },
            },
            {
              key: "Shift-Tab",
              preventDefault: true,
              run: indentLess,
            },
            {
              key: "Tab",
              preventDefault: true,
              run: (view) => {
                // console.log("Tab command triggered");
                return indentMore(view);
              },
            },
          ]),
        ),
        updateListener,
        EditorView.editable.of(!isReadonly),
        EditorState.readOnly.of(isReadonly),
        EditorState.transactionFilter.of((transaction) =>
          transaction.docChanged &&
          (readonly || transaction.startState.readOnly) &&
          !transaction.annotation(externalUpdate)
            ? []
            : transaction,
        ),
        themeConfig.of([getTheme(userData.theme)]),
        mode == "yaml" ? [StreamLanguage.define(properties)] : sass(),
        autoCompletionTokens
          ? autocompletion({ override: [customCompletions] })
          : autocompletion(),
        EditorView.lineWrapping,
        mode == "css" ? setupLinter() : [],
        mode == "css" ? lintGutter() : [],
        myTheme,
        EditorView.domEventHandlers({
          keydown(event) {
            // Stop all keyboard events from bubbling up and reaching parent apps (e.g., Illustrator)
            event.stopPropagation();
            event.stopImmediatePropagation();
            return false; // Allow CodeMirror to handle the event
          },
        }),
      ],
    } as EditorViewConfig);

    editor = view;
    view.requestMeasure();
    view.focus();
    return () => {
      active = false;
      view.destroy();
      if (editor === view) editor = undefined;
    };
  });

  // runs when styles are added by toggling cards
  $effect(() => {
    if (!readonly) {
      if (textValue !== editor?.state.doc.toString()) {
        editor?.dispatch({
          annotations: [
            externalUpdate.of(true),
            Transaction.addToHistory.of(false),
          ],
          changes: {
            from: 0,
            to: editor.state.doc.length,
            insert: textValue,
          },
        });
      }
    } else {
      if (textValue !== editor?.state.doc.toString()) {
        editor?.dispatch({
          annotations: [
            externalUpdate.of(true),
            Transaction.addToHistory.of(false),
          ],
          changes: {
            from: 0,
            to: editor.state.doc.length,
            insert: textValue,
          },
        });
      }
    }
  });
</script>

<div class="cm-codeeditor" bind:this={editorEle}></div>

<style lang="scss">
  .cm-codeeditor {
    width: 100%;
    position: relative;
    height: 20rem;
    background-color: var(--color-control);
    border-radius: var(--radius-lg);
    overflow: hidden;

    :global(.cm-editor) {
      height: 100% !important;
    }
  }
</style>
