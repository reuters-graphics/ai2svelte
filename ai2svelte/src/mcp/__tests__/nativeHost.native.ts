import type { Run } from "../ai2svelte";

// Runs the exact ExtendScript bodies the MCP server generates against the real
// native exports (ilst.ts) and fake Adobe globals, the way the runner would
// inside Illustrator. `current` is read on every call so a test can
// re-evaluate the engine module between calls, like the real runner does.
export function nativeRun(
  current: () => unknown,
  hooks: { before?: (body: string) => void } = {},
): Run {
  return async (body) => {
    hooks.before?.(body);
    const fn = new Function("A", `return (function () {\n${body}\n})();`);
    const value = fn(current());
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  };
}
