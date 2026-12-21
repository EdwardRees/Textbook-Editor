# Git Manager Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Git panel in the editor that shows, commits, pushes and pulls the open book's repo, and the separate repos in `build/<edition>`, using the user's installed `git`.

**Architecture:** Rust stays thin: one generic, non-interactive, time-limited `git_run` command (plus one "operation in progress" probe). All git policy (which arguments, timeouts, scoping, parsing) lives in TypeScript behind an injected `GitRunner`, so it is tested with real `git` in temp repos from `tsx --test`, without Tauri. A Svelte panel and a small runes session sit on top.

**Tech Stack:** Rust (Tauri 2, `src-tauri`), TypeScript, Svelte 5, `tsx --test`, `cargo test`, system `git`.

**Spec:** `docs/superpowers/specs/2026-12-21-git-manager-design.md`

## Global Constraints

- Use the user's installed `git`; no libgit2, no isomorphic-git.
- Every git call: stdin null, `GIT_TERMINAL_PROMPT=0`, `GIT_PAGER=cat`, `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` unless the user's environment already sets `GIT_SSH_COMMAND`; stdout/stderr capped at 1 MiB; process group killed on timeout.
- Timeouts: status/diff/log/rev-parse 15s, commit (add + commit) 30s, push/pull 90s. On timeout the message says it was probably waiting for authentication.
- Pull is `git pull --ff-only`. Push is plain `git push` and never sets an upstream (no upstream → message, no push).
- Commit uses `--literal-pathspecs`, explicit pathspecs limited to the book folder, never the whole index; commit message must be non-empty.
- No discard/reset/checkout/force actions anywhere. No branch, merge, rebase, stash, init or remote setup.
- Nested repos: only `build/<edition>` for each edition in `EDITIONS` (`app/src/lib/viewer.ts`), only when that directory's repo root differs from the main repo root.
- Change list: untracked files individually (`--untracked-files=all`), capped at 500 shown with "+N more"; renames shown old → new; binary diff shows "binary file, no diff"; diff text capped at 200 KB with a truncation note.
- Mid merge/rebase/cherry-pick/revert disables commit and pull with a message pointing to the terminal. Detached HEAD and no-commit repos work.
- `git` is optional like `wakatime-cli`: listed in Settings, never counted as a missing tool; panel button disabled with a tooltip when absent.
- Pull is disabled while editor flush fails; after a successful pull the open chapter is reloaded and the tree/validation refreshed.
- Status refresh: on panel open, after commit/push/pull, on window focus, manual button; never on autosave.
- Follow existing style: Rust in `src-tauri/src/*.rs` with `#[cfg(test)]` tests; TS libs under `app/src/lib/` with tests in `tests/*.test.ts` importing `../app/src/lib/<file>.ts`.

## Review Focus

1. File names with spaces, quotes, unicode or a leading `-` (`-z` parsing, `--literal-pathspecs`, `--`). Tasks 2 and 3.
2. Book folder is a subdirectory of a larger repo and something outside it is already staged: commit must not include it. Task 3.
3. Brand-new repo with no commits: status, diff of untracked file, first commit, empty history. Task 3.
4. Committing a rename (both old and new path) and a deletion. Task 3.
5. Pull when local and remote have diverged: ff-only refuses, working tree unchanged, git's message shown. Task 3. (Manual only: macOS `/usr/bin/git` shim when Command Line Tools are missing may open an install dialog during version detection; note in the Settings help text, Task 4.)

---

### Task 1: Rust `git_run` and `git_operation` commands

**Files:**
- Create: `src-tauri/src/git.rs`
- Modify: `src-tauri/src/lib.rs` (add `mod git;`, two commands, register in `generate_handler!`)
- Modify: `src-tauri/src/runner.rs:60` (make `killpg` `pub(crate)` so `git.rs` reuses it)

**Interfaces:**
- Produces (Rust): `pub struct GitOutput { stdout: String, stderr: String, code: Option<i32>, timed_out: bool }` serialized with `#[serde(rename_all = "camelCase")]` (JS sees `stdout, stderr, code, timedOut`).
- Produces (Rust): `pub fn run_git(git: &str, cwd: &str, args: &[String], timeout_secs: u64) -> Result<GitOutput, String>`; `Err` only when the process cannot start (e.g. cwd missing).
- Produces (Rust): `pub fn operation_in_progress(git_dir: &str) -> Option<String>` returning `"merge" | "rebase" | "cherry-pick" | "revert"` by checking for `MERGE_HEAD`, `rebase-merge`, `rebase-apply`, `CHERRY_PICK_HEAD`, `REVERT_HEAD` inside `git_dir`.
- Produces (Tauri): `git_run(git: String, cwd: String, args: Vec<String>, timeout_secs: u64) -> Result<GitOutput, String>` (async, `spawn_blocking`) and `git_operation(git_dir: String) -> Option<String>`.

- [ ] **Step 1: Write failing `#[cfg(test)]` tests in `git.rs`**, using a temp dir and real `git`: `run_git` returns stdout of `["--version"]` with code `Some(0)`; a script-free timeout test runs `git` with `-c alias.slow=!sleep 5` and arg `slow`, timeout 1, asserts `timed_out == true`; nonexistent cwd returns `Err`; `GIT_TERMINAL_PROMPT=0` is set (run `git var GIT_TERMINAL_PROMPT`-free check: assert via `-c alias.e=!env` that stdout contains `GIT_TERMINAL_PROMPT=0` and `GIT_SSH_COMMAND=ssh -o BatchMode=yes`); `operation_in_progress` returns `None` for an empty dir, `Some("merge")` after creating `MERGE_HEAD`, `Some("rebase")` after creating dir `rebase-merge`.
- [ ] **Step 2: Run `cargo test --manifest-path src-tauri/Cargo.toml git::` — expect compile failure / FAIL.**
- [ ] **Step 3: Implement `run_git` and `operation_in_progress` in `git.rs`.** Model on `runner.rs`: spawn with own process group (`CommandExt::process_group(0)`), reuse its capped-output `collect` helper (make it `pub(crate)` if needed), poll `try_wait` against the deadline, `killpg` on timeout. Set `GIT_SSH_COMMAND` only if absent from the parent environment.
- [ ] **Step 4: Add the two Tauri commands to `lib.rs` and register them.** Check `src-tauri/capabilities/default.json`: custom `invoke_handler` commands need no new permission; confirm by running the app build in Step 5.
- [ ] **Step 5: Run `cargo test --manifest-path src-tauri/Cargo.toml` (all pass) and `cargo check --manifest-path src-tauri/Cargo.toml` (no warnings from `git.rs`).**
- [ ] **Step 6: Commit** `[feat] git_run and git_operation commands`.

---

### Task 2: Pure git parsing (`gitModel.ts`)

**Files:**
- Create: `app/src/lib/gitModel.ts`
- Test: `tests/gitModel.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ChangeKind = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted" | "typechange";
  export interface Change { path: string; origPath?: string; kind: ChangeKind; staged: boolean; unstaged: boolean } // paths repo-root-relative
  export interface BranchInfo { head: string | null; detached: boolean; oid: string | null; upstream: string | null; ahead: number; behind: number } // oid null = no commits yet; head null when detached
  export function parseStatusV2(out: string): { branch: BranchInfo; changes: Change[] } // input of `git status --porcelain=v2 -b -z --untracked-files=all`
  export interface Commit { hash: string; short: string; author: string; date: string; subject: string }
  export const LOG_FORMAT = "--format=%H%x1f%an%x1f%aI%x1f%s%x1e";
  export function parseLog(out: string): Commit[]
  export function capList<T>(items: T[], max?: number): { shown: T[]; hidden: number } // max default 500
  export function friendlyLabel(bookPath: string, title: (slug: string) => string | undefined): string | null // "chapters/<slug>/chapter.md" -> title(slug); "chapters/<slug>/<sec>.md" -> `${title(slug)} › ${sec}`; else null
  export function gitCandidates(home: string, override?: string): string[] // override first, then /opt/homebrew/bin/git, /usr/local/bin/git, /usr/bin/git
  export function describeFailure(out: { stderr: string; stdout: string; code: number | null; timedOut: boolean }): string // timed out -> contains "waiting for authentication"; else trimmed stderr, falling back to stdout, then `git exited with code N`
  ```

- [ ] **Step 1: Write failing tests** in `tests/gitModel.test.ts`: `parseStatusV2` on literal NUL-separated fixtures covering header lines (`# branch.oid`, `# branch.head`, `# branch.upstream`, `# branch.ab +2 -1`), an ordinary changed entry (`1 .M ...`), a staged add (`1 A. ...`), a rename (`2 R. ... new\0old`), untracked (`? path`), unmerged (`u UU ...` → `conflicted`), detached (`# branch.head (detached)` → `detached: true, head: null`), no commits (`# branch.oid (initial)` → `oid: null`), and a path with spaces and unicode (`caf\u00e9 notes.md`). `parseLog` on two records including a subject containing `|`. `capList` with 600 items → 500 shown, 100 hidden. `friendlyLabel` for chapter, section (`why-python/history`), exercise file (→ null). `gitCandidates` ordering. `describeFailure` for timeout, stderr, and empty-output cases.
- [ ] **Step 2: Run `npx tsx --test tests/gitModel.test.ts` — expect FAIL (module missing).**
- [ ] **Step 3: Implement `app/src/lib/gitModel.ts`** to the signatures above. Pure; no Tauri/DOM imports (same rule as `settings.ts`).
- [ ] **Step 4: Run `npx tsx --test tests/gitModel.test.ts` — PASS; run `npm run typecheck`.**
- [ ] **Step 5: Commit** `[feat] git output parsing`.

---

### Task 3: `GitClient` against real repos

**Files:**
- Create: `app/src/lib/gitClient.ts`
- Create: `tests/helpers/nodeGitRunner.ts` (a `GitRunner` built on `node:child_process` `spawnSync`/`execFile` with the same env as Task 1, so tests exercise real git)
- Test: `tests/gitClient.test.ts`

**Interfaces:**
- Consumes: everything from Task 2.
- Produces:
  ```ts
  export interface GitOutput { stdout: string; stderr: string; code: number | null; timedOut: boolean }
  export type GitRunner = (args: string[], o: { cwd: string; timeoutSecs: number }) => Promise<GitOutput>; // rejects only if git cannot start
  export interface RepoRef { cwd: string; root: string; prefix: string; gitDir: string; label: string } // prefix "" or "sub/dir/"; label "Book" or "build/student"
  export interface FileChange extends Change { bookPath: string } // path relative to RepoRef.cwd
  export interface RepoStatus { branch: BranchInfo; changes: FileChange[]; hidden: number; outside: number; operation: string | null; trackedNested: string[] }
  export type GitResult = { ok: true; message: string } | { ok: false; message: string };
  export class GitClient {
    constructor(run: GitRunner, operation: (gitDir: string) => Promise<string | null>);
    discover(bookDir: string, editions: readonly string[]): Promise<{ repo: RepoRef | null; nested: RepoRef[] }>;
    status(repo: RepoRef, excludeDirs?: string[]): Promise<RepoStatus>; // excludeDirs: book-relative dirs (e.g. "build/student") dropped from the list
    diff(repo: RepoRef, change: FileChange): Promise<string>;
    commit(repo: RepoRef, changes: FileChange[], message: string): Promise<GitResult>;
    push(repo: RepoRef): Promise<GitResult>;
    pull(repo: RepoRef): Promise<GitResult>;
    log(repo: RepoRef, n?: number): Promise<Commit[]>; // default 20; [] when no commits
  }
  ```
  `trackedNested` is filled by `status` for the main repo from `git ls-files -- build/<edition>` (book-relative dirs passed via `excludeDirs` that have tracked files).

- [ ] **Step 1: Write failing tests** in `tests/gitClient.test.ts` (each builds temp repos under `os.tmpdir()`; set `user.name`/`user.email` locally; a `makeRepo(files)` helper). Tests, with assertions:
  - `discover`: non-repo dir → `repo === null`; repo → `repo.prefix === ""`, `label === "Book"`; book as subdirectory `lib/book/` of a larger repo → `prefix === "lib/book/"`; `build/student` with its own `git init` → listed in `nested` with label `build/student`; `build/instructor` that is merely a plain folder inside the main repo → not in `nested`.
  - `status`: modified, untracked (listed individually inside an untracked dir), deleted; `bookPath` is relative to `cwd`; changes outside the book folder counted in `outside` and not listed; `excludeDirs: ["build/student"]` drops a nested repo's directory entry; 600 untracked files → 500 listed, `hidden === 100`; names `my notes é.md` and `a "q".md` round-trip.
  - Subdirectory book with a pre-staged outside file: `commit` of one in-book change leaves the outside file staged and out of the new commit (`git show --name-only HEAD`).
  - `commit`: untracked + modified + deleted together; a rename (`git mv` then commit with `origPath`/`path`) results in `git show --name-status` containing `R`; empty/whitespace message → `{ ok: false }` and no commit; message beginning with `-` and containing a newline is stored intact; a file named `-weird.md` commits.
  - No-commit repo: `status.branch.oid === null`; `diff` of an untracked file contains `+hello`; first `commit` succeeds; `log` returns `[]` before and one entry after.
  - `diff`: tracked modified file shows `-old`/`+new`; binary file → `"binary file, no diff"`; a 300 KB text diff is truncated with a note.
  - `operation`: fake `operation` callback returning `"merge"` → `status.operation === "merge"`; `commit` and `pull` return `{ ok:false }` mentioning the terminal, without invoking git commit/pull (spy on the runner).
  - `push`/`pull` with a local bare remote as `origin`: push succeeds and remote has the commit; no-upstream branch → `{ ok:false }` containing "upstream", nothing pushed; `pull` fast-forwards when remote is ahead; diverged histories → `{ ok:false }` with git's message, and `HEAD` unchanged; `status.branch.ahead/behind` correct after `git fetch`.
  - Runner reports `timedOut` for push → message contains "waiting for authentication".
- [ ] **Step 2: Run `npx tsx --test tests/gitClient.test.ts` — expect FAIL.**
- [ ] **Step 3: Implement `GitClient`** in `gitClient.ts`. Approach per method: `discover` uses `rev-parse --show-toplevel --show-prefix --absolute-git-dir` (code 128 = not a repo; a cwd that cannot start = none); nested is kept only when its root differs from the main root. `status` runs one unscoped `status --porcelain=v2 -b -z --untracked-files=all`, partitions by `prefix`, applies `excludeDirs`, then `capList`. `commit` runs `git --literal-pathspecs add -A -- <paths incl. origPath>` then `git --literal-pathspecs commit -m <msg> -- <paths>` (restricts the commit to those paths). `diff`: tracked → `diff HEAD -- path` (or `diff --cached -- path` with no commits); untracked → `diff --no-index -- /dev/null path` (exit 1 is success). All calls pass the timeouts from Global Constraints and `-c core.quotepath=off`.
- [ ] **Step 4: Run `npx tsx --test tests/gitClient.test.ts` — PASS; then `npm test` and `npm run typecheck`.**
- [ ] **Step 5: Commit** `[feat] git client with real-repo tests`.

---

### Task 4: Tauri runner, git detection and Settings

**Files:**
- Create: `app/src/lib/gitRunner.ts` (Tauri-bound `GitRunner` + `operation` via `invoke`)
- Modify: `app/src/lib/settings.ts` (`GlobalSettings.gitPath: string`, default `""`, parse/serialize like `wakatimePath`)
- Modify: `app/src/lib/tools.ts` (add `detectGit(override?: string): Promise<{ path: string | null; version: string | null }>` modeled on `detectWakaTime`, using `gitCandidates`)
- Modify: `app/src/SettingsDialog.svelte` (a "Git" row after WakaTime: detected path/version, "Browse…" override field `g.gitPath`, help text that on macOS a missing git may prompt to install the Command Line Tools)
- Modify: `tests/settings.test.ts` (defaults and round-trip now include `gitPath`)

**Interfaces:**
- Produces: `export function tauriGitRunner(git: string): GitRunner` (invokes `git_run` with `{ git, cwd, args, timeoutSecs }`); `export const tauriOperation: (gitDir: string) => Promise<string | null>` (invokes `git_operation`).

- [ ] **Step 1: Update `tests/settings.test.ts`** expectations (the three `deepEqual`s and the full round-trip) to include `gitPath: ""` / `gitPath: "/x/git"`, and add a case that `"  /usr/bin/git "` trims to `"/usr/bin/git"`. Run `npx tsx --test tests/settings.test.ts` — expect FAIL.
- [ ] **Step 2: Implement `gitPath` in `settings.ts`**; run the test — PASS.
- [ ] **Step 3: Implement `gitRunner.ts`, `detectGit`, and the Settings row** following the wakatime row's markup and `open()` dialog pattern in `SettingsDialog.svelte:48-60,171-195`.
- [ ] **Step 4: Run `npm test`, `npm run typecheck`, `npm run check:svelte` — all pass.**
- [ ] **Step 5: Commit** `[feat] git detection and settings`.

---

### Task 5: Git panel, session and App wiring

**Files:**
- Create: `app/src/lib/gitSession.svelte.ts` (runes class, same style as `session.svelte.ts`)
- Create: `app/src/GitPanel.svelte`
- Modify: `app/src/App.svelte` (top-bar Git button with changed-file badge next to the Validation badge; panel mount like `ValidationPanel`; refresh on `window` focus; pass `flushEditors`; reload after pull)
- Modify: `app/src/app.css` only if existing panel classes (`vpanel`, `vhead`, `vlist`) cannot be reused

**Interfaces:**
- Consumes: `GitClient`, `RepoRef`, `RepoStatus`, `FileChange`, `Commit`, `GitResult` (Task 3); `tauriGitRunner`, `tauriOperation`, `detectGit` (Task 4); `friendlyLabel` (Task 2); `EDITIONS` from `viewer.ts`.
- Produces:
  ```ts
  export class GitSession {
    available = $state(false);           // git found
    repos = $state<RepoRef[]>([]);       // [main, ...nested]; empty when not a repo
    statuses = $state<Record<string, RepoStatus>>({}); // by repo.label
    busy = $state<string | null>(null);  // label of the repo with a running action
    lastMessage = $state<GitResult | null>(null);
    get badgeCount(): number;            // main repo changes.length + hidden (0 when none/not a repo)
    open(bookDir: string, gitPath: string): Promise<void>; // detect, discover, first refresh; no-ops quietly without git or repo
    refresh(): Promise<void>;
    commit(repo: RepoRef, changes: FileChange[], message: string): Promise<GitResult>;
    push(repo: RepoRef): Promise<GitResult>;
    pull(repo: RepoRef): Promise<GitResult>;
    close(): void;
  }
  ```
  `GitPanel` props: `{ git: GitSession; title: (slug: string) => string | undefined; flush: () => Promise<boolean>; onpulled: () => void; onclose: () => void }`.

- [ ] **Step 1: Implement `GitSession`** to the interface (refresh passes `excludeDirs = nested.map(r => r.label)` to the main repo's `status`; every action refreshes afterwards).
- [ ] **Step 2: Implement `GitPanel.svelte`.** Layout: header (title, Refresh, Close); repo tabs only when `repos.length > 1`; branch line (`main ↑1 ↓0 → origin/main`, "detached HEAD", or "no commits yet"); notes: "N changes outside this book (not listed)", "main repo tracks files in build/student, which is its own repo", "Push and pull act on the whole repository", operation-in-progress message; change list with checkbox (default checked), kind letter, `friendlyLabel(bookPath, title) ?? bookPath` with raw path in `title=`, rename shown `old → new`, "+N more" line; clicking a row shows its diff in a `<pre>` below; message textarea + Commit (disabled when nothing checked, empty message, operation in progress, or busy); Push and Pull buttons (Pull first `await flush()`, aborts with a message if false, calls `onpulled()` on success); last 20 commits; results from `lastMessage` shown inline (errors in the existing error style). Not-a-repo and git-missing states are a single muted sentence. Reuse the validation panel's classes.
- [ ] **Step 3: Wire `App.svelte`.** Create `const gitSession = new GitSession()`; call `gitSession.open(path, loadGlobalSettings().gitPath)` in `openProject` after `root` is set and `gitSession.close()` in its error path; button hidden when no project, disabled with tooltip "Git was not found; set its path in Settings" when `!available`; badge shows `badgeCount` when > 0; `onfocus` on `window` calls `gitSession.refresh()` (only when a project is open); `onpulled` re-runs `select(selected, selectedSection)` if a chapter is open (re-reads content from disk), reloads titles (`loadTitles()`), re-reads `book.toml` the way `openProject` does for `bookText`/`parts`/`sections`, and triggers `session.requestValidationNow()`.
- [ ] **Step 4: Run `npm run typecheck`, `npm run check:svelte`, `npm test` — all pass.**
- [ ] **Step 5: Manual verification with the `run` skill** (`npm run tauri dev`) against a temp copy of `example/` initialised as a git repo with a bare remote: open it; edit a chapter → badge increments after window refocus; commit one file, verify `git log`; push/pull round-trip including an edit made elsewhere then pulled with the chapter open (editor shows new text); create `build/student` as its own repo and confirm it appears as a tab with its own push; open a non-repo folder (no error banner); rename `git` via Settings override to a bad path (button disabled, tooltip). Report what was actually observed.
- [ ] **Step 6: Commit** `[feat] git panel`.

---

### Task 6: Docs

**Files:**
- Modify: `README.md` (short "Git" section: what the panel does and does not do, that it uses the system git and the user's auth, nested `build/<edition>` repos)

- [ ] **Step 1: Add the README section** (≤15 lines) mirroring the spec's Goals/Non-goals.
- [ ] **Step 2: Commit** `[docs] git panel`.
