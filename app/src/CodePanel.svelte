<script lang="ts">
  import { untrack } from "svelte";
  import CodeEditor from "./CodeEditor.svelte";
  import { checkNewName, includeLine, languageOf, newFileTemplate } from "./lib/codeModel.ts";
  import { listCodeFiles, readCodeFile, writeCodeFile } from "./lib/project.ts";

  interface Props {
    root: string;
    /** Inserts text at the chapter editor's cursor. */
    oninsert: (text: string) => void;
    /** Called after a code file was written (lets the viewer regenerate and validation re-run). */
    onsaved?: () => void;
    /** file activity for time tracking; `entity` is the absolute path of the code file */
    onactivity?: (entity: string, write: boolean) => void;
  }
  let { root, oninsert, onsaved, onactivity }: Props = $props();

  let files: string[] = $state([]);
  let selected: string | null = $state(null);
  let content: string | null = $state(null);
  let loaded = $state(false);
  let error = $state("");
  let note = $state("");
  let naming = $state(false);
  let newName = $state("");
  let editor: CodeEditor | undefined = $state();
  let gen = 0;

  async function refresh(select?: string | null) {
    try {
      files = await listCodeFiles(root);
      const want = select ?? selected;
      selected = want && files.includes(want) ? want : (files[0] ?? null);
    } catch (e) {
      error = `Could not list code files: ${e}`;
      files = [];
      selected = null;
    }
  }

  async function loadFile() {
    const my = ++gen;
    loaded = false;
    content = null;
    if (!selected) { loaded = true; return; }
    try {
      const text = await readCodeFile(root, selected);
      if (my !== gen) return;
      content = text;
    } catch (e) {
      error = `Could not read ${selected}: ${e}`;
    }
    if (my === gen) loaded = true;
  }

  $effect(() => { root; untrack(() => void refresh(null)); });
  $effect(() => { selected; root; void loadFile(); });

  export async function flush(): Promise<boolean> {
    return editor ? editor.flush() : true;
  }

  async function choose(f: string) {
    if (f === selected) return;
    if (!(await flush())) { error = "Could not save your changes; fix the problem (see the editor bar) before switching."; return; }
    error = "";
    selected = f;
  }

  async function create() {
    const r = checkNewName(newName, files);
    if (!r.ok) { error = r.error; return; }
    try {
      if (!(await flush())) { error = "Could not save your changes before creating a new file."; return; }
      await writeCodeFile(root, r.name, newFileTemplate(r.name));
      error = "";
      naming = false;
      newName = "";
      await refresh(r.name);
      onsaved?.();
    } catch (e) {
      error = `Could not create the file: ${e}`;
    }
  }

  const mkSave = (r: string, rel: string) => async (text: string) => {
    await writeCodeFile(r, rel, text);
    onsaved?.();
  };

  async function copyInclude() {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(includeLine(selected));
      note = "Copied.";
    } catch {
      note = "Could not copy; use Insert instead.";
    }
    setTimeout(() => (note = ""), 2000);
  }
</script>

<section class="exercises code-panel" aria-label="Code files">
  <div class="ex-head">
    <strong>Code</strong>
    <select value={selected} onchange={(e) => void choose(e.currentTarget.value)} disabled={!files.length} aria-label="Code file">
      {#each files as f}<option value={f}>{f}</option>{/each}
    </select>
    {#if naming}
      <input
        placeholder="name.py or folder/name.py"
        bind:value={newName}
        aria-label="New code file name"
        onkeydown={(e) => { if (e.key === "Enter") void create(); else if (e.key === "Escape") { naming = false; error = ""; } }}
      />
      <button class="small primary" onclick={create}>Create</button>
      <button class="small" onclick={() => { naming = false; error = ""; }}>Cancel</button>
    {:else}
      <button class="small" onclick={() => { naming = true; error = ""; }}>New file</button>
    {/if}
    <button class="small" onclick={() => selected && oninsert(includeLine(selected))} disabled={!selected}
      title="Insert at the chapter editor cursor">Insert {selected ? includeLine(selected) : ""}</button>
    <button class="small" onclick={copyInclude} disabled={!selected}>Copy include</button>
    {#if note}<span class="muted">{note}</span>{/if}
  </div>
  {#if error}<div class="ex-note err" role="alert">{error}</div>{/if}
  {#if !files.length}
    <div class="ex-empty muted">No files in <code>code/</code> yet. Use "New file", or add files to the folder.</div>
  {:else}
    <div class="ex-main">
      <div class="ex-edit">
        {#if !loaded}
          <div class="ex-empty muted">Loading…</div>
        {:else if content === null}
          <div class="ex-empty muted">{selected} no longer exists.</div>
        {:else}
          {#key `${root}/${selected}`}
            {@const f = selected!}
            <CodeEditor
              bind:this={editor}
              initial={content}
              language={languageOf(f)}
              onsave={mkSave(root, f)}
              onactivity={(w) => onactivity?.(`${root}/code/${f}`, w)}
            />
          {/key}
        {/if}
      </div>
    </div>
  {/if}
</section>
