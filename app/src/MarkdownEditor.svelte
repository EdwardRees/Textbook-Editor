<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { EditorView, keymap } from "@codemirror/view";
  import { Compartment, EditorState } from "@codemirror/state";
  import { basicSetup } from "codemirror";
  import { editorTheme } from "./lib/editorTheme.ts";
  import { themeState } from "./lib/themeState.svelte.ts";
  import { markdown } from "@codemirror/lang-markdown";
  import { LanguageDescription } from "@codemirror/language";
  import { python } from "@codemirror/lang-python";
  import { renderPreview } from "./lib/preview.ts";

  interface Props {
    /** Initial content; the parent re-keys this component per chapter. */
    initial: string;
    onsave: (text: string) => Promise<void>;
    onsaved?: (text: string) => void;
    /** file activity for time tracking: on open, on every edit, and (write = true) on save */
    onactivity?: (write: boolean) => void;
  }
  let { initial, onsave, onsaved, onactivity }: Props = $props();

  const DEBOUNCE_MS = 800;
  let host: HTMLDivElement;
  let view: EditorView | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // svelte-ignore state_referenced_locally
  let text = $state(initial);
  let status: "saved" | "unsaved" | "saving" | "error" = $state("saved");
  let errMsg = $state("");
  let dirty = false;
  let html = $derived(renderPreview(text));

  const codeLanguages = [
    LanguageDescription.of({ name: "Python", alias: ["py", "python3"], load: async () => python() }),
  ];

  // The save target is fixed at mount: the parent re-keys this component per chapter, and a late save
  // (e.g. on destroy) must still go to the chapter this editor was opened for.
  // svelte-ignore state_referenced_locally
  const saveAtMount = onsave;
  let chain: Promise<boolean> = Promise.resolve(true);

  /** Writes pending edits now. Saves never overlap; resolves true when nothing is left unsaved. */
  export function flush(): Promise<boolean> {
    clearTimeout(timer);
    chain = chain.then(doSave);
    return chain;
  }

  async function doSave(): Promise<boolean> {
    if (!view || !dirty) return true;
    const snapshot = view.state.doc.toString();
    status = "saving";
    try {
      await saveAtMount(snapshot);
      if (view && view.state.doc.toString() === snapshot) {
        dirty = false;
        status = "saved";
      } else {
        status = "unsaved";
      }
      onactivity?.(true);
      onsaved?.(snapshot);
      return !dirty;
    } catch (e) {
      status = "error";
      errMsg = String(e);
      return false;
    }
  }
  const save = () => void flush();

  /** Inserts text at the cursor (replacing any selection) and keeps focus in the editor. */
  export function insertAtCursor(make: (doc: string, pos: number) => string): void {
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const insert = make(view.state.doc.toString(), from);
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true });
    view.focus();
  }

  const themeComp = new Compartment();
  $effect(() => {
    const dark = themeState.dark; // reconfigure when the app theme flips between light and dark
    view?.dispatch({ effects: themeComp.reconfigure(editorTheme(dark)) });
  });

  onMount(() => {
    onactivity?.(false);
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initial,
        extensions: [
          basicSetup,
          themeComp.of(editorTheme(themeState.dark)),
          EditorView.lineWrapping,
          markdown({ codeLanguages }),
          keymap.of([{ key: "Mod-s", preventDefault: true, run: () => (save(), true) }]),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged) return;
            text = u.state.doc.toString();
            onactivity?.(false);
            dirty = true;
            status = "unsaved";
            clearTimeout(timer);
            timer = setTimeout(save, DEBOUNCE_MS);
          }),
        ],
      }),
    });
  });

  onDestroy(() => {
    clearTimeout(timer);
    void flush(); // safety net: the parent normally flushes (and checks the result) before switching chapters
    view?.destroy();
  });
</script>

<div class="editor-wrap">
  <div class="editor-bar">
    <span class="status {status}" title={errMsg}>
      {status === "saved" ? "Saved" : status === "saving" ? "Saving…" : status === "unsaved" ? "Unsaved changes" : "Save failed"}
    </span>
    {#if status === "error"}<span class="err">{errMsg}</span>{/if}
    <button class="small" onclick={() => void flush()} disabled={status === "saved"}>Save (Ctrl/Cmd+S)</button>
  </div>
  <div class="split">
    <div class="cm-host" bind:this={host}></div>
    <!-- Sanitised with DOMPurify in renderPreview -->
    <article class="preview">{@html html}</article>
  </div>
</div>
