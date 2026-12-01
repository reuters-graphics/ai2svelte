# Plan 002: Add a first-export quick start

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan in
> `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 85f6eae..HEAD -- src/content/docs/users/00-intro.mdx`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live file before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW — a short, additive section on the existing user landing page.
- **Depends on**: none
- **Category**: docs
- **Planned at**: commit `85f6eae`, 2026-11-30

## Why this matters

The user introduction explains what ai2svelte does and how to install it, but
stops after opening the panel. It does not show how to make a first export,
where to find the generated component and assets, or how the output enters a
Svelte app. A small quick start on the existing Introduction page would bridge
that gap without creating another page or repeating the detailed feature
guides.

## Current state

- `src/content/docs/users/00-intro.mdx` — the first page under Users. Its
  Installation section currently ends with opening the plugin and restarting
  Illustrator if it was open during installation.
- `src/content/docs/users/02-ai2svelte-settings.mdx` — documents initial output
  defaults, including `html_output_path: ../src/lib/ai2svelte/` and
  `image_output_path: ../src/statics/images/graphics/`.
- `src/content/docs/users/07-snippets.mdx` — demonstrates importing a generated
  component and passing `assetsPath`; use this existing example as the source
  of truth for the generated-component integration contract.

The Introduction currently describes the product and installation:

```md
It exports Adobe Illustrator artwork as clean, responsive Svelte components that you can drop straight into a web app.
...
After installing, open the plugin from `Window` > `Extensions` in Illustrator.
```

Keep the established Starlight MDX style: short headings and numbered steps
where order matters. Link to the settings guide and existing feature guides
rather than duplicating their full explanations.

## Commands you will need

Run from the repository root:

| Purpose | Command | Expected on success |
|---------|---------|---------------------|
| Format check | `pnpm exec prettier --check src/content/docs/users/00-intro.mdx` | Exits 0; file is formatted |
| Docs build | `pnpm build` | Exits 0; Astro generates the docs site |
| Output check | `rg -n 'First export|Run ai2svelte|Svelte' src/content/docs/users/00-intro.mdx` | Shows the new quick-start content |

## Scope

**In scope**:
- `src/content/docs/users/00-intro.mdx`
- `plans/README.md` (update this plan's status when done)

**Out of scope**:
- Creating a new docs page or changing sidebar order
- Redesigning the site or adding screenshots
- Changing settings defaults, generated-component APIs, or extension UI
- Rewriting existing feature guides
- Any files in the `ai2svelte/` extension package

## Git workflow

- Work only in the isolated worktree created for this plan; do not modify the
  user's current checkout.
- Create branch `advisor/002-first-export-quick-start` from commit `85f6eae`.
- Commit the Introduction update as `docs: add first-export quick start`.
- Do not push or merge.

## Steps

### Step 1: Add a short first-export section

Add a section after Installation on `src/content/docs/users/00-intro.mdx`.
Keep it concise (roughly four to six steps) and cover:

1. Open a saved Illustrator document and open the ai2svelte panel.
2. Select the Home tab and run ai2svelte.
3. Explain that component and image destinations are settings relative to the
   Illustrator document, and link to the settings guide for defaults and
   customization.
4. Explain the basic next step: import the generated `.svelte` component in the
   host Svelte app and supply its asset path when needed. Match the existing
   component usage and `assetsPath` example in
   `src/content/docs/users/07-snippets.mdx`; do not invent required props.
5. Link to the Examples page for a downloadable Illustrator document and to
   Tagged layers or Snippets for customization.

Do not claim that a particular Svelte framework or file structure is required.
Avoid duplicating detailed settings or tagged-layer instructions.

**Verify**: Run the Output check above. It must find the heading and relevant
quick-start content in the Introduction source.

### Step 2: Validate the page

Run the format check and docs build from the repository root.

**Verify**: Both commands exit 0.

## Test plan

No application behavior changes are in scope. Validate the changed MDX with
Prettier and Astro's production build, then verify the quick-start text and
links are present in the Introduction source.

## Done criteria

- [ ] The Introduction includes a concise, accurate first-export and
  integration path.
- [ ] Existing settings and component usage examples are reused as sources of
  truth; no unsupported props or framework-specific requirements are stated.
- [ ] The settings guide and relevant existing user guides are linked.
- [ ] Prettier check and `pnpm build` exit 0.
- [ ] Only the in-scope source file and plan status index are changed.
- [ ] `plans/README.md` status row updated.

## STOP conditions

Stop and report if the Home tab no longer exposes the export action, if current
settings no longer describe output paths relative to the Illustrator file, or
if the existing component example does not clarify how generated components
receive asset paths. Do not infer the runtime contract from memory.

## Maintenance notes

When output defaults or the generated component's public props change, update
this quick-start summary and the linked detailed guides together. Keep the
Introduction brief; future feature-specific steps belong on their dedicated
pages.
