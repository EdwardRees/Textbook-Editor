<script lang="ts">
  interface Props {
    /** the SUMMARY.md text the build will write */
    text: string;
    drafts: number;
    onclose: () => void;
  }
  let { text, drafts, onclose }: Props = $props();
  let copied = $state(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch { /* clipboard unavailable: the text can still be selected by hand */ }
  }
</script>

<section class="vpanel opanel" aria-label="Outline (SUMMARY.md)">
  <div class="vhead">
    <strong>Outline</strong>
    <span class="muted">SUMMARY.md{drafts ? `, ${drafts} not written yet` : ""}</span>
    <span class="spacer"></span>
    <button class="small" onclick={copy}>{copied ? "Copied" : "Copy"}</button>
    <button class="small" onclick={onclose} aria-label="Close outline">Close</button>
  </div>
  <pre aria-label="SUMMARY.md">{text}</pre>
  <p class="muted" style="margin: 0; padding: 6px 12px; font-size: 12px;">
    Generated from <code>book.toml</code>; reorder in the chapter list. Entries shown as <code>[Title]()</code> are outline-only: click them in the list to start writing.
  </p>
</section>
