<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { EditorView, keymap } from "@codemirror/view";
  import { EditorState } from "@codemirror/state";
  import { basicSetup } from "codemirror";
  import { markdown } from "@codemirror/lang-markdown";
  import { LanguageDescription } from "@codemirror/language";
  import { python } from "@codemirror/lang-python";
  import { renderPreview } from "./lib/preview.ts";

  interface Props {
    /** Initial content; the parent re-keys this component per chapter. */
    initial: string;
    onsave: (text: string) => Promise<void>;
    onsaved?: (text: string) => void;
  }
  let { initial, onsave, onsaved }: Props = $props();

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

  async function save() {
    clearTimeout(timer);
    if (!view || !dirty) return;
    const snapshot = view.state.doc.toString();
    status = "saving";
    try {
      await onsave(snapshot);
      if (view && view.state.doc.toString() === snapshot) {
        dirty = false;
        status = "saved";
      } else {
        status = "unsaved";
      }
      onsaved?.(snapshot);
    } catch (e) {
      status = "error";
      errMsg = String(e);
    }
  }

  /** Inserts text at the cursor (replacing any selection) and keeps focus in the editor. */
  export function insertAtCursor(make: (doc: string, pos: number) => string): void {
    if (!view) return;
    const { from, to } = view.state.selection.main;
    const insert = make(view.state.doc.toString(), from);
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true });
    view.focus();
  }

  onMount(() => {
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initial,
        extensions: [
          basicSetup,
          EditorView.lineWrapping,
          markdown({ codeLanguages }),
          keymap.of([{ key: "Mod-s", preventDefault: true, run: () => (void save(), true) }]),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged) return;
            text = u.state.doc.toString();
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
    void save(); // flush pending edits when switching chapters
    view?.destroy();
  });
</script>

<div class="editor-wrap">
  <div class="editor-bar">
    <span class="status {status}" title={errMsg}>
      {status === "saved" ? "Saved" : status === "saving" ? "Saving…" : status === "unsaved" ? "Unsaved changes" : "Save failed"}
    </span>
    {#if status === "error"}<span class="err">{errMsg}</span>{/if}
    <button class="small" onclick={save} disabled={status === "saved"}>Save (Ctrl/Cmd+S)</button>
  </div>
  <div class="split">
    <div class="cm-host" bind:this={host}></div>
    <!-- Sanitised with DOMPurify in renderPreview -->
    <article class="preview">{@html html}</article>
  </div>
</div>
