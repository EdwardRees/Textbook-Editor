# Git manager — design

## Intent
Authors keep the book folder in git. They want to see what changed, commit, and push/pull without leaving the editor. The editor itself writes files constantly (autosave, new chapters/sections, reorder in `book.toml`, mdBook import, compiler output), so a built-in view of "what changed" is useful in its own right.

## Goals
- A Git panel, opened from the top bar (next to Validation/Outline), for the open book folder (`root`).
- Per repo: current branch, ahead/behind, changed files, read-only diff of a file, commit (choose files or all, message), push, pull, short recent history.
- Detect nested repos under `build/` (e.g. `build/student`, `build/instructor`) and list each as its own repo with the same actions, push/pull independently.
- If `build/` is part of the main repo, nothing special: its files appear in the main repo's changes.
- Use the user's installed `git`, so SSH keys, credential helpers and git config behave as in their terminal.

## Non-goals
Branch create/switch/merge, rebase, conflict resolution, remote setup, `git init`, stash, hunk-level staging, submodule management. Users use a terminal for these.

## Anti-goals
- Never destroy work: no discard/reset/force-push/checkout-file actions in v1.
- Never run git on a timer in a way that blocks typing or autosave; no commits made automatically.
- No credentials stored or prompted for by the app; if git needs interactive auth, fail with git's message rather than hang.

## Constraints
- Tauri + Svelte 5 app; external tools are found via `find_executable` / `tool_version` and listed in Settings (`lib/tools.ts`, `lib/settings.ts`). Rust commands in `src-tauri/src/lib.rs` run binaries with a timeout (see `version_of`, `runner.rs`). Follow those patterns; add `git` to the detected tools. Missing git shows a clear "git not found" state in the panel, and should not be a hard-blocking "missing tool" like mdbook (builder decides how to reconcile with the existing missing-tools UX, keeping git optional).
- Commands must be non-interactive: `GIT_TERMINAL_PROMPT=0`, no pager, stdin null, timeouts (longer for push/pull than status), cap output size.
- The book folder may be a subdirectory of a larger repo, or not a repo. Use `git rev-parse --show-toplevel`; scope status to the book folder when it is a subdirectory. Not a repo: show a quiet "not a git repository" state (no error banner).
- Pure parsing logic (status porcelain v2, log, ahead/behind, nested-repo discovery results) lives in a testable TS module under `app/src/lib/` with tests in `tests/`, consistent with existing `*.test.ts` files and `tsx --test`.
- Tauri capabilities: new commands go through `invoke_handler`; check `capabilities/default.json` needs nothing extra.
- The `.gitignore` of the book is the user's business; the app does not edit it. If the main repo tracks a path that is itself a nested repo, show a warning in the panel.

## Approaches considered
1. **Shell out to system `git` from Rust (chosen).** Matches how mdbook/node/python are run; push/pull work with the user's real auth setup. Cost: requires git installed (detected and reported).
2. `isomorphic-git` in the front end — no binary needed, but SSH/credential-helper support is poor and large repos are slow. Rejected.
3. `git2`/libgit2 in Rust — heavy native dependency and does not pick up credential helpers/SSH agent without extra work. Rejected.

## Decisions (user's)
- Approach 1, scope as listed in Goals/Non-goals.
- Nested repos under the output folder are shown as separate repos with independent push; same-repo output is just normal changes.

## My calls (to be checked)
- Nested repo discovery: look one level under `build/` only (`build/*/.git`), not a deep scan.
- Pull is `git pull --ff-only`; if it can't fast-forward, show git's message and stop.
- Push is plain `git push` to the branch's upstream; if no upstream is set, show a message and do not set one automatically.
- Refresh status on panel open, after commit/push/pull, on window focus, and via a manual refresh button; not on every autosave.
- Files shown with a friendly label (chapter/section title) when the path maps to one, always with the raw path available.
- Commit message required non-empty; no author override (use git config).
- Diff is plain unified text, truncated at a size cap with a note.

## More calls, from the builder check (all mine, to be checked)
- **Output folder:** the compiler hardcodes `build/<edition>` (`src/compiler/build.ts`), so discovery of `build/*/.git` is not configurable.
- **Subdirectory books:** commit uses explicit pathspecs (`git commit -m … -- <paths>`), limited to files inside the book folder, so staged changes elsewhere in a larger repo are never swept in. If changes exist outside the book folder, show a one-line note ("N changes outside this book"). Push, pull and history act on the whole repo and the panel says so.
- **Existing staged state:** the panel shows a single list of changed files with checkboxes (default: all checked). It does not expose staging as a concept.
- **Nested repo vs. main repo:** files inside a nested repo are excluded from the main repo's list. If the main repo tracks a gitlink or files under such a path (`git ls-files -- build/<edition>`), show a warning on the main repo instead of listing them.
- **Auth:** also set `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` unless the user has `GIT_SSH_COMMAND` set. Timeouts: status/diff/log 15s, commit 30s, push/pull 90s. On timeout, kill the process group and say it was probably waiting for authentication.
- **Git optional:** `git` appears in Settings tools as "optional" like wakatime-cli (not counted as a missing tool). When missing, the Git button is disabled with an explanatory tooltip.
- **Unsaved editor changes:** Pull is disabled while the editor has unsaved or unflushed edits; the panel flushes pending saves first (as the app already does before builds) and asks the user to retry if a flush fails. After a successful pull, reload the open chapter and refresh the tree/validation.
- **Change list:** untracked files listed individually (`-uall`) but capped (e.g. 500 entries, with a "+N more" line) so a stray `node_modules` can't flood the UI. Renames shown as old → new; deletions committable. Diff of an untracked file shows the file content as additions; binary files show "binary file, no diff".
- **Odd repo states:** detached HEAD shown as such and still committable; mid-merge/rebase/cherry-pick disables commit and pull with a message pointing to the terminal; a repo with no commits yet works (status/commit OK, history empty, diff against empty tree).

## Left to the builder
File/module layout, exact Rust command names and signatures, panel visual design (follow existing panel styling), badge in the top bar (e.g. changed-file count), error-message wording, and test cases.
