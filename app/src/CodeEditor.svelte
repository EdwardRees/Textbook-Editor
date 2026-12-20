<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { EditorView, keymap } from "@codemirror/view";
  import { Compartment, EditorState } from "@codemirror/state";
  import { basicSetup } from "codemirror";
  import { editorTheme } from "./lib/editorTheme.ts";
  import { themeState } from "./lib/themeState.svelte.ts";
  import { markdown } from "@codemirror/lang-markdown";
  import { python } from "@codemirror/lang-python";

  interface Props {
    /** Initial content; the parent re-keys this component per file. */
    initial: string;
    language: "markdown" | "python" | "text";
    onsave: (text: string) => Promise<void>;
    /** file activity for time tracking: on open, on every edit, and (write = true) on save */
    onactivity?: (write: boolean) => void;
  }
  let { initial, language, onsave, onactivity }: Props = $props();

  const DEBOUNCE_MS = 800;
  let host: HTMLDivElement;
  let view: EditorView | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let status: "saved" | "unsaved" | "saving" | "error" = $state("saved");
  let errMsg = $state("");
  let dirty = false;

  // svelte-ignore state_referenced_locally
  const saveAtMount = onsave; // fixed at mount: a late save must go to the file this editor was opened for
  let chain: Promise<boolean> = Promise.resolve(true);

  /** Writes pending edits now (also used before running code). Saves never overlap; true when nothing is left unsaved. */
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
      onactivity?.(true);
      if (view && view.state.doc.toString() === snapshot) {
        dirty = false;
        status = "saved";
      } else {
        status = "unsaved";
      }
      return !dirty;
    } catch (e) {
      status = "error";
      errMsg = String(e);
      return false;
    }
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
          ...(language === "python" ? [python()] : language === "markdown" ? [markdown()] : []),
          keymap.of([{ key: "Mod-s", preventDefault: true, run: () => (void flush(), true) }]),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged) return;
            dirty = true;
            onactivity?.(false);
            status = "unsaved";
            clearTimeout(timer);
            timer = setTimeout(() => void flush(), DEBOUNCE_MS);
          }),
        ],
      }),
    });
  });

  onDestroy(() => {
    clearTimeout(timer);
    void flush();
    view?.destroy();
  });
</script>

<div class="code-editor">
  <div class="editor-bar">
    <span class="status {status}" title={errMsg}>
      {status === "saved" ? "Saved" : status === "saving" ? "Saving…" : status === "unsaved" ? "Unsaved changes" : "Save failed"}
    </span>
    {#if status === "error"}<span class="err">{errMsg}</span>{/if}
    <button class="small" onclick={() => void flush()} disabled={status === "saved"}>Save (Ctrl/Cmd+S)</button>
  </div>
  <div class="cm-host" bind:this={host}></div>
</div>
