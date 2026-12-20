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

## Project layout

```
book.toml                  # mdbook config; textbook settings (parts/chapters order, leak_markers) in [textbook]; copied (minus [textbook]) into each edition
chapters/<slug>/chapter.md # prose + markers
chapters/<slug>/exercises/<exN>/{prompt.md,starter.py,solution.py,tests.py (optional)}
code/                      # reusable snippets, copied to build/<edition>/code and build/<edition>/src/code (snippets/ works the same)
build/student|instructor/  # generated mdbook projects (safe to delete)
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
{{#include ../code/loops/range.py}}      <- standard mdBook layout: code/ next to src/
{{#include code/loops/range.py}}         <- also works
{{#include ../code/loops/range.py:2:5}}  <- line ranges and anchors, as in mdBook
```

Both forms resolve because each edition build gets a copy of `code/` beside `src/` and inside it. In the app, **Show code**
(under the chapter editor) lists the files, edits them with autosave, creates new ones, and has **Insert** (puts the include
line at the chapter cursor) and **Copy include**. Validation warns when an include points at a missing file in `code/` or
`snippets/`. The older `snippets/` folder is still copied the same way. Code files are copied as is into both editions, so keep
solutions in exercises, not in `code/`. Not yet in the app: renaming and deleting code files (do that in Finder).

## Importing an existing mdBook project

Open a folder that has a standard mdBook layout (`book.toml` plus `src/SUMMARY.md` and chapter files) and no chapters set
up yet, and the app offers **Import chapters**. The same thing from the terminal: `textbook import <dir> [--dry-run]`.

- Each linked chapter file is copied to `chapters/<slug>/chapter.md` (slug from the file path, e.g. `guide/install.md` ->
  `guide-install`); `# Part` headings become parts, and prefix/suffix chapters become untitled parts.
- A chapter file with no `# Heading` gets its SUMMARY title as one.
- `src/` is not modified and existing chapter folders are never overwritten. A missing `book.toml` is created.
- Nested sub-chapters are flattened into their part, and draft (`[Title]()`), external and missing entries are skipped; the
  app shows how many notes there are, and the CLI prints them as warnings.
- Not handled: images or other assets in `src/` and relative links between chapters are not rewritten, so check those
  after importing.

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
