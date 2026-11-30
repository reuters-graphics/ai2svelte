<script lang="ts">
  // MCP setup for AI assistants (src/mcp), with this install's real path to
  // the server, so the user can paste it into their client.
  import { mount } from "svelte";
  import Dialog from "../../Components/Dialog.svelte";
  import Toast from "../../Components/Toast.svelte";
  import { csi, openLinkInBrowser } from "../../../lib/utils/bolt";
  import { fs } from "../../../lib/cep/node";

  const GUIDE_URL =
    "https://reuters-graphics.github.io/ai2svelte/users/ai-assistants/";

  let element: HTMLDialogElement | undefined = $state();
  let server = $state("");
  let installed = $state(true);
  const config = $derived(
    JSON.stringify(
      { mcpServers: { ai2svelte: { command: "node", args: [server] } } },
      null,
      2,
    ),
  );
  const claudeCode = $derived(`claude mcp add ai2svelte -- node "${server}"`);

  // read on open, not at panel load: nothing to do until it's asked for, and
  // it reflects the extension as installed now
  export function open() {
    // same form as bolt.ts' jsx path: CEP paths use "/", which Node takes on Windows too
    server = window.cep
      ? `${csi.getSystemPath("extension")}/mcp/server.mjs`
      : "<extension folder>/mcp/server.mjs";
    installed = !window.cep || fs.existsSync(server);
    element?.showModal();
  }

  async function copy(text: string, what: string) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // CEP's Chromium can refuse the async clipboard on file:// pages
      const area = document.createElement("textarea");
      area.value = text;
      document.body.append(area);
      area.select();
      ok = document.execCommand("copy");
      area.remove();
    }
    mount(Toast, {
      target: document.body,
      props: {
        message: ok ? `${what} copied` : `Couldn't copy the ${what}`,
        duration: 2000,
      },
    });
  }
</script>

<Dialog
  title="Connect an AI assistant"
  titleId="ai-assistant-title"
  bind:element
>
  <p>
    Let Claude, Cursor or another MCP client export your document to Svelte,
    like the Run button. Needs Node.js 20 or later.
  </p>
  {#if installed}
    <div class="snippet">
      <div class="snippet-head">
        <span>MCP config</span>
        <button
          class="copy-button"
          aria-label="Copy MCP config"
          onclick={() => copy(config, "Config")}>Copy</button
        >
      </div>
      <pre>{config}</pre>
    </div>
    <div class="snippet">
      <div class="snippet-head">
        <span>Claude Code</span>
        <button
          class="copy-button"
          aria-label="Copy Claude Code command"
          onclick={() => copy(claudeCode, "Command")}>Copy</button
        >
      </div>
      <pre>{claudeCode}</pre>
    </div>
    <p class="hint">
      To let the assistant create artwork too, also connect Illustrator's MCP
      server: Settings &gt; MCP &amp; Tools in Illustrator.
    </p>
  {:else}
    <p class="hint">
      This copy of ai2svelte doesn't include the MCP server ({server}). Update
      the extension to use it.
    </p>
  {/if}
  {#snippet utility()}
    <button class="dialog-link" onclick={() => openLinkInBrowser(GUIDE_URL)}
      >Setup guide</button
    >
  {/snippet}
  {#snippet actions()}
    <button class="dialog-button primary" onclick={() => element?.close()}
      >Done</button
    >
  {/snippet}
</Dialog>

<style lang="scss">
  p {
    margin: 0 0 var(--space-s);
  }

  .hint {
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .snippet {
    margin-bottom: var(--space-s);
  }

  .copy-button {
    flex-shrink: 0;
    padding: 0 var(--space-xs);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--font-size-xs);
    cursor: pointer;

    &:hover {
      color: var(--color-text);
    }
  }

  .snippet-head {
    display: flex;
    gap: var(--space-xs);
    justify-content: space-between;
    align-items: baseline;
    font-size: var(--font-size-sm);
    color: var(--color-text-secondary);
    margin-bottom: var(--space-2xs);
  }

  pre {
    margin: 0;
    padding: var(--space-s);
    max-height: 8rem;
    overflow: auto;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: var(--color-primary);
    font-size: var(--font-size-xs);
    white-space: pre-wrap;
    word-break: break-all;
    user-select: text;
  }
</style>
