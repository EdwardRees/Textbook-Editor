<script lang="ts">
  import { onMount } from "svelte";
  import ChapterTree from "./ChapterTree.svelte";
  import MarkdownEditor from "./MarkdownEditor.svelte";
  import ExercisePanel from "./ExercisePanel.svelte";
  import BookViewer from "./BookViewer.svelte";
  import BuildLog from "./BuildLog.svelte";
  import { markerInsertion } from "./lib/exerciseModel.ts";
  import { ViewerSession } from "./lib/session.svelte.ts";
  import {
    parseParts, parseTitle, serializeParts, addChapter, allSlugs, slugify, uniqueSlug, extractTitle, type Part,
  } from "./lib/bookModel.ts";
  import {
    pickProjectFolder, getLastProject, setLastProject, readBook, writeBook, readChapter, writeChapter,
    createChapter, chapterTitle,
  } from "./lib/project.ts";

  let root: string | null = $state(null);
  let bookTitle = $state("");
  let bookText = "";
  let parts: Part[] = $state([]);
  let titles: Record<string, string> = $state({});
  let selected: string | null = $state(null);
  let content: string | null = $state(null);
  let error = $state("");
  let busy = $state(false);
  let editor: MarkdownEditor | undefined = $state();
  let showExercises = $state(false);
  const session = new ViewerSession();

  async function openProject(path: string) {
    busy = true;
    error = "";
    try {
      bookText = await readBook(path);
      parts = parseParts(bookText);
      bookTitle = parseTitle(bookText);
      root = path;
      void session.open(path); // stops the previous project's servers first
      selected = null;
      content = null;
      titles = {};
      setLastProject(path);
      await loadTitles();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      root = null;
      void session.close();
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
    parts = next;
    try {
      bookText = serializeParts(bookText, next);
      await writeBook(root!, bookText);
    } catch (e) {
      parts = prev;
      error = `Could not write book.yaml: ${e}`;
    }
  }

  async function select(slug: string) {
    if (slug === selected) return;
    error = "";
    try {
      const text = await readChapter(root!, slug);
      if (text == null) {
        error = `chapters/${slug}/chapter.md does not exist.`;
        return;
      }
      selected = slug;
      content = text;
    } catch (e) {
      error = `Could not read chapter: ${e}`;
    }
  }

  async function newChapter(title: string, partIndex: number) {
    error = "";
    try {
      const slug = uniqueSlug(slugify(title), allSlugs(parts));
      const text = await createChapter(root!, slug, title);
      const next = addChapter(parts, slug, partIndex);
      bookText = serializeParts(bookText, next);
      await writeBook(root!, bookText);
      parts = next;
      titles[slug] = extractTitle(text, slug);
      selected = slug;
      content = text;
    } catch (e) {
      error = `Could not create chapter: ${e}`;
    }
  }

  async function saveCurrent(slug: string, text: string) {
    await writeChapter(root!, slug, text);
    titles[slug] = extractTitle(text, slug);
    session.onSaved();
  }

  onMount(() => {
    session.init().catch((e) => (error = `Viewer unavailable: ${e}`));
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
    <button onclick={choose} disabled={busy}>{root ? "Open another…" : "Open project…"}</button>
  </header>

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
            <div class="center-body">
              <MarkdownEditor bind:this={editor} initial={content} onsave={(t) => saveCurrent(slug, t)} />
              <div class="ex-toggle">
                <button class="small" onclick={() => (showExercises = !showExercises)} aria-expanded={showExercises}>
                  {showExercises ? "Hide exercises" : "Show exercises"}
                </button>
              </div>
              {#if showExercises}
                <ExercisePanel
                  root={root!}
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
