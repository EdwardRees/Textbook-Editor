# Offline Textbook Editor: Project Plan

A standalone desktop app for authoring a technical Python-through-projects textbook, with separate **student** and **instructor** editions, built on top of **mdbook**.

---

## 1. Overview

### The book
- A technical textbook that teaches Python through projects.
- Currently built with **mdbook**, plus a separate, existing **Python preprocessor** that runs Python code inside mdbook (not built into mdbook).
- Readers use plain mdbook output. They never touch the editor.

### The editor
The editor exists only to help the author **write, organize, and compile** the book. It should support:
- Chapter breakdowns and ordering
- Writing chapters in the app
- Code snippets
- Code exercises with solutions
- Student vs. instructor edition handling
- Compiling the full mdbook
- Viewing the built book inside the app

### Guiding principle
**The project folder of plain files is the source of truth; the editor is a view over it.** This keeps everything mdbook-compatible, git-friendly, and fully offline.

### Non-goals
- No Python backend or server for the editor. The existing mdbook preprocessor already handles code execution during builds.
- No hosting or accounts. This is a local tool.
- Readers do not need the editor.

---

## 2. Project Layout

```
book.toml                  # mdbook config + [textbook] table: chapter order, parts, edition flags
chapters/
  ch02-loops/
    chapter.md             # prose + custom markers
    exercises/
      ex1/
        prompt.md
        starter.py
        solution.py
        tests.py           # optional
code/                      # reusable code includes ({{#include ../code/x.py}}); snippets/ also works
build/
  student/                 # generated mdbook project
  instructor/              # generated mdbook project
```

---

## 3. Content Model

### Chapters
Markdown files with a few custom blocks:

| Syntax | Purpose |
|---|---|
| `:::instructor` ... `:::` | Notes visible only in the instructor edition |
| `{{exercise ch02/ex1}}` | Pulls in an exercise folder (similar to mdbook's `{{#include}}`) |

### Exercises
Exercises are **folders**, not inline blocks, because:
- Code gets real syntax highlighting.
- Each file can be run and tested on its own.
- The solution can never leak by accident.

### Code snippets
Either:
- Inline fenced code blocks (runnable through your existing preprocessor), or
- Includes from the `snippets/` folder.

---

## 4. Editor Features

1. **Chapter tree sidebar** with drag-and-drop ordering that writes back to `book.toml`.
2. **Split Markdown editor** with live preview.
3. **Exercise panel** with tabs for Prompt / Starter / Solution / Tests, and a **Run** button.
4. **Edition toggle** to preview the page as Student or Instructor.
5. **Build button** that compiles both editions and shows the log.
6. **Embedded book viewer** (see section 7).
7. **Validation**: missing solutions, broken `{{exercise}}` references, and similar problems.
8. **Leak check** for the student build (see section 8).

---

## 5. Technology Stack

| Layer | Choice | Notes |
|---|---|---|
| Desktop shell | **Tauri 2** | Rust used only for thin glue: file access, spawning processes. Plugins cover most of it. |
| Frontend | **Svelte + Vite** (not SvelteKit) | No routing or SSR needed. |
| Editor | **CodeMirror 6** | Markdown and Python highlighting. |
| Markdown preview | Any Markdown renderer | In-editor live preview. |
| Book rendering | **mdbook** (external binary) | Spawned by the app. |
| Code execution during builds | Your existing **Python preprocessor** | Configured in `book.toml`; the app never needs to know about it. |

Electron remains a fallback if Rust becomes a barrier, at the cost of a larger app.

---

## 6. Architecture and Build Pipeline

### What the app does vs. what it delegates

- **App:** reads and writes the project folder, manages the chapter tree, handles edition logic, shows validation errors.
- **mdbook:** the app spawns `mdbook build` / `mdbook serve` and streams logs into a panel.
- **Python preprocessor:** runs inside mdbook via `book.toml`.
- **Exercise Run button (optional):** spawns the user's `python` on `starter.py` or `solution.py` with a timeout.

### Edition build, in order
1. Generate `SUMMARY.md` from `book.toml`.
2. Copy sources into `build/student/` and `build/instructor/`.
3. **Student copy:** strip `:::instructor` blocks and omit solution files. This must happen **before** mdbook runs so solutions never reach the search index or page source.
4. **Instructor copy:** inline solutions (or place them in a collapsible block) and include instructor notes.
5. Run `mdbook build` in each folder, which triggers the Python preprocessor.

The output is two ordinary mdbook projects.

### Design decision: where does edition logic live?
- **Option A (default):** inside the app. Simpler, less to maintain.
- **Option B:** a second small mdbook preprocessor handling edition stripping and `{{exercise}}` expansion, which the app also calls. The book then builds from a plain checkout without the editor, at the cost of more maintenance.

### First-run setup
Desktop apps often don't inherit the shell's `PATH`. On first run the app should:
- Detect `mdbook` and `python` on the PATH.
- Let the user set paths manually if they are missing.

### Running code safely
Exercise runs and previews execute in a subprocess with a timeout.

---

## 7. Embedded Book Viewer

### Approach: `mdbook serve` in an iframe
- The app spawns `mdbook serve` on a **free localhost port** against `build/student/` or `build/instructor/`.
- A Svelte `<iframe>` points at that port.
- You get mdbook's real theme, search, and live reload, so the preview matches what readers get.
- "Preview this chapter" opens the iframe at that chapter's URL, following the sidebar selection.
- Tauri config needs a CSP allowing `frame-src http://localhost:*`.
- Kill child processes on app exit and on project close to avoid orphaned servers.

### Alternative: static build via asset protocol
Run `mdbook build` and show the output without a server. Simpler, but no live reload, and search and some JS behave less reliably outside http. Only worth it if zero background processes is a priority.

### View modes
- **Single (default):** one server for the active edition plus a Student/Instructor toggle.
- **Split:** Student on the left, Instructor on the right, both following the selected chapter. The second server starts when entering split mode.
- **Leaving split:** stop the extra server, optionally after a short idle delay.
- **Settings:** remember the last mode per project; optional "keep both servers warm" toggle (off by default).

### Server manager (Tauri/Rust layer)
- `start(edition) -> port`
- `stop(edition)`
- `status()`
- Always bind to a free port so multiple servers or projects never collide.

### Edit-to-view flow
1. Edit a chapter and save (or autosave after a pause).
2. The app regenerates the edition folder(s): strip or inline blocks, expand `{{exercise}}`, regenerate `SUMMARY.md` if the tree changed.
3. A running `mdbook serve` detects changes, rebuilds (running the Python preprocessor), and the iframe reloads.

### Performance notes
- The preprocessor executes code, so rebuilds may be slow.
- Debounce saves and offer a **"preview on save"** toggle versus a manual refresh button.
- In split mode the preprocessor runs twice per save: build editions **sequentially** and show per-pane status (starting, building, ready, error).

### Known limitations
- Each server runs on a different port, so iframes are cross-origin. Panes sync only from the app's sidebar, not from links clicked inside the book.
- No scroll sync between panes. This is acceptable because split view is mainly for comparing the same chapter.

---

## 8. Leak Check (Student Build)

A **"Check student build"** action that scans `build/student/` (HTML and the search index) for:
- Contents of solution files
- Leftover `:::instructor` remnants
- User-defined marker strings

It is cheap, runs offline, and works whether or not split view is open.

---

## 9. Svelte Component Map

| Component | Responsibility |
|---|---|
| `ChapterTree` | Drag-and-drop chapter and part ordering; writes `book.toml` |
| `MarkdownEditor` | CodeMirror 6 editor with live preview |
| `ExercisePanel` | Prompt / Starter / Solution / Tests tabs and Run button |
| `BookViewer` | One or two iframes, edition toggle, per-pane status |
| `BuildLog` | Streams output from builds and servers |

State (in stores): `viewerMode` (`single` | `split`), `activeEdition`, selected chapter, per-pane server status.

Suggested layout: editor on the left, viewer on the right, with a toggle to make the viewer full width for reading.

---

## 10. Phases

1. **Compiler (CLI module):** folder structure to two editions, no UI. Build this first, so the editor becomes a friendly way to edit files you already trust.
2. **Tauri shell:** chapter tree and Markdown editor.
3. **Viewer:**
   1. Single-view viewer with server management
   2. Split mode
   3. Leak check
4. **Exercise editor and runner.**
5. **Validation and polish:** missing solutions, broken references, first-run setup, settings persistence.

---

## 11. Open Decisions

- Edition logic: inside the app (Option A) or as a second preprocessor (Option B)?
- Default for "preview on save" versus manual refresh.
- Whether the exercise Run button includes running `tests.py`, or only runs the starter and solution.
- Which markers to use for the leak check besides solution contents and instructor blocks.
- Rust experience: Tauri is the choice, with Electron as a fallback.

---

## 12. Summary of Decisions Made

- Standalone desktop app (**Tauri 2 + Svelte**), fully offline.
- No Python backend. The existing mdbook preprocessor handles code execution.
- Plain files on disk are the source of truth; exercises are folders.
- Two generated mdbook projects (student and instructor), with student stripping done before mdbook runs.
- Embedded viewer via `mdbook serve` in an iframe, **single view by default** with an optional **split view**.
- Leak check included as a safety net for the student edition.
