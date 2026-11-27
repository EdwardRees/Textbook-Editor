<script lang="ts">
  import { tick } from "svelte";
  import type { LogLine } from "./lib/session.svelte.ts";

  interface Props { lines: LogLine[]; onclear: () => void; }
  let { lines, onclear }: Props = $props();
  let box: HTMLDivElement | undefined = $state();
  let errors = $derived(lines.filter((l) => l.level === "error").length);
  let warnings = $derived(lines.filter((l) => l.level === "warning").length);

  $effect(() => {
    lines.length;
    void tick().then(() => { if (box) box.scrollTop = box.scrollHeight; });
  });
</script>

<section class="buildlog" aria-label="Build log">
  <div class="log-head">
    <strong>Build log</strong>
    {#if errors}<span class="err">{errors} error{errors === 1 ? "" : "s"}</span>{/if}
    {#if warnings}<span class="warn">{warnings} warning{warnings === 1 ? "" : "s"}</span>{/if}
    <span class="spacer"></span>
    <button class="small" onclick={onclear}>Clear</button>
  </div>
  <div class="log-body" bind:this={box}>
    {#each lines as l}
      <div class="line {l.level}">{l.text}</div>
    {:else}
      <div class="line muted">No output yet.</div>
    {/each}
  </div>
</section>
