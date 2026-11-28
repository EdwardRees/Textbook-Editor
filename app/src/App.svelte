<script lang="ts">
  import { onMount } from "svelte";
  import ChapterTree from "./ChapterTree.svelte";
  import MarkdownEditor from "./MarkdownEditor.svelte";
  import ExercisePanel from "./ExercisePanel.svelte";
  import BookViewer from "./BookViewer.svelte";
  import BuildLog from "./BuildLog.svelte";
  import ValidationPanel from "./ValidationPanel.svelte";
  import SettingsDialog from "./SettingsDialog.svelte";
  import { countIssues, type JumpTarget } from "./lib/validation.ts";
  import {
    defaultKV, isFirstRun, loadGlobalSettings, loadToolPaths, missingTools, saveGlobalSettings, type GlobalSettings,
  } from "./lib/settings.ts";
  import { detectAll } from "./lib/tools.ts";
  import { findPython } from "./lib/exercises.ts";
  import { markerInsertion } from "./lib/exerciseModel.ts";
  import { ViewerSession } from "./lib/session.svelte.ts";
  import {
    parseParts, parseTitle, parseLeakMarkers, setLeakMarkers, serializeParts, addChapter, allSlugs, slugify, uniqueSlug, extractTitle, type Part,
  } from "./lib/bookModel.ts";
  import {
    pickProjectFolder, getLastProject, setLastProject, readBook, writeBook, readChapter, writeChapter,
    createChapter, chapterTitle,
  } from "./lib/project.ts";

  let root: string | null = $state(null);
  let bookTitle = $state("");
  let bookText = $state("");
  let parts: Part[] = $state([]);
  let titles: Record<string, string> = $state({});
  let selected: string | null = $state(null);
  let content: string | null = $state(null);
  let error = $state("");
  let busy = $state(false);
  let editor: MarkdownEditor | undefined = $state();
  let showExercises = $state(false);
  let showValidation = $state(false);
  let showSettings = $state(false);
  let firstRun = $state(false);
  let global: GlobalSettings = $state(loadGlobalSettings());
  let focus: { exercise: string; n: number } | null = $state(null);
  let exPanel: ExercisePanel | undefined = $state();
  let selectToken = 0;
  const session = new ViewerSession();
  let counts = $derived(countIssues(session.issues));

  /** Saves pending edits in the chapter and exercise editors; false (with a message) if something could not be written. */
  async function flushEditors(): Promise<boolean> {
    try {
      const a = editor ? await editor.flush() : true;
      const b = exPanel ? await exPanel.flush() : true;
      if (a && b) return true;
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
      parts = parseParts(bookText);
      bookTitle = parseTitle(bookText);
      root = path;
      selected = null;
      content = null;
      titles = {};
      showExercises = false;
      showValidation = false;
      focus = null;
      session.open(path).catch((e) => (error = `Viewer could not start: ${e}`)); // stops the previous project's servers first
      setLastProject(path);
      await loadTitles();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      root = null;
      selected = null;
      content = null;
      parts = [];
      titles = {};
      session.close().catch(() => {});
      setLastProject(null);
    } finally {
      busy = false;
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
      error = `Could not write book.yaml: ${e}`;
    }
  }

  async function select(slug: string) {
    if (slug === selected) return;
    error = "";
    const my = ++selectToken;
    const r = root!;
    if (!(await flushEditors())) return;
    try {
      const text = await readChapter(r, slug);
      if (my !== selectToken || root !== r) return; // a newer click or a project switch won
      if (text == null) {
        error = `chapters/${slug}/chapter.md does not exist.`;
        return;
      }
      selected = slug;
      content = text;
      focus = null;
    } catch (e) {
      error = `Could not read chapter: ${e}`;
    }
  }

  async function newChapter(title: string, partIndex: number) {
    error = "";
    try {
      if (!(await flushEditors())) return;
      const slug = uniqueSlug(slugify(title), allSlugs(parts));
      const text = await createChapter(root!, slug, title);
      const next = addChapter(parts, slug, partIndex);
      const yaml = serializeParts(bookText, next);
      await writeBook(root!, yaml);
      bookText = yaml;
      parts = next;
      titles[slug] = extractTitle(text, slug);
      selectToken++;
      selected = slug;
      content = text;
      session.requestValidation();
    } catch (e) {
      error = `Could not create chapter: ${e}`;
    }
  }

  async function saveCurrent(r: string, slug: string, text: string) {
    await writeChapter(r, slug, text);
    if (root === r) titles[slug] = extractTitle(text, slug);
    session.onSaved();
  }

  async function jump(t: JumpTarget) {
    showValidation = false;
    await select(t.slug);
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

  function settingsChanged(g: GlobalSettings) {
    global = g;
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
        onclick={() => (showValidation = !showValidation)}
        aria-expanded={showValidation}
        title="Project validation"
      >{session.validating && !session.validated ? "Validating..." : session.validated ? (counts.errors || counts.warnings ? `${counts.errors} errors, ${counts.warnings} warnings` : "No issues") : "Validation"}</button>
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

  {#if !root}
    <main class="welcome">
      <h1>Textbook Editor</h1>
      <p>Open a project folder containing <code>book.yaml</code>.</p>
      <button class="primary" onclick={choose} disabled={busy}>Open project…</button>
    </main>
  {:else}
    <div class="body" class:full={session.settings.fullWidthViewer} class:wide={!session.settings.fullWidthViewer && session.settings.viewerMode === "split"}>
      <aside class="sidebar">
        <ChapterTree {parts} {titles} {selected} onselect={select} onreorder={reorder} onnew={newChapter} />
      </aside>
      <main class="center">
        {#if selected && content !== null}
          {#key selected}
            {@const slug = selected}
            {@const r = root!}
            <div class="center-body">
              <MarkdownEditor bind:this={editor} initial={content} onsave={(t) => saveCurrent(r, slug, t)} />
              <div class="ex-toggle">
                <button class="small" onclick={() => (showExercises = !showExercises)} aria-expanded={showExercises}>
                  {showExercises ? "Hide exercises" : "Show exercises"}
                </button>
              </div>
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
                />
              {/if}
            </div>
          {/key}
        {:else}
          <div class="placeholder">Select a chapter to edit.</div>
        {/if}
      </main>
      <aside class="viewer-slot" aria-label="Book viewer">
        <BookViewer {session} slug={selected} />
        <BuildLog lines={session.log} onclear={() => session.clearLog()} />
      </aside>
    </div>
  {/if}
</div>
