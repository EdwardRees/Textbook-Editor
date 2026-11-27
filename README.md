# Textbook Editor

See `IDEA.md` for the plan.

## Compiler CLI (Phase 1)

```
npm install
npm run textbook -- <args>     # runs src/cli.ts via tsx (see src/cli.ts for commands)
npm test                       # compiler tests + editor logic tests
npm run typecheck              # tsc for compiler and app .ts files
```

## Desktop app (Phase 2)

Requires Node, Rust (cargo), and the Tauri 2 prerequisites for your OS.

```
npm run tauri dev              # dev app with hot reload (Vite on :1420)
npm run tauri build -- --debug --no-bundle   # compile a debug binary
npm run dev                    # frontend only in a browser (no file access; Tauri APIs unavailable)
npm run build:app              # frontend bundle to dist-app/
```

Click "Open project...", pick a folder containing `book.yaml` (try `example/`). The last project is
remembered. Layout: `app/` (Svelte + Vite frontend), `src-tauri/` (thin Rust shell using the
dialog, fs and persisted-scope plugins), pure book.yaml logic in `app/src/lib/bookModel.ts`.

## Viewer, build and leak check (Phase 3)

Needs `node` and `mdbook` installed. GUI apps do not inherit the shell PATH, so the app looks in
`/opt/homebrew/bin`, `/usr/local/bin`, `~/.cargo/bin` (plus a few more) and then `PATH`; a path override can be
stored in localStorage key `textbook-editor:tool-paths` (`{"mdbook": "...", "node": "..."}`; settings UI comes in Phase 5).
A clear banner is shown when a tool is missing.

```
npm run build:compiler    # bundles src/cli.ts to dist-compiler/cli.mjs (also run by build:app)
cd src-tauri && cargo test   # includes a real `mdbook serve` start/fetch/stop test (skips if mdbook is absent)
```

Architecture
- **Compiler invocation:** the Rust shell runs `node dist-compiler/cli.mjs ...` (`run_compiler` command) and streams
  stdout/stderr as `build-log` events. The CLI is pre-bundled with esbuild so the app needs only `node`, not `tsx` or
  `node_modules`, at runtime (the bundle is also declared as a Tauri resource; debug builds fall back to the repo copy).
- **Server manager** (`src-tauri/src/servers.rs`): `start_server(edition, projectDir, mdbook?) -> port`, `stop_server`,
  `stop_all_servers`, `server_status`. Runs `mdbook serve --hostname 127.0.0.1 --port <free port>` in `build/<edition>`
  (port found by binding port 0). Output goes to `server-log` events, unexpected exits to `server-exit`. All children are
  killed on window destroy / `ExitRequested` / `Exit`, and on project close or switch.
- **Status** (`stopped|starting|building|ready|error`) is derived in `app/src/lib/viewer.ts` from mdbook's log lines.
- **Edit-to-view:** after autosave (if "Preview on save", default on) the app debounces, then runs the compiler with
  `--no-mdbook --no-clean`, which rewrites only changed files under `build/<edition>/src` and removes stale ones, so the
  running `mdbook serve` rebuilds and live-reloads. The **Build** button does a full clean build (it stops servers first,
  because a clean build deletes the directory `mdbook serve` watches, then restarts them) and ends with a leak check.
  Editions are always built one after another.
- **Viewer:** Single (Student/Instructor toggle) or Split (Student left, Instructor right). Leaving split stops the extra
  server after 5 s unless "Keep both servers warm" is on. Panes follow the selected chapter (`<slug>.html`).
  Settings are per project (localStorage).
- **Check student build** runs `leakCheck` on `build/student` and lists findings in the Build log.

CLI additions: `--no-clean` (in-place update) and `--edition <name>`.

## Exercise editor and runner (Phase 4)

Use "Show exercises" under the chapter editor. It lists `chapters/<slug>/exercises/*/` for the selected chapter, with
Prompt / Starter / Solution / Tests tabs (CodeMirror, markdown or python, debounced autosave, Cmd/Ctrl+S).
- **New exercise** creates the next free `exN` with template `prompt.md`, `starter.py`, `solution.py`. A missing file shows
  a "Create" button; missing prompt/starter/solution are flagged with `!` (tests are optional).
- **Insert marker** puts `{{exercise <prefix>/<exN>}}` at the chapter editor cursor. The prefix is the folder name before the
  first `-` (`ch02-loops` -> `ch02`), which is what `resolveExerciseDir` matches; a note appears if two chapters share a prefix.
- **Run starter / Run solution / Run tests** run `python3 -B -u <file>` with cwd set to the exercise folder (so tests.py can
  `from solution import total`). Pending edits are saved first. Default timeout 10 s (field in the panel); on timeout the whole
  process group is SIGKILLed. Only one run per exercise at a time; output is capped at 256 KB per stream.
- Rust command `run_python(python, file, cwd, timeoutSecs, args?) -> {stdout, stderr, exit_code, timed_out}`
  (`src-tauri/src/runner.rs`, async via spawn_blocking). Python is found in `/opt/homebrew/bin`, `/usr/local/bin`,
  `~/.pyenv/shims`, `~/.local/bin`, `~/.asdf/shims`, `/usr/bin` (python3, then python), then PATH; override with
  `{"python": "/path/to/python"}` in the `textbook-editor:tool-paths` localStorage object.
- Pure logic (`app/src/lib/exerciseModel.ts`) is tested in `tests/exercises.test.ts`; `cargo test` covers success, nonzero
  exit, stderr, timeout with process-tree kill, the one-run lock, and the real `example/` exercise (starter, solution, tests.py).
- Added one Tauri permission: `fs:allow-read-dir`. Custom commands need none.
