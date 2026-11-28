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

Click "Open project...", pick a folder containing `book.yaml` (try `example/`). The last project is remembered. On first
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
book.yaml  chapters/<slug>/chapter.md  chapters/<slug>/exercises/<exN>/{prompt.md,starter.py,solution.py,tests.py}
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
  (book.yaml editing), `lib/viewer.ts` (status machine, rebuild scheduler, per-project settings), `lib/exerciseModel.ts`,
  `lib/settings.ts` (versioned global settings, tool paths, first run), `lib/validation.ts` (issue parsing, jump targets).

### Validation

`validate` runs on project open, (debounced) after every save of a chapter or exercise file or edit of `book.yaml`, and
before Build. The topbar badge shows the counts; clicking it opens the panel. "Open chapter"/"Open exercise" jumps to the
chapter or exercise (issues in folders that are not in the tree cannot be opened). Checks:

| Level | Check |
|---|---|
| error | chapter listed in `book.yaml` without `chapters/<slug>/chapter.md` |
| error | chapter listed more than once |
| error | `{{exercise ref}}` that resolves to nothing; or whose prefix matches several chapter folders (ambiguous) |
| error | unclosed `:::instructor` block |
| error | exercise folder without `prompt.md` or `solution.py` |
| warning | exercise folder without `starter.py` |
| warning | folder in `chapters/` not listed in `book.yaml` (orphan) |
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
  the starter, instructor remnants, and the `leak_markers` from `book.yaml`.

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
- **Leak markers**: edit the `leak_markers` list; written back to `book.yaml` with all other keys and comments preserved.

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
book.toml                  # mdbook config (title, preprocessors); copied into each edition
book.yaml                  # title, parts/chapters order, leak_markers
chapters/<slug>/chapter.md # prose + markers
chapters/<slug>/exercises/<exN>/{prompt.md,starter.py,solution.py,tests.py (optional)}
snippets/                  # copied to build/<edition>/src/snippets
build/student|instructor/  # generated mdbook projects (safe to delete)
```

Repository: `src/` compiler + CLI, `tests/` node:test suites, `app/` Svelte frontend, `src-tauri/` Rust shell,
`dist-compiler/` and `dist-app/` generated bundles, `tools/svelte-check/` isolated svelte-check install, `example/` sample
project.

## book.yaml reference

```yaml
title: Python Through Projects        # book title (default "Untitled Book")
leak_markers: ["INSTRUCTOR-ONLY"]     # extra strings that must not appear in build/student
parts:                                # either parts...
  - title: Foundations                # optional part title
    chapters: [ch01-intro, ch02-loops]   # chapter folder names under chapters/
# ...or one flat untitled part:
# chapters: [ch01-intro, ch02-loops]
```

The editor rewrites only `parts`/`chapters` (drag and drop, new chapter) and `leak_markers` (Settings); other keys and
comments are kept.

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
- External edits to `book.yaml` or chapter files while the app is open are not picked up until the project is reopened.
- Closing the window does not wait for the 0.8 s autosave debounce; use Cmd/Ctrl+S before quitting if in doubt. Switching
  chapters/exercises/projects flushes edits first and refuses to switch if saving fails.
- Each mdbook server runs on its own port, so iframes are cross-origin: panes follow the app sidebar, not links clicked in
  the book; no scroll sync.
- Validation checks structure, not Python correctness; Run executes arbitrary exercise code with only a timeout.
- Exercise-ref ambiguity follows the compiler rule (first folder named `<prefix>` or `<prefix>-*`); duplicates are
  reported rather than disambiguated.
