# Plan 001: Fix the chunked-images settings link

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan in
> `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 85f6eae..HEAD -- src/content/docs/users/13-chunked-images.mdx`
> If any in-scope file changed since this plan was written, compare the
> "Current state" excerpts against the live file before proceeding; on a
> mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW — this changes only a documentation URL.
- **Depends on**: none
- **Category**: docs
- **Planned at**: commit `85f6eae`, 2026-11-30

## Why this matters

The Chunked images guide links to a non-existent settings-reference URL for
`check()`. Readers following it reach a missing page instead of the
`use_lazy_loader` documentation. Correcting the target is a one-line fix that
restores an in-product help path.

## Current state

- `src/content/docs/users/13-chunked-images.mdx` — explains chunk loading and
  links to related settings. The reviewed working tree has broader uncommitted
  edits to this page, but the broken URL is also present in the committed
  revision. Change only the URL target and leave surrounding prose untouched.
- `src/content/docs/users/88-ai2svelte-settings-ref.mdx` — the settings
  reference; its canonical slug is `users/ai2svelte-settings-reference`.

The current broken link target is:

```text
../ai2svelte-settings-ref/#use_lazy_loader
```

The same file already uses the valid reference URL for another setting:

```md
See the [settings reference](../ai2svelte-settings-reference/#fit_mode).
```

Match that established slug, changing only the broken `check()` link target to
`../ai2svelte-settings-reference/#use_lazy_loader`.

## Commands you will need

Run from the repository root:

| Purpose | Command | Expected on success |
|---------|---------|---------------------|
| Format check | `pnpm exec prettier --check src/content/docs/users/13-chunked-images.mdx` | Exits 0; file is formatted |
| Docs build | `pnpm build` | Exits 0; Astro generates the docs site |
| Link check | `rg -nF '../ai2svelte-settings-reference/#use_lazy_loader' src/content/docs/users/13-chunked-images.mdx` | Prints the corrected link |

## Scope

**In scope**:
- `src/content/docs/users/13-chunked-images.mdx`
- `plans/README.md` (update this plan's status when done)

**Out of scope**:
- Any other link or prose in the Chunked images guide
- Settings-reference content or slugs
- Generated output in `docs/`
- Any other docs or extension files

## Git workflow

- Work only in the isolated worktree created for this plan; do not modify the
  user's current checkout.
- Create branch `advisor/001-fix-chunked-images-settings-link` from commit
  `85f6eae`.
- Commit the one-line fix as `docs: fix chunked-images settings link`.
- Do not push or merge.

## Steps

### Step 1: Correct the target

In `src/content/docs/users/13-chunked-images.mdx`, replace only the
`../ai2svelte-settings-ref/` portion of the `check()` link with
`../ai2svelte-settings-reference/`.

**Verify**: Run the link check above. It must print the link with the canonical
settings-reference slug and `#use_lazy_loader` anchor.

### Step 2: Validate the docs page

Run the format check and docs build from the repository root.

**Verify**: Both commands exit 0.

## Test plan

No behavior test is needed for a URL-only docs correction. The exact-string
check above guards the intended target; Prettier and the Astro build validate
the source file and page.

## Done criteria

- [ ] The `check()` link targets `../ai2svelte-settings-reference/#use_lazy_loader`.
- [ ] No `ai2svelte-settings-ref/` typo remains in `13-chunked-images.mdx`.
- [ ] Prettier check and `pnpm build` exit 0.
- [ ] Only the in-scope source file and plan status index are changed.
- [ ] `plans/README.md` status row updated.

## STOP conditions

Stop and report if the settings-reference page no longer has the slug
`users/ai2svelte-settings-reference`, or if the broken URL target cannot be
found in the guide. Do not invent a new route.

## Maintenance notes

If the settings-reference slug changes later, update incoming relative links,
including this `check()` link, alongside the slug change.
