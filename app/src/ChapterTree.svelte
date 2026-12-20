<script lang="ts">
  import { moveChapter, movePart, sectionKey, type Drafts, type Part, type Sections } from "./lib/bookModel.ts";

  interface Props {
    parts: Part[];
    titles: Record<string, string>;
    /** chapter slug -> section names, in order */
    sections: Sections;
    /** outline-only entries (no file yet): chapter slug or "<slug>/<name>" -> title */
    drafts: Drafts;
    selected: string | null;
    selectedSection: string | null;
    onselect: (slug: string, section?: string | null) => void;
    onreorder: (parts: Part[]) => void;
    onnew: (title: string, partIndex: number, outline: boolean) => void;
    onnewsection: (slug: string, title: string, outline: boolean) => void;
    onoutline: () => void;
    /** entry = take it out of the book (file stays); delete = also delete its file; undo = back to an outline-only entry */
    onremove: (slug: string, section: string | null, mode: "entry" | "delete" | "undo") => void;
    onmovesection: (slug: string, index: number, delta: -1 | 1) => void;
  }
  let { parts, titles, sections, drafts, selected, selectedSection, onselect, onreorder, onnew, onnewsection, onmovesection, onoutline, onremove }: Props = $props();

  // section titles are cached under "<slug>/<name>"
  const chapterLabel = (slug: string) => drafts[slug] ?? titles[slug] ?? slug;
  const sectionLabel = (slug: string, name: string) => drafts[sectionKey(slug, name)] ?? titles[sectionKey(slug, name)] ?? name;
  let addingSection: string | null = $state(null);
  let sectionTitleText = $state("");
  let sectionOutline = $state(false);
  /** which row's remove menu is open: a chapter (name null) or a section */
  let removing: { slug: string; name: string | null } | null = $state(null);
  const isRemoving = (slug: string, name: string | null) => removing?.slug === slug && removing?.name === name;
  function remove(mode: "entry" | "delete" | "undo") {
    if (!removing) return;
    const { slug, name } = removing;
    removing = null;
    onremove(slug, name, mode);
  }
  function submitSection(e: Event, slug: string) {
    e.preventDefault();
    const t = sectionTitleText.trim();
    if (!t) return;
    onnewsection(slug, t, sectionOutline);
    sectionTitleText = "";
    addingSection = null;
  }

  type Drag = { kind: "chapter"; part: number; index: number } | { kind: "part"; part: number };
  let drag: Drag | null = $state(null);
  // Drop indicator: insertion position before the item at (part, index); index === null for part-level.
  let over: { part: number; index: number | null } | null = $state(null);

  let adding = $state(false);
  let newTitle = $state("");
  let newPart = $state(0);
  let newOutline = $state(false);

  const after = (e: DragEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return e.clientY > r.top + r.height / 2;
  };

  function startChapter(e: DragEvent, part: number, index: number) {
    drag = { kind: "chapter", part, index };
    e.dataTransfer?.setData("text/plain", parts[part].chapters[index]);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  }
  function startPart(e: DragEvent, part: number) {
    drag = { kind: "part", part };
    e.dataTransfer?.setData("text/plain", parts[part].title ?? "part");
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  }
  function end() {
    drag = null;
    over = null;
  }

  function overChapter(e: DragEvent, part: number, index: number) {
    if (drag?.kind !== "chapter") return;
    e.preventDefault();
    e.stopPropagation();
    over = { part, index: index + (after(e) ? 1 : 0) };
  }
  function overPartBody(e: DragEvent, part: number) {
    if (drag?.kind !== "chapter") return;
    e.preventDefault();
    over = { part, index: parts[part].chapters.length };
  }
  function overPartHeader(e: DragEvent, part: number) {
    if (!drag) return;
    e.preventDefault();
    e.stopPropagation();
    if (drag.kind === "chapter") over = { part, index: 0 };
    else over = { part: part + (after(e) ? 1 : 0), index: null };
  }
  function drop(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (drag && over) {
      if (drag.kind === "chapter" && over.index !== null) {
        onreorder(moveChapter(parts, { part: drag.part, index: drag.index }, { part: over.part, index: over.index }));
      } else if (drag.kind === "part" && over.index === null) {
        onreorder(movePart(parts, drag.part, over.part));
      }
    }
    end();
  }

  function submitNew(e: Event) {
    e.preventDefault();
    const t = newTitle.trim();
    if (!t) return;
    onnew(t, newPart, newOutline);
    newTitle = "";
    adding = false;
  }
</script>

{#snippet rmmenu(key: string, canDelete: boolean)}
    <div class="rmmenu" role="group" aria-label="Remove {key}">
      {#if key in drafts}
        <button class="small" onclick={() => remove("entry")}>Remove from outline</button>
      {:else}
        <button class="small" onclick={() => remove("undo")} title="Delete the page if it is still just its heading, and keep the outline entry">Back to outline</button>
        <button class="small" onclick={() => remove("entry")} title="Take it out of the book; the file stays on disk">Remove from book</button>
        {#if canDelete}<button class="small danger" onclick={() => remove("delete")} title="Deletes the file for good">Delete file</button>{/if}
      {/if}
      <button class="small" onclick={() => (removing = null)}>Cancel</button>
    </div>
  {/snippet}

<nav class="tree" aria-label="Chapters">
  <div class="tree-head">
    <span>Chapters</span>
    <span class="head-actions">
      <button class="small" onclick={onoutline} title="Show the SUMMARY.md this book builds">Outline</button>
      <button class="small" onclick={() => { adding = !adding; newPart = Math.max(0, parts.length - 1); }}>+ New chapter</button>
    </span>
  </div>

  {#if adding}
    <form class="new" onsubmit={submitNew}>
      <!-- svelte-ignore a11y_autofocus -->
      <input placeholder="Chapter title" bind:value={newTitle} autofocus />
      {#if parts.length > 1}
        <select bind:value={newPart}>
          {#each parts as p, i}<option value={i}>{p.title ?? `Part ${i + 1}`}</option>{/each}
        </select>
      {/if}
      <label class="outline-opt" title="Add it to the outline now and write it later (mdBook's [Title]())"><input type="checkbox" bind:checked={newOutline} /> Outline only</label>
      <button type="submit" disabled={!newTitle.trim()}>{newOutline ? "Add to outline" : "Create"}</button>
    </form>
  {/if}

  {#each parts as part, pi (pi)}
    {#if over && over.index === null && over.part === pi}<div class="indicator"></div>{/if}
    <section class="part" class:dragging={drag?.kind === "part" && drag.part === pi}>
      {#if parts.length > 1 || part.title}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="part-head"
          draggable="true"
          ondragstart={(e) => startPart(e, pi)}
          ondragend={end}
          ondragover={(e) => overPartHeader(e, pi)}
          ondrop={drop}
        >
          <span class="grip" aria-hidden="true">⋮⋮</span>{part.title ?? `Part ${pi + 1}`}
        </div>
      {/if}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <ul class="chapters" ondragover={(e) => overPartBody(e, pi)} ondrop={drop}>
        {#each part.chapters as slug, ci (slug)}
          {#if over && over.index === ci && over.part === pi && drag?.kind === "chapter"}<li class="indicator"></li>{/if}
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <li
            class:dragging={drag?.kind === "chapter" && drag.part === pi && drag.index === ci}
            ondragover={(e) => overChapter(e, pi, ci)}
            ondrop={drop}
          >
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="chrow"
              class:sel={slug === selected && !selectedSection}
              draggable="true"
              ondragstart={(e) => startChapter(e, pi, ci)}
              ondragend={end}
            >
              <button class="chapter" class:draft={slug in drafts} onclick={() => onselect(slug, null)} title={slug in drafts ? "Outline only: click to start writing" : slug}>{chapterLabel(slug)}</button>
              <button class="rm" aria-label="Remove {chapterLabel(slug)}" title="Remove" onclick={() => (removing = isRemoving(slug, null) ? null : { slug, name: null })}>&#10005;</button>
            </div>
            {#if isRemoving(slug, null)}{@render rmmenu(slug, false)}{/if}
            {#if sections[slug]?.length || slug === selected}
              <ul class="sections" aria-label="Sections of {chapterLabel(slug)}">
                {#each sections[slug] ?? [] as name, si (name)}
                  <li class:sel={slug === selected && name === selectedSection}>
                    <button class="section" class:draft={sectionKey(slug, name) in drafts} onclick={() => onselect(slug, name)} title={sectionKey(slug, name) in drafts ? "Outline only: click to start writing" : `${name}.md`}>{sectionLabel(slug, name)}</button>
                    <span class="mv">
                      <button class="small" aria-label="Move section up" disabled={si === 0} onclick={() => onmovesection(slug, si, -1)}>&#9650;</button>
                      <button class="small" aria-label="Move section down" disabled={si === (sections[slug]?.length ?? 0) - 1} onclick={() => onmovesection(slug, si, 1)}>&#9660;</button>
                      <button class="small rm" aria-label="Remove {sectionLabel(slug, name)}" title="Remove" onclick={() => (removing = isRemoving(slug, name) ? null : { slug, name })}>&#10005;</button>
                    </span>
                  </li>
                  {#if isRemoving(slug, name)}<li class="rmrow">{@render rmmenu(sectionKey(slug, name), true)}</li>{/if}
                {/each}
                {#if slug === selected}
                  <li class="addsec">
                    {#if addingSection === slug}
                      <form onsubmit={(e) => submitSection(e, slug)}>
                        <!-- svelte-ignore a11y_autofocus -->
                        <input placeholder="Section title" bind:value={sectionTitleText} autofocus aria-label="New section title" />
                        <label class="outline-opt" title="Add it to the outline now and write it later"><input type="checkbox" bind:checked={sectionOutline} /> Outline only</label>
                        <button type="submit" class="small" disabled={!sectionTitleText.trim()}>Add</button>
                        <button type="button" class="small" onclick={() => (addingSection = null)}>Cancel</button>
                      </form>
                    {:else}
                      <button class="small" onclick={() => { addingSection = slug; sectionTitleText = ""; }}>+ New section</button>
                    {/if}
                  </li>
                {/if}
              </ul>
            {/if}
          </li>
        {/each}
        {#if over && over.part === pi && over.index === part.chapters.length && drag?.kind === "chapter"}<li class="indicator"></li>{/if}
        {#if part.chapters.length === 0}<li class="empty">Drop chapters here</li>{/if}
      </ul>
    </section>
  {/each}
  {#if over && over.index === null && over.part === parts.length}<div class="indicator"></div>{/if}
</nav>
