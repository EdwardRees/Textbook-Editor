# Textbook Editor

An offline desktop editor (Tauri 2 + Svelte 5) for a Python-through-projects textbook built with mdbook, with separate
**student** and **instructor** editions. The project folder of plain files is the source of truth; the editor is a view
over it. See `IDEA.md` for the original plan.

## Quick start

Requirements: Node 20+, Rust (cargo) with the Tauri 2 prerequisites for your OS, `mdbook` for building/previewing and
Python 3 for the exercise Run buttons (the last two are optional until you use those features).

```
npm install
npm run tauri dev                 # dev app with hot reload (Vite on :1420)
npm run dev                       # frontend only in a browser (no file access; Tauri APIs unavailable)
```

Click "Open project...", pick a folder containing `book.toml` (try `example/`). The last project is remembered. On first
run, if mdbook/node/python cannot be found, the Settings dialog opens by itself (see "Settings and tools").

### Release bundle

```
npm run tauri build -- --debug --no-bundle    # fast debug binary, no installer (src-tauri/target/debug/textbook-editor)
npx tauri build --bundles app                 # macOS .app: src-tauri/target/release/bundle/macos/Textbook Editor.app
npx tauri build                               # all bundle targets for the current OS (dmg on macOS)
```

`beforeBuildCommand` runs `npm run build:app` (bundles the compiler to `dist-compiler/cli.mjs`, then builds the frontend
to `dist-app/`). The compiler is declared as a Tauri resource, so it ends up at `Contents/Resources/cli.mjs` inside the
`.app`; the Rust shell looks there first (`resource_dir()/cli.mjs`, then `<exe>/../Resources/cli.mjs`, then the repo copy
for dev builds). The bundle is unsigned: on another Mac, right-click > Open the first time. The app still needs `node`
and `mdbook` installed on the machine (they are not bundled). Settings shows the resolved compiler path.

## Development commands

```
npm test                  # node:test suites (compiler + all pure editor logic)
npm run typecheck         # tsc 7 for src/ + tests/ and for app/ .ts files
npm run check:svelte      # svelte-check for the .svelte files (see below)
npm run build:app         # compiler bundle + frontend bundle
npm run version:set -- patch   # set/bump the app version everywhere (or an exact x.y.z); no args = show it
npm run textbook -- build example   # compiler CLI via tsx
cd src-tauri && cargo test          # runner, server manager and tool-version tests (incl. a real mdbook serve)
```

`check:svelte` uses an isolated install in `tools/svelte-check/` (svelte-check with TypeScript 5.9) because the repo
itself uses TypeScript 7, which svelte-check cannot load. The script installs that folder on demand and checks
`app/tsconfig.svelte.json`; `npm run typecheck` is unaffected.

## Architecture

```
book.toml  chapters/<slug>/chapter.md  chapters/<slug>/exercises/<exN>/{prompt.md,starter.py,solution.py,tests.py}
        |                                         (plain files, edited by the app via the Tauri fs plugin)
        v
src/compiler (TypeScript)  --esbuild-->  dist-compiler/cli.mjs   run as `node cli.mjs <cmd> <project>`
        |   validate / build / check (leak check)
        v
build/student  build/instructor   (generated mdbook projects)  --> `mdbook build` / `mdbook serve` (iframe viewer)
```

- **Compiler** (`src/compiler/`): `validate()`, `build()`, `leakCheck()`, edition processing (`:::instructor` stripping,
  `{{exercise}}` expansion). CLI in `src/cli.ts`: `build`, `validate [--json]`, `check`, flags `--no-mdbook`, `--no-clean`,
  `--edition`, `--mdbook <path>`.
- **Rust shell** (`src-tauri/src/`): thin glue. `find_executable`, `tool_version`, `compiler_path`, `run_compiler`
  (streams `build-log` events), `run_compiler_capture` (returns stdout, used for `validate --json`), `run_python`
  (timeout, process-group kill), `start_server`/`stop_server`/`stop_all_servers`/`server_status` (mdbook serve on free
  ports, all children killed on window close/exit and on project close/switch).
- **Frontend** (`app/src/`): `App.svelte` (project state), `ChapterTree`, `MarkdownEditor`, `ExercisePanel` + `CodeEditor`,
  `BookViewer`, `BuildLog`, `ValidationPanel`, `SettingsDialog`. Orchestration of builds/servers/validation is in
  `lib/session.svelte.ts`; everything decidable without Tauri is in pure modules with unit tests: `lib/bookModel.ts`
  (book.toml editing), `lib/viewer.ts` (status machine, rebuild scheduler, per-project settings), `lib/exerciseModel.ts`, `lib/wakatime.ts` (heartbeat throttle),
  `lib/settings.ts` (versioned global settings, tool paths, first run), `lib/validation.ts` (issue parsing, jump targets).

### Validation

`validate` runs on project open, (debounced) after every save of a chapter or exercise file or edit of `book.toml`, and
before Build. The topbar badge shows the counts; clicking it opens the panel. "Open chapter"/"Open exercise" jumps to the
chapter or exercise (issues in folders that are not in the tree cannot be opened). Checks:

| Level | Check |
|---|---|
| error | chapter listed in `book.toml` without `chapters/<slug>/chapter.md` |
| error | chapter listed more than once |
| error | `{{exercise ref}}` that resolves to nothing; or whose prefix matches several chapter folders (ambiguous) |
| error | unclosed `:::instructor` block |
| error | exercise folder without `prompt.md` or `solution.py` |
| warning | exercise folder without `starter.py` |
| warning | folder in `chapters/` not listed in `book.toml` (orphan) |
| warning | several chapter folders share a prefix (`ch02-a`, `ch02-b`) |

Errors block the build: the app validates first (so running servers are not stopped for nothing) and prints
"Build blocked" in the log; the compiler itself also refuses to build on errors. Warnings never block.

### Viewer, build, leak check

- Single (Student/Instructor toggle) or Split (both). Leaving split stops the extra server after 5 s unless "Keep both
  servers warm" is on. Panes follow the selected chapter (`<slug>.html`).
- After autosave, with "Preview on save", the app debounces and runs the compiler with `--no-mdbook --no-clean`, which
  rewrites only changed files so the running `mdbook serve` live-reloads. **Build** stops servers, does a clean build of
  both editions one after another and ends with a leak check, then restarts the servers. **Check student build** runs
  only the leak check.
- The leak check scans `build/student` (html/js/json/md/txt, including the search index) for solution lines that are not in
  the starter, instructor remnants, and the `leak_markers` from `book.toml`.

### Exercises

"Show exercises" lists `chapters/<slug>/exercises/*/` with Prompt / Starter / Solution / Tests tabs. "Insert marker" puts
`{{exercise <prefix>/<exN>}}` at the chapter cursor (prefix = folder name before the first `-`). Run starter / solution /
tests run `python3 -B -u <file>` in the exercise folder with a timeout (process group killed on expiry, output capped at
256 KB per stream, one run per exercise at a time).

### Settings and tools

The gear in the topbar opens Settings:
- **Tools**: mdbook, Node.js and Python with found/missing, path and `--version`; an optional override path per tool (or
  Browse...) and **Re-detect**. GUI apps do not inherit the shell PATH, so detection looks in `/opt/homebrew/bin`,
  `/usr/local/bin`, `~/.cargo/bin`, `~/.volta/bin`, `~/.local/bin`, `/usr/bin` (plus pyenv/asdf for Python) and then `PATH`.
- **Defaults**: preview on save, keep both servers warm (for projects that never stored their own choice), exercise
  timeout.
- **Leak markers**: edit the `leak_markers` list; written back to `book.toml` with the rest of the file preserved.

Persistence (browser `localStorage`, all JSON with a `version` field; corrupt, unknown-version or wrongly typed data falls
back to defaults, unknown keys are dropped):
- `textbook-editor:tool-paths` - global: `{"version":1,"mdbook":"/path","node":"/path","python":"/path"}` (old files
  without `version` still load)
- `textbook-editor:global-settings` - global: `{"version":1,"previewOnSave":true,"keepWarm":false,"timeoutSecs":10}`
- `textbook-editor:settings:<project path>` - per project: `viewerMode`, `activeEdition`, `previewOnSave`, `keepWarm`,
  `fullWidthViewer`
- `textbook-editor:last-project`

First run = neither tool-paths nor global-settings exist. If a tool is then missing, Settings opens automatically with an
explanation; otherwise the defaults are stored silently.

## Git

The **Git** button in the topbar opens a panel for the book folder, if it is a git repository (otherwise it just says so).
It uses your installed `git` (path overridable in Settings > Tools), so your SSH keys, credential helpers and git config
apply; commands never prompt, and if git needs interactive auth it fails with git's message.
- Per repo: branch, ahead/behind, changed files (tick the ones to commit), read-only diff, commit with a message, push,
  pull and recent history. Status refreshes on open, after each action, on window focus and with the refresh button.
- If `build/student` or `build/instructor` are their own repositories, each is listed separately and pushes/pulls on its
  own. If `build/` belongs to the book's repo, its files are just ordinary changes. A build regenerates everything in
  `build/<edition>/` but keeps its `.git`, so such a repo and its unpushed commits survive every build.
- Pull is fast-forward only (`git pull --ff-only`). Push never sets an upstream: with none, it tells you to set one in the
  terminal. Editors are locked while a pull runs.
- Not offered: discard/reset, branches, merge/rebase, stash, conflict resolution, remotes, `git init`. Use a terminal.

## Project layout

```
book.toml                  # mdbook config; textbook settings (parts/chapters order, leak_markers) in [textbook]; copied (minus [textbook]) into each edition
chapters/<slug>/chapter.md # prose + markers
chapters/<slug>/<name>.md  # optional sections of the chapter (listed in book.toml under [textbook.sections]); <name> may be a nested path
chapters/<slug>/<a>/<b>.md # a section nested under section <a> (its page is chapters/<slug>/<a>.md)
chapters/<slug>/exercises/<exN>/{prompt.md,starter.py,solution.py,tests.py (optional)}
code/                      # reusable snippets, copied to build/<edition>/code and build/<edition>/src/code (snippets/ works the same)
build/student|instructor/  # generated mdbook projects (regenerated on every build; a .git inside is kept)
```

Repository: `src/` compiler + CLI, `tests/` node:test suites, `app/` Svelte frontend, `src-tauri/` Rust shell,
`dist-compiler/` and `dist-app/` generated bundles, `tools/svelte-check/` isolated svelte-check install, `example/` sample
project.

## book.toml reference

The project's `book.toml` is mdBook's own config file. Textbook settings live in a `[textbook]` table, which mdBook
ignores; the compiler strips it from the `book.toml` copied into `build/<edition>/`.

```toml
[book]
title = "Python Through Projects"     # book title (default "Untitled Book")

[textbook]
leak_markers = ["INSTRUCTOR-ONLY"]    # extra strings that must not appear in build/student

[[textbook.parts]]                    # either parts...
title = "Foundations"                 # optional part title
chapters = ["ch01-intro", "ch02-loops"]   # chapter folder names under chapters/

# ...or one flat untitled part, directly under [textbook]:
# chapters = ["ch01-intro", "ch02-loops"]
```

The editor rewrites only the `[textbook]` tables (drag and drop, new chapter, Settings). Everything else, including your
mdBook tables and comments outside `[textbook]`, is kept as is; comments inside `[textbook]` are not preserved.

## Code snippets (`code/`)

Put reusable code in `code/` at the project root (subfolders are fine) and pull it into a chapter with mdBook's own include:

```
{{#include ../../code/loops/range.py}}      <- from a chapter or section page (src/<slug>/...), the standard mdBook layout
{{#include ../../code/loops/range.py:2:5}}  <- line ranges and anchors, as in mdBook
{{#include ../code/loops/range.py}}         <- also works (a copy of code/ sits inside src/ too)
```

Each edition build gets a copy of `code/` beside `src/` and inside it, so both depths resolve. In the app, **Show code**
(under the chapter editor) lists the files, edits them with autosave, creates new ones, and has **Insert** (puts the include
line at the chapter cursor) and **Copy include**. Validation warns when an include points at a missing file in `code/` or
`snippets/`. The older `snippets/` folder is still copied the same way. Code files are copied as is into both editions, so keep
solutions in exercises, not in `code/`. Not yet in the app: renaming and deleting code files (do that in Finder).

## Sections and links between pages

A chapter can have sections, which are extra Markdown files in the chapter's folder:

```
chapters/01/chapter.md          # the chapter text (its title is the first # heading)
chapters/01/casting.md          # a section
chapters/01/data_types.md       # another section
```

Their order is set in `book.toml` (file names without `.md`; directory order would not match the book order):

```toml
[textbook.sections]
"01" = ["data_types", "casting"]
```

In the app, sections show indented under their chapter: click to edit, hover for the up/down arrows, and **+ New section**
(under the open chapter) creates the file and the entry. Validation errors for a listed-but-missing file, and warns about a
`.md` file in a chapter folder that is not listed. Chapters without sections work as before.
Exercises (`chapters/<slug>/exercises/`) belong to the chapter. A section can use `{{exercise ...}}` markers, `:::instructor`
blocks and `{{#include}}` like a chapter, and both editions process them.

**Nested sections.** A section name can be a slash path, which nests it under another section of the same chapter, to any depth:

```
chapters/01/casting.md                 # section "casting"
chapters/01/casting/implicit.md        # section "casting/implicit", nested under casting
chapters/01/casting/implicit/edge.md   # section "casting/implicit/edge"
```

```toml
[textbook.sections]
"01" = ["casting", "casting/implicit", "casting/implicit/edge", "data_types"]
```

A parent is directly followed by its descendants (and has its own page); a child listed apart from its parent is an
error. A top-level section named `exercises` cannot have children, because `chapters/<slug>/exercises/` is the chapter's
exercises folder. The build nests the pages the same way in the output and in `SUMMARY.md`. In the app, the chapter tree indents sections by depth and each section has a **+** for adding a child;
removing a section removes its descendants too, and a section moves with its descendants among its siblings.
Importing an mdBook keeps the SUMMARY depth.

**Built layout:** every chapter is a folder in the generated mdBook, the same layout as a typical mdBook `src/`:

```
build/<edition>/src/01/README.md        <- chapters/01/chapter.md
build/<edition>/src/01/casting.md       <- chapters/01/casting.md
```

So these links work, from a chapter or section page:

```markdown
[next section](./casting.md)                    <- a page of the same chapter
[the chapter](./README.md)                      <- the chapter's own page
[another chapter](../02/README.md)              <- chapter folders are named after the chapter slug
[a heading there](../02/README.md#loops)
```

mdBook serves `README.md` as `index.html` but would turn a link to `README.md` into a dead `README.html`; the build rewrites
`README.md` link targets (outside code fences, not for web URLs) to `index.md` so they work. Use the chapter's folder name
under `chapters/` as the slug in the link. (This replaces the earlier flat layout, where a chapter was `build/<edition>/src/<slug>.md`
and was linked as `<slug>.md`.)

## Outline and drafts

The **Outline** button above the chapter list shows the `SUMMARY.md` the book builds, read-only: parts, chapters, and
sections nested under them. It is generated from `book.toml`, so you change it by reordering in the chapter list.

A chapter or section can be planned before it is written. Tick **Outline only** when adding one, or import an mdBook
`SUMMARY.md` that has `[Title]()` entries. It is listed in the tree in italics with a `+`. Clicking it creates
`chapter.md` (or `<name>.md`) with a `# Title` heading, an existing file is never overwritten, and it is an ordinary page
from then on. Drafts are stored in `book.toml`:

```toml
[textbook.drafts]
boolean-algebra = "Boolean Algebra"      # a chapter, listed in parts as usual
"02/truth-tables" = "Truth Tables"       # a section, listed under [textbook.sections]
```

An entry is only a draft while its file is missing, so a stale line is harmless. In the build, drafts are written to
`SUMMARY.md` as `- [Title]()`, which mdBook shows greyed out in the sidebar of both editions, and no page is made. A listed
chapter with neither a file nor a draft entry is still a validation error.

## Importing an existing mdBook project

Open a folder that has a standard mdBook layout (`book.toml` plus `src/SUMMARY.md` and chapter files) and no chapters set
up yet, and the app offers **Import chapters**. The same thing from the terminal: `textbook import <dir> [--dry-run]`.

- Each top-level SUMMARY entry is a chapter, copied to `chapters/<slug>/chapter.md`. A chapter file named `README.md` in a
  folder takes the folder's name (`src/01/README.md` -> `01`, `src/exercise_solutions/README.md` -> `exercise_solutions`);
  other files use their path (`guide/install.md` -> `guide-install`).
- Entries nested under a chapter become its sections, in SUMMARY order, as `chapters/<slug>/<name>.md`. Pages beside the
  chapter file keep their file name (`01/casting.md` -> `casting`, so `./casting.md` links keep working); other pages
  directly under the chapter are named after their path (`01/exercises/01/README.md` -> `exercises-01`). Pages nested under
  another page keep the SUMMARY depth as slash paths, each segment being the page's file name (or its folder's name for a
  `README.md`), e.g. `casting/implicit`. A top-level page that would be named `exercises` and has pages nested under it
  is named `exercises-page` instead, so it does not clash with the chapter's exercises folder.
- `# Part` headings become parts, and prefix/suffix chapters become untitled parts. A chapter file with no `# Heading` gets its
  SUMMARY title as one. A draft chapter (`[Title]()`) that has real pages below it becomes a title-only chapter.
- Relative links in pages that moved are rewritten to the new location (links inside code fences, to web URLs, or to pages
  that are not in SUMMARY.md are left alone).
- `src/` is not modified and existing chapter folders are never overwritten. A missing `book.toml` is created.
- Draft entries (`[Title]()`) are kept as outline-only entries, see [Outline and drafts](#outline-and-drafts). External and
  missing links are skipped, with one summarising warning.
- Not handled: images or other assets in `src/`, and include paths other than `code/` ones.

To redo an earlier import (for example one made before sections existed), use `textbook import <dir> --replace`: the existing
`chapters/` folder is first moved to `chapters.bak-<time>/` and `[textbook]` parts and sections are rewritten (leak markers
and the rest of `book.toml` stay). Chapter edits made since the first import are in the backup folder, not in the new import.

## Themes

Settings > Appearance picks the colour theme for the whole app and both editors (text, line numbers, syntax colours). It
previews while the dialog is open and is kept when you press Save. **System** follows the OS light/dark setting; the
others are Light, Dark, Catppuccin (Latte, Frappé, Macchiato, Mocha), Tokyo Night (and Storm), Darcula, Dracula, One Dark,
Nord, Gruvbox Dark, Solarized Dark, Monokai and GitHub Dark. Themes are plain data in `app/src/lib/themes.ts`: add an entry
there to add a theme (the tests check that every palette is complete and readable). The book preview on the right is
rendered by mdBook and keeps mdBook's own look.

## WakaTime (optional)

Settings > WakaTime, off by default. When enabled, the app runs `wakatime-cli` (found in `~/.wakatime/`, Homebrew dirs or
PATH, or the override path) to send a heartbeat when you open, edit or save a chapter or exercise file. The book title is
the WakaTime project; `chapter.md`/`prompt.md` count as "writing docs" (Markdown), `.py` exercise files as "coding"
(Python). Heartbeats are throttled to one per file every 2 minutes, except saves and switching files. The API key stays in
`~/.wakatime.cfg` (the app only checks that one exists), and `wakatime-cli` queues heartbeats while offline. "Hide file
names" passes `--hide-file-names`. Failures are ignored, so tracking never interrupts editing.

## Markers reference (in chapter.md)

| Syntax | Meaning |
|---|---|
| `:::instructor` ... `:::` | Instructor-only block: removed from the student edition, shown as a quote ("Instructor note") in the instructor edition |
| `{{exercise ch02/ex1}}` | Inlines the exercise folder. `ch02` matches the chapter folder `ch02` or `ch02-*`. Student gets prompt + starter; instructor also gets solution and tests in `<details>` blocks |

Markers inside fenced code blocks (``` or ~~~) are left untouched. The first `# Heading` of a chapter is its title.

## Known limitations

- Not verified in a live GUI window by the automated agents that built phases 2-5: the UI logic is covered by unit tests
  and code review, but click-through testing (drag and drop, iframes, dialogs, the bundled `.app` launching) is still to
  be done by a human.
- macOS/Unix only for now (process-group handling and executable detection use Unix APIs).
- `node` and `mdbook` (and `python` for Run) must be installed; they are not bundled. The `.app` is unsigned.
- External edits to `book.toml` or chapter files while the app is open are not picked up until the project is reopened.
- Closing the window does not wait for the 0.8 s autosave debounce; use Cmd/Ctrl+S before quitting if in doubt. Switching
  chapters/exercises/projects flushes edits first and refuses to switch if saving fails.
- Each mdbook server runs on its own port, so iframes are cross-origin: panes follow the app sidebar, not links clicked in
  the book; no scroll sync.
- Validation checks structure, not Python correctness; Run executes arbitrary exercise code with only a timeout.
- Exercise-ref ambiguity follows the compiler rule (first folder named `<prefix>` or `<prefix>-*`); duplicates are
  reported rather than disambiguated.
