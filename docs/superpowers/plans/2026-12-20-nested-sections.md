# Nested Sections Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sections nest to any depth, via slash-path names, across the model, build, validation, import and chapter tree UI.

**Architecture:** A section name becomes a slash path in the existing flat `[textbook.sections]` list; depth and parentage derive from the path. Pure helpers in `app/src/lib/bookModel.ts` (shared by the compiler and the app) carry the tree logic; compiler, import and UI consume them.

**Tech Stack:** TypeScript, node:test via tsx (`npm test`), Svelte 5 (runes), Tauri fs plugin, smol-toml.

**Spec:** `docs/superpowers/specs/2026-12-20-nested-sections-design.md`

## Global Constraints
- Flat existing books and `book.toml` files must behave and serialize identically (no rewrites).
- Section path segments: `/^[A-Za-z0-9][\w.-]*$/`, not ending `.md`, not `chapter|readme|index|summary` (case-insensitive).
- Files: `chapters/<slug>/<a>/<b>.md`; build output `src/<slug>/<a>/<b>.md`; drafts keyed `<slug>/<a>/<b>`.
- Run `npm test` and `npm run typecheck` before each commit.

## Review Focus
- Section whose parent is not listed: error naming the parent (Task 3 test).
- Child listed before its parent in the list: same error (Task 3).
- Removing a parent removes descendants and their drafts, siblings untouched (Task 1).
- Moving a parent moves its subtree; first/last sibling can't move past neighbours (Task 1).
- Stale nested files/folders in build output are pruned on rebuild (Task 3).

---

### Task 1: Tree helpers in bookModel

**Files:** Modify `app/src/lib/bookModel.ts`; Test `tests/bookModel.test.ts`

**Interfaces:**
- Produces (all exported from bookModel.ts):
  - `sectionDepth(name: string): number` (slashes count)
  - `sectionParent(name: string): string | null`
  - `isValidSectionPath(name: string): boolean` (every segment passes the old `isValidSectionName` rule; keep `isValidSectionName` for single segments)
  - `sectionSubtree(list: string[], index: number): [start: number, end: number]` (end exclusive; contiguous run of descendants following `list[index]`, i.e. names starting with `list[index] + "/"`)
  - `missingParents(list: string[]): { name: string; parent: string }[]` (parent absent from the list, or listed after the child)
  - `newSectionName(title, taken, parent?: string | null): string` — now returns the full path (`parent + "/" + unique slug`), uniqueness checked against `taken` full paths; reserved leaf rule as today
  - `addSection(sections, slug, name)` unchanged signature, but `addChildSection(sections, slug, parent: string | null, name: string)` inserts a full-path name after the last descendant of `parent` (append when parent null)
  - `moveSection(sections, slug, index, delta)` — now moves the whole subtree past the neighbouring sibling subtree; returns `sections` unchanged when no sibling exists in that direction
  - `canMoveSection(list: string[], index: number, delta: -1 | 1): boolean`
  - `removeSection(sections, drafts, slug, name)` — removes the section and all descendants (and their draft keys)
  - `renderSummary` — indent two spaces per `sectionDepth`; href `${slug}/${name}.md`; title key `sectionKey(slug, name)`

- [ ] **Step 1: Write failing tests** in `tests/bookModel.test.ts` (names/assertions):
  - `sectionDepth("a")===0`, `sectionDepth("a/b/c")===2`; `sectionParent("a/b")==="a"`, `sectionParent("a")===null`.
  - `isValidSectionPath("a/b")` true; `"a//b"`, `"a/readme"`, `"/a"`, `"a/b.md"` false.
  - `moveSection` with list `["a","a/x","a/y","b","b/z"]`, index 0, +1 → `["b","b/z","a","a/x","a/y"]`; index 1 (`a/x`), -1 → unchanged; index 1, +1 → `["a","a/y","a/x","b","b/z"]`.
  - `addChildSection` into `["a","a/x","b"]` parent `"a"`, name `"a/y"` → `["a","a/x","a/y","b"]`.
  - `removeSection` on `["a","a/x","a/x/q","b"]` removing `"a"` leaves `["b"]` and drops draft keys `ch/a`, `ch/a/x`, `ch/a/x/q`; removing `"a/x"` leaves `["a","b"]`.
  - `newSectionName("Not", ["chaining/not"], "chaining") === "chaining/not-2"`.
  - `missingParents(["a/b","a"])` and `missingParents(["x/y"])` each report one entry.
  - `renderSummary` with sections `{ch:["a","a/x","a/x/q"]}` produces lines `  - [A](ch/a.md)`, `    - [X](ch/a/x.md)`, `      - [Q](ch/a/x/q.md)` (title fn maps keys); a draft entry renders `[T]()`.
- [ ] **Step 2: Run** `npm test -- tests/bookModel.test.ts` (or `npx tsx --test tests/bookModel.test.ts`); expect FAIL.
- [ ] **Step 3: Implement** the helpers above in `bookModel.ts`; flat inputs must produce the same results as today.
- [ ] **Step 4: Run** the same command; expect PASS, plus `npm run typecheck`.
- [ ] **Step 5: Commit** `git commit -am "feat: nested section helpers"`.

---

### Task 2: Compiler config + validation

**Files:** Modify `src/compiler/config.ts`, `src/compiler/build.ts` (validate section, lines ~170-205); Test `tests/compiler.test.ts`

**Interfaces:**
- Consumes: `isValidSectionPath`, `missingParents`, `sectionKey` from Task 1.
- Produces: `config.ts` `isValidSectionName(name)` now accepts a slash path (delegates to `isValidSectionPath`); `loadSection(root, slug, name)` works for nested names (path.join with segments).

- [ ] **Step 1: Failing tests** (`tests/compiler.test.ts`), using the existing temp-project helper:
  - nested book (`sections = ["a","a/x"]`, files `chapters/ch/a.md`, `chapters/ch/a/x.md`) → `validate` returns no errors/warnings.
  - `sections = ["a/x"]` without `"a"` → an error whose message contains `parent "a"`.
  - `sections = ["a/x","a"]` → same error (child before parent).
  - `sections = ["a","a/readme"]` → error "not allowed".
  - Unlisted nested file `chapters/ch/a/zz.md` → warning containing `a/zz.md` is not listed; folders other than `exercises` are scanned recursively, `exercises/` is skipped.
- [ ] **Step 2: Run** `npx tsx --test tests/compiler.test.ts`; expect FAIL.
- [ ] **Step 3: Implement.** In `validate`: report one error per `missingParents` entry (`section "<name>" of chapter "<slug>" needs its parent "<parent>" listed before it`); replace the flat `readdirSync` orphan scan with a recursive walk (skip `exercises` and dot-folders) yielding relative section paths; update the invalid-name message (drop "without folders"). Duplicate and draft logic unchanged.
- [ ] **Step 4: Run** tests + typecheck; expect PASS.
- [ ] **Step 5: Commit** `git commit -am "feat: validate nested sections"`.

---

### Task 3: Build output for nested sections

**Files:** Modify `src/compiler/build.ts` (`outRelPath` docs, build loop ~lines 260-295); Test `tests/compiler.test.ts`

**Interfaces:** Consumes Task 2. `outRelPath(slug, section)` already yields `src/<slug>/<a>/<b>.md` for slash names; verify, don't change signature.

- [ ] **Step 1: Failing tests:** build (mdbook: false) the nested book from Task 2 plus a draft `ch/a/y`: expect `build/student/src/ch/a.md`, `.../ch/a/x.md` exist; `SUMMARY.md` contains `- [A](ch/a.md)`, `  - [X](ch/a/x.md)`, `  - [Y]()`. Then rename `x` away (remove from list and files) and rebuild with `clean: false`: `src/ch/a/x.md` no longer exists and the empty `src/ch/a/` folder is gone. Also an include `{{#include ../../code/hello.py}}` in `a/x.md` validates (no warning) — `includeTarget` resolves relative to the nested output path.
- [ ] **Step 2: Run;** expect FAIL.
- [ ] **Step 3: Implement.** Before writing a section, `mkdirSync(path.dirname(target), {recursive:true})`. Replace the `files` set of top-level names with a set of all written relative paths; the prune step walks the chapter output dir recursively, deleting files not in the set and then empty directories. The `files.has(\`${name}.md\`)` dedupe becomes a `seen` set of names.
- [ ] **Step 4: Run** tests + typecheck; expect PASS.
- [ ] **Step 5: Commit** `git commit -am "feat: build nested sections"`.

---

### Task 4: Import keeps depth

**Files:** Modify `src/compiler/import.ts` (the `planImport` chapter/children loop, `sectionNameFor`; apply step if it assumes flat names); `src/cli.ts` unaffected. Test `tests/import.test.ts`

**Interfaces:** `ImportPlan.sections` values are now slash paths; `ImportFile.section` is a slash path; no flatten warning.

- [ ] **Step 1: Failing tests:** SUMMARY with
  `- [Boolean Algebra](ba/README.md)`, `  - [Truth Tables](ba/truth.md)`, `  - [Chaining](ba/chain.md)`, `    - [Not](ba/chain/not.md)`, `    - [And](ba/chain/and.md)`, and a title-only `  - [Laws]()` with a child `    - [De Morgan](ba/laws/dm.md)`. Expect `plan.sections` = `["truth","chain","chain/not","chain/and","laws","laws/dm"]` (leaf = file stem; `README.md` in a folder uses the folder name), `laws` in `drafts` under key `<slug>/laws`, no "flattened" warning, files copied to `chapters/<slug>/chain/not.md`, and `validate` on the applied project has no errors. Relative links inside copied pages still resolve (reuse existing rewriteLinks test style).
- [ ] **Step 2: Run** `npx tsx --test tests/import.test.ts`; expect FAIL.
- [ ] **Step 3: Implement.** Track a stack of surviving ancestors while walking `ch.children` in order: a child's name = `<nearest surviving ancestor's full name>/<leaf>`, where leaf comes from `sectionNameFor` reduced to a single segment (stem, or folder name for README), made free among siblings (reserved leaf names get `-page`). An entry whose link was skipped is not an ancestor; its children attach to the next surviving ancestor. Remove the `flattened` counter and warning. When copying files in `applyImport`, `mkdirSync` the parent of `chapters/<slug>/<name>.md`.
- [ ] **Step 4: Run** all tests + typecheck; expect PASS.
- [ ] **Step 5: Commit** `git commit -am "feat: import preserves nested sections"`.

---

### Task 5: App plumbing (files, viewer, issue jumps)

**Files:** Modify `app/src/lib/project.ts`, `app/src/lib/viewer.ts`, `app/src/lib/validation.ts`; Test `tests/viewer.test.ts`, plus a jumpTarget test (add to the existing validation tests file if present, else `tests/viewer.test.ts`).

**Interfaces:**
- `chapterUrl(port, slug, section)` encodes each path segment: section `"a/x"` → `.../<slug>/a/x.html`.
- `jumpTarget` regex captures nested section path: `chapters/ch/a/x.md` → `{ slug: "ch", section: "a/x" }`; `chapters/ch/exercises/ex1` still an exercise.
- `project.ts`: `sectionFile` joins path segments; `createSection(root, slug, title, taken, parent?: string | null)` returns `{name, text}` with full-path `name`, `mkdir -p` of the parent folder before writing; `startPage` mkdirs the page's own folder (`dirname`); `deletePage` unchanged (never removes folders).

- [ ] **Step 1: Failing tests:** `chapterUrl(8000,"ch","a/x")` ends `/ch/a/x.html`; the two jumpTarget cases above.
- [ ] **Step 2: Run;** expect FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run** tests + typecheck; expect PASS.
- [ ] **Step 5: Commit** `git commit -am "feat: nested section files, viewer URLs and issue jumps"`.

---

### Task 6: Chapter tree UI and App wiring

**Files:** Modify `app/src/ChapterTree.svelte`, `app/src/App.svelte` (newSection ~256, removeEntry ~285, moveSectionBy ~330, outline title fallback ~448), `app/src/app.css` if tree styles live there; verify with `npm run check:svelte` and a manual run.

**Interfaces:**
- `ChapterTree` prop changes: `onnewsection(slug, title, outline, parent: string | null)`; `onmovesection(slug, index, delta)` unchanged; `onremove` unchanged (App handles the subtree).
- UI: each section row gets `style` indent of `depth * 14px` plus a left guide line; a toggle arrow (▸/▾) on rows that have children, with collapsed state kept in a `Set` of `slug/name` keys (new nodes start expanded; selecting a hidden section's ancestor chain stays expanded); hidden descendants not rendered; label fallback uses the last path segment; move arrows use `canMoveSection`; each section row gets a `+` button ("Add child section") opening the same inline form with `parent` set; the chapter-level `+ New section` adds top-level (parent null). Remove menu on a section with descendants shows "Removes N nested section(s) too".
- `App.svelte`: `newSection(slug, title, outline, parent)` uses `newSectionName(title, list, parent)` / `createSection(..., parent)` and `addChildSection`; `removeEntry` for a section computes the subtree from `sectionSubtree`, deletes each file for mode `delete`, and passes through `removeSection` (already subtree-aware); `undo` mode applies to the selected node only; closing the open page if it is inside the removed subtree. Outline title fallback uses the last segment.

- [ ] **Step 1:** Implement the ChapterTree changes (derive per-row `depth`, `hasChildren`, `hidden` from the section list with Task 1 helpers).
- [ ] **Step 2:** Implement App.svelte changes above.
- [ ] **Step 3: Verify:** `npm run typecheck`, `npm run check:svelte`, `npm test` all pass.
- [ ] **Step 4: Manual check:** `npm run dev`, open `example/` (or a copy), build the Boolean Algebra example from the request (Truth Tables, Chaining Conditions > not/and/or): confirm indentation, collapse, child add, subtree move, subtree remove, Outline panel indentation, and the build output.
- [ ] **Step 5: Commit** `git commit -am "feat: nested sections in the chapter tree"`.

---

### Task 7: Docs and example

**Files:** Modify `README.md` (sections docs), `src/compiler/config.ts` doc comment, `example/book.toml` + add `example/chapters/ch01-intro/why-python/` nested sample page.

- [ ] **Step 1:** Document slash-path sections and the file layout in README and the config.ts header comment.
- [ ] **Step 2:** Add a nested example (`"why-python/history"`), run `npx tsx src/cli.ts build example --no-mdbook` (check `src/cli.ts` for the exact flag) and confirm no issues.
- [ ] **Step 3:** `npm test && npm run typecheck`, then commit `git commit -am "docs: nested sections"`.

## Self-review
Spec coverage: storage (T1-3), build/SUMMARY (T1, T3), validation + missing parents (T2), drafts at depth (T1, T3, T4), tree UI (T6), remove-with-descendants (T1, T6), import (T4), viewer/jump (T5). Interface names consistent across tasks (`sectionSubtree`, `missingParents`, `addChildSection`, `canMoveSection`, `isValidSectionPath`).
