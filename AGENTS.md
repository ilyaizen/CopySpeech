# AGENTS.md

CopySpeech: A lightweight and modern cross-platform AI text-to-speech orchestrator that reads clipboard text aloud when double-copied. Stack: Svelte 5, Tauri 2, Bun, Vite+ (`vp`), Rust crate `copyspeech`.

## Rules

- Fix causes, not symptoms.
- Fix stale docs, comments, and default-value claims in the same change, without asking. Grep `docs/`, `docs_internal/`, `README.md`, `PRODUCT.md`, and code comments.
- Delete dead code without asking. Grep the whole repo first, including `__tests__/` and `cfg`-gated blocks.
- Ask only before behavior changes, new features, commits, pushes, or checks.
- Report only adjacent problems you cannot fix safely, and say why.
- Never stub, loosen, or comment out a check to get green. Broken and loud beats silent and wrong.
- Unsure or blocked: ask. State assumptions, surface tradeoffs, push back on over-engineering.

## Plain English

- Use ASD-STE100 style: active sentences under 20 words, one action per sentence, conditions before commands.
- Prefer common verbs (use, fix, show, change, must, can). Avoid utilize, leverage, delve, robust, seamless, crucial, paradigm, should, would, and may. Lead with facts. Skip preambles and recaps. After code edits, list changed paths only, one per line. Use spaced en dashes (' – '), never em dashes.

## Next step

- End with one concrete next step. Shape: `If you want, I can do X next. React with ✅ to run it.` If several options fit, list up to 3, best first.

## Workflow

- Use the `i-have-adhd` skill (`~/.claude/skills/i-have-adhd`): next action first, numbered steps, no preamble.
- Run focused tests during edits, batching related frontend test files. Run full gates only on final changes. Run checks and commits only after explicit confirmation. Ask before concluding a task.
- Use `vp` from PATH; `npx vp` installs an unrelated npm package. Run `rustfmt --check --edition 2021 <file>` on touched Rust files only. Never run `cargo fmt --all`.
- Features and architecture changes follow EGM: see `docs_internal/agents/egm.md`.
- Commits: [Conventional Commits](https://www.conventionalcommits.org/). Branches: squash-merge into `main`, then delete the branch locally and on origin.
- Hand-off prompts carry only what the next session cannot access. Leave visual verification to the user.
- `docs_internal/` is gitignored. Start at `docs_internal/README.md`.

## Test-driven development

- Before merging, run `bun run check && bun run test` and the relevant backend gates yourself. Bare `bun test` fails. All three workflows are `workflow_dispatch`, so PRs and `main` pushes start no CI.
- Frontend tests live in `__tests__/` beside their folder. Keep `src/test-setup.ts` and `src/lib/test-fixtures/` in place. Run `bun run test` after a move or rename.
- Keep Rust unit tests in their module. A long one moves to `<name>_tests.rs`, wired by `#[cfg(test)] #[path = "<name>_tests.rs"] mod tests;`.

## Agent skills

- Issues: GitHub Issues (`docs_internal/agents/issue-tracker.md`). Triage labels: `docs_internal/agents/triage-labels.md`. Domain docs: single context; read `docs_internal/GLOSSARY.md` and the ADRs in `docs/adr/` that touch your area (`docs_internal/agents/domain.md`).

## Current priorities

- Next release: low time-to-first-audio (TTFA) and a small VRAM footprint, so local engines run on low-VRAM GPUs and CPU-only machines. Judge new engines by both.
- Do not reintroduce Chatterbox without asking (dropped 2026-10-20; see `docs_internal/archive/roadmap.md`).

## Failure log

Read an area's section in [`FAILURE_LOG.md`](FAILURE_LOG.md) before editing it. Areas: Settings, Playback, Captions, Engines, Browser companion, History & cache, Text pipeline, Landing page, Linux, Release, i18n, Frontend checks, Icons, Experimental gating, DSH plugin, Hermes plugin, Claude Code plugin.

- Use three-way `cfg(target_os = ...)` (windows/macos/linux) for platform seams. `cfg(not(windows))` compiles Linux-only code on macOS. A Windows-green `cargo check` says nothing about `cfg(not(windows))` code, so grep cfg-gated blocks before deleting an "unused" import.
- Verify a subsystem is wired before extending it. Grep `mod` declarations and component mounts.
- Treat a `cargo test` link failure `LNK1104` as another session's test binary still running. Wait for that process. Do not add a second target dir.
- On a mistake or an undocumented codebase fact, add one imperative line under its area in `FAILURE_LOG.md`. A workflow fix goes in a skill under `.agents/skills/`. Include it in the same commit and mention it in the summary. Shorten this section periodically.
