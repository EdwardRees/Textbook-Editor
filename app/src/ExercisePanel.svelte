<script lang="ts">
  import { tick, untrack } from "svelte";
  import CodeEditor from "./CodeEditor.svelte";
  import {
    EXERCISE_FILES, TESTS_TEMPLATE, REQUIRED_FILES, DEFAULT_TIMEOUT_SECS, exerciseMarker, exerciseTemplates,
    formatRunResult, missingPythonMessage, missingRequired, parseTimeout, prefixIsAmbiguous,
    type ExerciseFile, type OutLine,
  } from "./lib/exerciseModel.ts";
  import {
    createExercise, exerciseDir, findPython, listExercises, presentFiles, readExerciseFile, runPython,
    writeExerciseFile,
  } from "./lib/exercises.ts";
  import { join } from "@tauri-apps/api/path";

  interface Props {
    root: string;
    slug: string;
    allSlugs: string[];
    /** Inserts the marker at the chapter editor's cursor. */
    oninsert: (marker: string) => void;
    /** Called after an exercise file was written (lets the viewer regenerate). */
    onsaved?: () => void;
    /** file activity for time tracking; `entity` is the absolute path of the exercise file */
    onactivity?: (entity: string, write: boolean) => void;
    /** exercise timeout (seconds) this panel starts with */
    defaultTimeout?: number;
    /** selects an exercise when it changes (used to jump here from the validation panel) */
    focus?: { exercise: string; n: number } | null;
  }
  let { root, slug, allSlugs, oninsert, onsaved, onactivity, defaultTimeout, focus = null }: Props = $props();

  const LABELS: Record<ExerciseFile, string> = { "prompt.md": "Prompt", "starter.py": "Starter", "solution.py": "Solution", "tests.py": "Tests" };
  let exercises: string[] = $state([]);
  let selected: string | null = $state(null);
  let tab: ExerciseFile = $state("prompt.md");
  let present: Partial<Record<ExerciseFile, boolean>> = $state({});
  let content: string | null = $state(null); // null = file missing
  let loaded = $state(false);
  let error = $state("");
  // svelte-ignore state_referenced_locally
  let timeoutText = $state(String(defaultTimeout ?? DEFAULT_TIMEOUT_SECS));
  let running = $state("");
  let output: OutLine[] = $state([]);
  let editor: CodeEditor | undefined = $state();
  let outBox: HTMLDivElement | undefined = $state();
  let gen = 0;

  let problems = $derived(selected ? missingRequired(present) : []);
  let ambiguous = $derived(prefixIsAmbiguous(slug, allSlugs));

  async function refreshList(select?: string | null) {
    try {
      exercises = await listExercises(root, slug);
      const want = select ?? selected;
      selected = want && exercises.includes(want) ? want : (exercises[0] ?? null);
    } catch (e) {
      error = `Could not list exercises: ${e}`;
      exercises = [];
      selected = null;
    }
  }

  async function loadFile() {
    const my = ++gen;
    loaded = false;
    content = null;
    if (!selected) { present = {}; loaded = true; return; }
    try {
      const [p, text] = await Promise.all([presentFiles(root, slug, selected), readExerciseFile(root, slug, selected, tab)]);
      if (my !== gen) return;
      present = p;
      content = text;
    } catch (e) {
      error = `Could not read ${tab}: ${e}`;
    }
    if (my === gen) loaded = true;
  }

  // Reload the list when the chapter changes; reload the file when exercise/tab changes.
  $effect(() => { slug; root; output = []; selected = null; void refreshList(untrack(() => focus?.exercise) ?? null); });
  $effect(() => { const f = focus; if (f) untrack(() => void switchTo(f.exercise)); });
  $effect(() => { selected; tab; void loadFile(); });

  /** Writes pending edits; false when saving failed (the caller then stays where it is). */
  export async function flush(): Promise<boolean> {
    return editor ? editor.flush() : true;
  }

  /** Switch exercise/tab only after pending edits are safely on disk. */
  async function guarded(change: () => void | Promise<void>) {
    if (!(await flush())) {
      error = "Could not save your changes; fix the problem (see the editor bar) before switching.";
      return;
    }
    error = "";
    await change();
  }
  const setTab = (f: ExerciseFile) => guarded(() => { tab = f; });
  const switchTo = (ex: string) => guarded(async () => { tab = "prompt.md"; await refreshList(ex); });

  // Bind the target eagerly: editors save to the file they were opened for, even if selection changes later.
  const mkSave = (r: string, s: string, ex: string, f: ExerciseFile) => async (text: string) => {
    await writeExerciseFile(r, s, ex, f, text);
    onsaved?.();
  };

  async function createMissing() {
    if (!selected) return;
    error = "";
    try {
      const t = exerciseTemplates(selected);
      const text = tab === "prompt.md" ? t.prompt : tab === "starter.py" ? t.starter : tab === "solution.py" ? t.solution : TESTS_TEMPLATE;
      await writeExerciseFile(root, slug, selected, tab, text);
      onsaved?.();
      await loadFile();
    } catch (e) {
      error = `Could not create ${tab}: ${e}`;
    }
  }

  async function newExercise() {
    error = "";
    try {
      if (!(await flush())) { error = "Could not save your changes before creating a new exercise."; return; }
      const name = await createExercise(root, slug, exercises);
      tab = "prompt.md";
      await refreshList(name);
      onsaved?.();
    } catch (e) {
      error = `Could not create exercise: ${e}`;
    }
  }

  function addOutput(lines: OutLine[]) {
    output.push(...lines);
    void tick().then(() => { if (outBox) outBox.scrollTop = outBox.scrollHeight; });
  }

  async function run(file: ExerciseFile) {
    if (!selected || running) return;
    const ex = selected;
    error = "";
    await editor?.flush(); // run what is on screen
    const py = await findPython();
    if (!py) { error = missingPythonMessage; return; }
    const timeout = parseTimeout(timeoutText);
    running = file;
    output = [];
    try {
      const dir = await exerciseDir(root, slug, ex);
      const path = await join(dir, file);
      const label = `${ex}: python ${file}`;
      const r = await runPython(py, path, dir, timeout);
      addOutput(formatRunResult(label, r, timeout));
    } catch (e) {
      addOutput([{ text: `Run failed: ${e}`, level: "error" }]);
    } finally {
      running = "";
    }
  }
</script>

<section class="exercises" aria-label="Exercises">
  <div class="ex-head">
    <strong>Exercises</strong>
    <select value={selected} onchange={(e) => void switchTo(e.currentTarget.value)} disabled={!exercises.length} aria-label="Exercise">
      {#each exercises as ex}<option value={ex}>{ex}</option>{/each}
    </select>
    <button class="small" onclick={newExercise}>New exercise</button>
    <button class="small" onclick={() => selected && oninsert(exerciseMarker(slug, selected))} disabled={!selected}
      title="Insert at the chapter editor cursor">Insert marker {selected ? exerciseMarker(slug, selected) : ""}</button>
    <span class="spacer"></span>
    <label class="small">Timeout <input type="number" min="1" max="600" bind:value={timeoutText} style="width:4.5em" /> s</label>
  </div>
  {#if ambiguous}
    <div class="ex-note warn">Another chapter shares the prefix <code>{slug.split("-")[0]}</code>; the compiler may resolve this marker to that chapter.</div>
  {/if}
  {#if error}<div class="ex-note err" role="alert">{error}</div>{/if}
  {#if !selected}
    <div class="ex-empty muted">No exercises in this chapter yet. Use "New exercise".</div>
  {:else}
    {#if problems.length}
      <div class="ex-note warn">Missing: {problems.join(", ")}. Open the tab and create the file.</div>
    {/if}
    <div class="ex-bar">
      <div class="seg" role="tablist">
        {#each EXERCISE_FILES as f}
          <button role="tab" aria-selected={tab === f} class:on={tab === f} onclick={() => void setTab(f)}>
            {LABELS[f]}{present[f] === false ? (REQUIRED_FILES.includes(f) ? " !" : " (none)") : ""}
          </button>
        {/each}
      </div>
      <span class="spacer"></span>
      <button class="small" disabled={!!running || !present["starter.py"]} onclick={() => run("starter.py")}>{running === "starter.py" ? "Running…" : "Run starter"}</button>
      <button class="small" disabled={!!running || !present["solution.py"]} onclick={() => run("solution.py")}>{running === "solution.py" ? "Running…" : "Run solution"}</button>
      <button class="small" disabled={!!running || !present["tests.py"]} onclick={() => run("tests.py")} title="Runs tests.py in the exercise folder">{running === "tests.py" ? "Running…" : "Run tests"}</button>
    </div>
    <div class="ex-main">
      <div class="ex-edit">
        {#if !loaded}
          <div class="ex-empty muted">Loading…</div>
        {:else if content === null}
          <div class="ex-empty">
            <p>{tab} does not exist{REQUIRED_FILES.includes(tab) ? " (required)" : " (optional)"}.</p>
            <button onclick={createMissing}>Create {tab}</button>
          </div>
        {:else}
          {#key `${slug}/${selected}/${tab}`}
            {@const ex = selected}
            {@const f = tab}
            <CodeEditor bind:this={editor} initial={content} language={f.endsWith(".md") ? "markdown" : "python"} onsave={mkSave(root, slug, ex, f)} onactivity={(w) => onactivity?.(`${root}/chapters/${slug}/exercises/${ex}/${f}`, w)} />
          {/key}
        {/if}
      </div>
      <div class="ex-out" bind:this={outBox} aria-label="Run output">
        {#each output as l}<div class="line {l.level}">{l.text}</div>{:else}<div class="line muted">Run output appears here.</div>{/each}
      </div>
    </div>
  {/if}
</section>
