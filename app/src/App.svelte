<script lang="ts">
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import ChapterTree from "./ChapterTree.svelte";
  import MarkdownEditor from "./MarkdownEditor.svelte";
  import ExercisePanel from "./ExercisePanel.svelte";
  import CodePanel from "./CodePanel.svelte";
  import BookViewer from "./BookViewer.svelte";
  import BuildLog from "./BuildLog.svelte";
  import OutlinePanel from "./OutlinePanel.svelte";
  import ValidationPanel from "./ValidationPanel.svelte";
  import GitPanel from "./GitPanel.svelte";
  import { GitSession } from "./lib/gitSession.svelte.ts";
  import { EditLock } from "./lib/editLock.ts";
  import SettingsDialog from "./SettingsDialog.svelte";
  import { countIssues, type JumpTarget } from "./lib/validation.ts";
  import {
    defaultKV, isFirstRun, loadGlobalSettings, loadToolPaths, missingTools, saveGlobalSettings, type GlobalSettings,
  } from "./lib/settings.ts";
  import { detectAll, detectWakaTime, sendHeartbeat } from "./lib/tools.ts";
  import { WakaTimeTracker } from "./lib/wakatime.ts";
  import { findPython } from "./lib/exercises.ts";
  import { markerInsertion } from "./lib/exerciseModel.ts";
  import { ViewerSession } from "./lib/session.svelte.ts";
  import {
    parseParts, parseSections, parseDrafts, parseTitle, parseLeakMarkers, setLeakMarkers, serializeParts, addChapter, addChildSection, moveSection,
    allSlugs, slugify, uniqueSlug, extractTitle, renderSummary, sectionKey, newSectionName, removeSection, removeChapter, isStubPage, sectionSubtree, type Part, type Sections, type Drafts,
  } from "./lib/bookModel.ts";
  import {
    pickProjectFolder, checkAccess, getLastProject, setLastProject, readBook, writeBook, readChapter, writeChapter,
    createChapter, chapterTitle, readSection, writeSection, createSection, sectionTitle, startPage, liveDrafts, deletePage,
  } from "./lib/project.ts";

  let root: string | null = $state(null);
  let bookTitle = $state("");
  let bookText = $state("");
  let parts: Part[] = $state([]);
  let titles: Record<string, string> = $state({});
  let sections: Sections = $state({});
  /** outline-only entries (no file yet), keyed by chapter slug or "<slug>/<section>" */
  let drafts: Drafts = $state({});
  let showOutline = $state(false);
  /** last segment of a section path ("chaining-conditions/not" -> "not"), used when a page has no title */
  const leafName = (name: string) => name.slice(name.lastIndexOf("/") + 1);
  let selected: string | null = $state(null);
  /** a section of the selected chapter (chapters/<selected>/<name>.md); null = the chapter text itself */
  let selectedSection: string | null = $state(null);
  let content: string | null = $state(null);
  let error = $state("");
  let busy = $state(false);
  let editor: MarkdownEditor | undefined = $state();
  let showExercises = $state(false);
  let showCode = $state(false);
  let codePanel: CodePanel | undefined = $state();
  let showValidation = $state(false);
  let showGit = $state(false);
  /** bumped to remount the open page's editors with content re-read from disk (after a pull) */
  let pageEpoch = $state(0);
  let showSettings = $state(false);
  let firstRun = $state(false);
  let global: GlobalSettings = $state(loadGlobalSettings());
  let focus: { exercise: string; n: number } | null = $state(null);
  let exPanel: ExercisePanel | undefined = $state();
  let selectToken = 0;
  /** an mdBook project (src/SUMMARY.md, no chapters yet) that can be imported; null = nothing to offer */
  let importOffer: { chapters: number; sections: number; warnings: string[] } | null = $state(null);
  let importing = $state(false);
  const session = new ViewerSession();
  const gitSession = new GitSession();
  /** true while a pull (and the reload after it) may rewrite files open in the editors or book.toml: the editor pane and the chapter list are inert */
  let editorsLocked = $state(false);
  const editLock = new EditLock((on) => {
    editorsLocked = on;
    if (on) (document.activeElement as HTMLElement | null)?.blur?.(); // no keystroke lands in a focused editor
  });
  const waka = new WakaTimeTracker(sendHeartbeat);

  /** Re-reads the WakaTime settings (and looks for wakatime-cli when enabled) for the current project. */
  async function configureWaka() {
    const g = loadGlobalSettings();
    let cli: string | null = null;
    if (g.wakatime) {
      try { cli = (await detectWakaTime(g.wakatimePath)).path; } catch { cli = null; }
    }
    waka.configure({ enabled: g.wakatime, cli, project: bookTitle, hideFileNames: g.wakatimeHideNames });
  }
  let counts = $derived(countIssues(session.issues));

  /** Saves pending edits in the chapter and exercise editors; false (with a message) if something could not be written. */
  async function flushEditors(): Promise<boolean> {
    try {
      const a = editor ? await editor.flush() : true;
      const b = exPanel ? await exPanel.flush() : true;
      const c = codePanel ? await codePanel.flush() : true;
      if (a && b && c) return true;
    } catch { /* fall through */ }
    error = "Could not save your latest edits (see the editor's status bar). Nothing was switched.";
    return false;
  }

  async function openProject(path: string) {
    if (root && !(await flushEditors())) return;
    busy = true;
    error = "";
    try {
      bookText = await readBook(path);
      await checkAccess(path);
      parts = parseParts(bookText);
      sections = parseSections(bookText);
      drafts = await liveDrafts(path, parseDrafts(bookText));
      selectedSection = null;
      bookTitle = parseTitle(bookText);
      root = path;
      void configureWaka();
      selected = null;
      content = null;
      titles = {};
      showExercises = false;
      showCode = false;
      showValidation = false;
      showGit = false;
      showOutline = false;
      focus = null;
      importOffer = null;
      session.open(path)
        .catch((e) => (error = `Viewer could not start: ${e}`)) // stops the previous project's servers first
        .then(() => checkImport(path));
      setLastProject(path);
      void gitSession.open(path, loadGlobalSettings().gitPath);
      await loadTitles();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      root = null;
      selected = null;
      selectedSection = null;
      content = null;
      parts = [];
      sections = {};
      drafts = {};
      titles = {};
      session.close().catch(() => {});
      gitSession.close();
      showGit = false;
      setLastProject(null);
    } finally {
      busy = false;
    }
  }

  /** Runs the bundled compiler's `import` command; `dryRun` only reports what would happen. */
  async function runImport(path: string, dryRun: boolean) {
    const node = session.paths.node;
    if (!node) throw new Error("Node.js was not found, so the import cannot run (see Settings).");
    const r = await invoke<{ stdout: string; stderr: string; code: number }>("run_compiler_capture", {
      node, args: ["import", path, "--json", ...(dryRun ? ["--dry-run"] : [])],
    });
    const out = JSON.parse(r.stdout.trim() || "{}");
    if (!out.ok) throw new Error(out.error ?? (r.stderr.trim() || "Import failed."));
    return out as { chapters: number; sections: number; warnings: string[] };
  }

  async function checkImport(path: string) {
    importOffer = null;
    try {
      const out = await runImport(path, true);
      if (root === path && out.chapters > 0) importOffer = { chapters: out.chapters, sections: out.sections ?? 0, warnings: out.warnings };
    } catch { /* not an mdBook project, or nothing to import: no offer */ }
  }

  async function doImport() {
    if (!root || importing) return;
    const r = root;
    importing = true;
    error = "";
    try {
      await runImport(r, false);
      importOffer = null;
      root = null; // force a clean reopen so the new chapter list is read
      await openProject(r);
    } catch (e) {
      error = `Import failed: ${e instanceof Error ? e.message : e}`;
    } finally {
      importing = false;
    }
  }

  async function loadTitles() {
    if (!root) return;
    const r = root;
    for (const slug of allSlugs(parts)) {
      if (titles[slug] === undefined) {
        const t = await chapterTitle(r, slug);
        if (root === r) titles[slug] = t;
      }
      for (const name of sections[slug] ?? []) {
        const key = `${slug}/${name}`;
        if (titles[key] === undefined) {
          const t = await sectionTitle(r, slug, name);
          if (root === r) titles[key] = t;
        }
      }
    }
  }

  async function choose() {
    try {
      const p = await pickProjectFolder();
      if (p) await openProject(p);
    } catch (e) {
      error = String(e);
    }
  }

  async function reorder(next: Part[]) {
    const prev = parts;
    const r = root!;
    parts = next;
    try {
      const text = serializeParts(bookText, next);
      await writeBook(r, text);
      bookText = text; // only after a successful write, so a failure leaves text and tree consistent
      session.requestValidation();
    } catch (e) {
      parts = prev;
      error = `Could not write book.toml: ${e}`;
    }
  }

  /** Opens a chapter (section = null) or one of its sections. */
  async function select(slug: string, section: string | null = null) {
    if (slug === selected && section === selectedSection) return;
    error = "";
    const my = ++selectToken;
    const r = root!;
    if (!(await flushEditors())) return;
    try {
      const key = section ? sectionKey(slug, section) : slug;
      const draftTitle = drafts[key];
      let text: string | null;
      if (draftTitle !== undefined) {
        // an outline-only entry: writing starts by creating its file (an existing file is never overwritten)
        text = await startPage(r, slug, section, draftTitle);
        if (my !== selectToken || root !== r) return;
        const { [key]: _started, ...rest } = drafts;
        await persist(parts, sections, rest);
        titles[key] = extractTitle(text, section ? leafName(section) : slug);
      } else {
        text = section ? await readSection(r, slug, section) : await readChapter(r, slug);
      }
      if (my !== selectToken || root !== r) return; // a newer click or a project switch won
      if (text == null) {
        error = `chapters/${slug}/${section ? `${section}.md` : "chapter.md"} does not exist.`;
        return;
      }
      selected = slug;
      selectedSection = section;
      content = text;
      focus = null;
    } catch (e) {
      error = `Could not read ${section ? "section" : "chapter"}: ${e}`;
    }
  }

  /** Writes book.toml with new parts and/or sections; state changes only after the write succeeded. */
  async function persist(nextParts: Part[], nextSections: Sections, nextDrafts: Drafts = drafts) {
    const text = serializeParts(bookText, nextParts, nextSections, nextDrafts);
    await writeBook(root!, text);
    bookText = text;
    parts = nextParts;
    sections = nextSections;
    drafts = nextDrafts;
    session.requestValidation();
  }

  /** Adds a section to a chapter; `parent` = the section path to nest it under (null = top level). */
  async function newSection(slug: string, title: string, outline = false, parent: string | null = null) {
    error = "";
    try {
      if (outline) {
        // outline only: list it in book.toml with its title, create no file
        const name = newSectionName(title, sections[slug] ?? [], parent);
        await persist(parts, addChildSection(sections, slug, parent, name), { ...drafts, [sectionKey(slug, name)]: title });
        return;
      }
      if (!(await flushEditors())) return;
      const r = root!;
      const { name, text } = await createSection(r, slug, title, sections[slug] ?? [], parent);
      await persist(parts, addChildSection(sections, slug, parent, name));
      titles[sectionKey(slug, name)] = extractTitle(text, leafName(name));
      selectToken++;
      selected = slug;
      selectedSection = name;
      content = text;
    } catch (e) {
      error = `Could not create section: ${e}`;
    }
  }

  /**
   * Removes a chapter (section = null) or section. A section goes together with its nested sections.
   *  entry  - out of the outline/book; its file, if any, stays on disk
   *  delete - also deletes the section's file and its nested sections' files (chapters are never deleted from disk here)
   *  undo   - back to an outline-only entry: the page is deleted only while it is still just its heading (this one
   *           page only; its nested sections stay as they are)
   */
  async function removeEntry(slug: string, section: string | null, mode: "entry" | "delete" | "undo") {
    error = "";
    const r = root!;
    const key = section ? sectionKey(slug, section) : slug;
    try {
      if (!(await flushEditors())) return;
      const isDraft = key in drafts;
      const fallback = section ? leafName(section) : slug;
      if (mode === "undo" && !isDraft) {
        const text = section ? await readSection(r, slug, section) : await readChapter(r, slug);
        const title = titles[key] ?? drafts[key] ?? fallback;
        if (text != null && !isStubPage(text, title)) {
          error = `"${title}" has text in it, so it can't go back to an outline entry without losing that text. Use "Remove from book" to keep the file, or "Delete file".`;
          return;
        }
        if (!section && (sections[slug]?.length ?? 0) > 0) {
          error = `"${title}" still has sections; remove or move them first.`;
          return;
        }
      }
      // the section and everything nested under it (just the one page for undo)
      const list = sections[slug] ?? [];
      const at = section ? list.indexOf(section) : -1;
      const subtree = !section ? [] : mode === "undo" || at < 0 ? [section] : list.slice(...sectionSubtree(list, at));
      const open = selected === slug && (!section || (selectedSection !== null && subtree.includes(selectedSection)));
      if (open) {
        selectToken++; // the page is going away: close the editor first so it cannot save the file back
        selected = null;
        selectedSection = null;
        content = null;
      }
      if (mode === "undo") {
        const title = titles[key] ?? drafts[key] ?? fallback;
        if (!isDraft) await deletePage(r, slug, section);
        await persist(parts, sections, { ...drafts, [key]: title });
        return;
      }
      if (mode === "delete") {
        for (const name of subtree) if (!(sectionKey(slug, name) in drafts)) await deletePage(r, slug, name);
      }
      if (section) {
        const next = removeSection(sections, drafts, slug, section);
        await persist(parts, next.sections, next.drafts);
      } else {
        const next = removeChapter(parts, sections, drafts, slug);
        await persist(next.parts, next.sections, next.drafts);
      }
    } catch (e) {
      error = `Could not remove: ${e}`;
    }
  }

  async function moveSectionBy(slug: string, index: number, delta: -1 | 1) {
    try {
      await persist(parts, moveSection(sections, slug, index, delta));
    } catch (e) {
      error = `Could not write book.toml: ${e}`;
    }
  }

  async function newChapter(title: string, partIndex: number, outline = false) {
    error = "";
    try {
      const slug = uniqueSlug(slugify(title), [...allSlugs(parts), "code", "snippets"]);
      if (outline) {
        await persist(addChapter(parts, slug, partIndex), sections, { ...drafts, [slug]: title });
        return;
      }
      if (!(await flushEditors())) return;
      const text = await createChapter(root!, slug, title);
      const next = addChapter(parts, slug, partIndex);
      await persist(next, sections);
      titles[slug] = extractTitle(text, slug);
      selectToken++;
      selected = slug;
      selectedSection = null;
      content = text;
    } catch (e) {
      error = `Could not create chapter: ${e}`;
    }
  }

  async function saveCurrent(r: string, slug: string, section: string | null, text: string) {
    if (section) await writeSection(r, slug, section, text);
    else await writeChapter(r, slug, text);
    if (root === r) titles[section ? sectionKey(slug, section) : slug] = extractTitle(text, section ? leafName(section) : slug);
    session.onSaved();
  }

  async function jump(t: JumpTarget) {
    showValidation = false;
    await select(t.slug, t.section ?? null);
    if (selected !== t.slug) return;
    if (t.exercise) {
      showExercises = true;
      focus = { exercise: t.exercise, n: (focus?.n ?? 0) + 1 };
    }
  }

  async function saveMarkers(markers: string[]) {
    const text = setLeakMarkers(bookText, markers);
    await writeBook(root!, text);
    bookText = text;
    session.requestValidation();
  }

  /**
   * After a pull of the book's repo: re-read book.toml (as openProject does), titles and the open page from
   * disk, then validate. book.toml goes first so a stale outline-only entry cannot make select() create a file.
   */
  async function reloadAfterPull() {
    if (!root) return;
    const r = root;
    /** Unmounts the open page so no editor holding pre-pull text stays on screen (and could save it over the pulled file). */
    const closePage = () => {
      selectToken++;
      selected = null;
      selectedSection = null;
      content = null;
      pageEpoch++;
    };
    try {
      const text = await readBook(r);
      const nextDrafts = await liveDrafts(r, parseDrafts(text));
      if (root !== r) return;
      bookText = text;
      parts = parseParts(text);
      sections = parseSections(text);
      drafts = nextDrafts;
      bookTitle = parseTitle(text);
    } catch (e) {
      if (root === r) {
        closePage();
        error = `Pulled, but could not re-read book.toml: ${e}. The open page was closed; reopen the project.`;
      }
      return;
    }
    titles = {}; // loadTitles only fills missing keys
    try { await loadTitles(); } catch (e) { if (root === r) error = `Pulled, but could not re-read chapter titles: ${e}`; }
    if (root !== r) return;
    if (selected) {
      const slug = selected;
      const sec = selectedSection;
      const stillListed = allSlugs(parts).includes(slug) && (sec === null || (sections[slug] ?? []).includes(sec));
      if (stillListed) {
        const my = ++selectToken;
        try {
          const text = sec ? await readSection(r, slug, sec) : await readChapter(r, slug);
          if (my === selectToken && root === r && selected === slug && selectedSection === sec) {
            if (text == null) {
              closePage();
              error = `chapters/${slug}/${sec ? `${sec}.md` : "chapter.md"} no longer exists after the pull.`;
            } else {
              content = text;
              pageEpoch++; // the editors read their content only at mount
            }
          }
        } catch (e) {
          if (my === selectToken && root === r && selected === slug && selectedSection === sec) {
            closePage();
            error = `Pulled, but could not re-read the open ${sec ? "section" : "chapter"} (it was closed; open it again): ${e}`;
          }
        }
      } else {
        closePage();
      }
    }
    session.requestValidationNow();
  }

  function settingsChanged(g: GlobalSettings) {
    global = g;
    if (root) void gitSession.open(root, g.gitPath);
    void configureWaka();
    void findPython(true); // refresh the cached Python path after an override change
    session.redetect().catch(session.fail);
  }

  /** First run: nothing stored yet. Detect tools; if any is missing show the welcome/settings dialog. */
  async function firstRunCheck() {
    const kv = defaultKV();
    if (!isFirstRun(kv)) return;
    try {
      const st = await detectAll(loadToolPaths());
      if (missingTools(st).length) {
        firstRun = true;
        showSettings = true;
        return;
      }
    } catch { /* detection problems are shown in the dialog / banner later */ }
    saveGlobalSettings(loadGlobalSettings(kv), kv); // everything found: mark first run as done silently
  }

  onMount(() => {
    session.init().catch((e) => (error = `Viewer unavailable: ${e}`));
    void firstRunCheck();
    const last = getLastProject();
    if (last) void openProject(last);
    return () => session.dispose();
  });
</script>

<svelte:window onfocus={() => { if (root) void gitSession.refresh(); }} />

<div class="app">
  <header class="topbar">
    <strong>{root ? bookTitle : "Textbook Editor"}</strong>
    {#if root}<span class="path" title={root}>{root}</span>{/if}
    <span class="spacer"></span>
    {#if root}
      <button
        class="vbadge"
        class:bad={counts.errors > 0}
        class:warnb={counts.errors === 0 && counts.warnings > 0}
        class:good={session.validated && !counts.errors && !counts.warnings}
        onclick={() => { showValidation = !showValidation; if (showValidation) showGit = false; }}
        aria-expanded={showValidation}
        title="Project validation"
      >{session.validating && !session.validated ? "Validating..." : session.validated ? (counts.errors || counts.warnings ? `${counts.errors} errors, ${counts.warnings} warnings` : "No issues") : "Validation"}</button>
      <button
        class="vbadge"
        onclick={() => { showGit = !showGit; if (showGit) { showValidation = false; void gitSession.refresh(); } }}
        aria-expanded={showGit}
        disabled={!gitSession.available}
        title={gitSession.available ? "Git" : "Git was not found; set its path in Settings"}
      >Git{#if gitSession.badgeCount > 0}<span class="gbadge" aria-label="{gitSession.badgeCount} changed files">{gitSession.badgeCount}</span>{/if}</button>
    {/if}
    <button onclick={choose} disabled={busy}>{root ? "Open another…" : "Open project…"}</button>
    <button onclick={() => { firstRun = false; showSettings = true; }} aria-label="Settings" title="Settings">&#9881;</button>
  </header>

  {#if showValidation && root}
    <ValidationPanel
      issues={session.issues}
      validated={session.validated}
      validating={session.validating}
      slugs={allSlugs(parts)}
      onjump={jump}
      onrerun={() => void session.requestValidationNow()}
      onclose={() => (showValidation = false)}
    />
  {/if}
  {#if showGit && root}
    <GitPanel
      git={gitSession}
      title={(k) => titles[k]}
      flush={flushEditors}
      onpulled={reloadAfterPull}
      lock={(fn) => editLock.run(fn)}
      onclose={() => (showGit = false)}
    />
  {/if}
  {#if showOutline && root}
    <OutlinePanel
      text={renderSummary(parts, sections, { title: (k) => drafts[k] ?? titles[k] ?? k.split("/").pop() ?? k, isDraft: (k) => k in drafts })}
      drafts={Object.keys(drafts).length}
      onclose={() => (showOutline = false)}
    />
  {/if}
  {#if showSettings}
    <SettingsDialog
      {firstRun}
      leakMarkers={root ? parseLeakMarkers(bookText) : null}
      onsavemarkers={saveMarkers}
      onchanged={settingsChanged}
      onclose={() => { showSettings = false; firstRun = false; }}
    />
  {/if}

  {#if error}
    <div class="banner" role="alert">{error} <button class="small" onclick={() => (error = "")}>Dismiss</button></div>
  {/if}

  {#if importOffer && root}
    <div class="banner info" role="status">
      This looks like a standard mdBook project: found {importOffer.chapters} chapter{importOffer.chapters === 1 ? "" : "s"}{#if importOffer.sections} with {importOffer.sections} section{importOffer.sections === 1 ? "" : "s"}{/if} in <code>src/SUMMARY.md</code>.
      Import copies them into <code>chapters/</code> (nested pages become sections of their chapter) and records the order in <code>book.toml</code>; <code>src/</code> is not changed.
      {#if importOffer.warnings.length}<span title={importOffer.warnings.join("\n")}>({importOffer.warnings.length} note{importOffer.warnings.length === 1 ? "" : "s"}: hover)</span>{/if}
      <button class="small primary" onclick={doImport} disabled={importing}>{importing ? "Importing..." : "Import chapters"}</button>
      <button class="small" onclick={() => (importOffer = null)}>Not now</button>
    </div>
  {/if}

  {#if !root}
    <main class="welcome">
      <h1>Textbook Editor</h1>
      <p>Open a project folder containing <code>book.toml</code>.</p>
      <button class="primary" onclick={choose} disabled={busy}>Open project…</button>
    </main>
  {:else}
    <div class="body" class:full={session.settings.fullWidthViewer} class:wide={!session.settings.fullWidthViewer && session.settings.viewerMode === "split"}>
      <aside class="sidebar" class:locked={editorsLocked} inert={editorsLocked} aria-busy={editorsLocked} title={editorsLocked ? "The chapter list is paused while git updates the files" : undefined}>
        <ChapterTree {parts} {titles} {sections} {drafts} {selected} {selectedSection} onselect={select} onreorder={reorder} onnew={newChapter} onnewsection={newSection} onmovesection={moveSectionBy} onoutline={() => (showOutline = !showOutline)} onremove={removeEntry} />
      </aside>
      <main class="center" class:locked={editorsLocked} inert={editorsLocked} aria-busy={editorsLocked} title={editorsLocked ? "Editing is paused while git updates the files" : undefined}>
        {#if selected && content !== null}
          {#key `${selected}\u0000${pageEpoch}`}
            {@const slug = selected}
            {@const r = root!}
            <div class="center-body">
              {#key selectedSection}
                {@const sec = selectedSection}
                <MarkdownEditor bind:this={editor} initial={content} onsave={(t) => saveCurrent(r, slug, sec, t)} onactivity={(w) => waka.beat(`${r}/chapters/${slug}/${sec ?? "chapter"}.md`, w)} />
              {/key}
              <div class="ex-toggle">
                <button class="small" onclick={() => { showExercises = !showExercises; if (showExercises) showCode = false; }} aria-expanded={showExercises}>
                  {showExercises ? "Hide exercises" : "Show exercises"}
                </button>
                <button class="small" onclick={() => { showCode = !showCode; if (showCode) showExercises = false; }} aria-expanded={showCode}>
                  {showCode ? "Hide code" : "Show code"}
                </button>
              </div>
              {#if showCode}
                <CodePanel
                  bind:this={codePanel}
                  root={r}
                  oninsert={(t) => editor?.insertAtCursor((doc, pos) => markerInsertion(doc, pos, t))}
                  onsaved={() => session.onSaved()}
                  onactivity={(entity, w) => waka.beat(entity, w)}
                />
              {/if}
              {#if showExercises}
                <ExercisePanel
                  bind:this={exPanel}
                  root={r}
                  {focus}
                  defaultTimeout={global.timeoutSecs}
                  {slug}
                  allSlugs={allSlugs(parts)}
                  oninsert={(m) => editor?.insertAtCursor((doc, pos) => markerInsertion(doc, pos, m))}
                  onsaved={() => session.onSaved()}
                  onactivity={(entity, w) => waka.beat(entity, w)}
                />
              {/if}
            </div>
          {/key}
        {:else}
          <div class="placeholder">Select a chapter to edit.</div>
        {/if}
      </main>
      <aside class="viewer-slot" aria-label="Book viewer">
        <BookViewer {session} slug={selected} section={selectedSection} />
        <BuildLog lines={session.log} onclear={() => session.clearLog()} />
      </aside>
    </div>
  {/if}
</div>
