<script lang="ts">
  import type { ViewerSession } from "./lib/session.svelte.ts";
  import { chapterUrl, EDITIONS, type Edition } from "./lib/viewer.ts";

  interface Props { session: ViewerSession; slug: string | null; section?: string | null; }
  let { session, slug, section = null }: Props = $props();

  const label = (e: Edition) => (e === "student" ? "Student" : "Instructor");
  const badge: Record<string, string> = {
    stopped: "Stopped", starting: "Starting...", building: "Building...", ready: "Ready", error: "Error",
  };
  let s = $derived(session.settings);
  // Page shown in a pane: only once the server has a port and is not stopped.
  const url = (e: Edition) => {
    const port = session.ports[e];
    return port && session.status[e] !== "stopped" && session.status[e] !== "starting" ? chapterUrl(port, slug, section) : null;
  };
  let reload = $state(0);
  const preview = () => { reload++; };
</script>

<div class="viewer">
  <div class="viewer-bar">
    <div class="seg" role="group" aria-label="View mode">
      <button class:on={s.viewerMode === "single"} onclick={() => session.setMode("single")}>Single</button>
      <button class:on={s.viewerMode === "split"} onclick={() => session.setMode("split")}>Split</button>
    </div>
    {#if s.viewerMode === "single"}
      <div class="seg" role="group" aria-label="Edition">
        {#each EDITIONS as e}
          <button class:on={s.activeEdition === e} onclick={() => session.setEdition(e)}>{label(e)}</button>
        {/each}
      </div>
    {/if}
    <button onclick={preview} disabled={!slug} title="Reload the viewer at the selected page">Preview this page</button>
    <button onclick={() => session.refresh().catch(session.fail)} title="Regenerate edition sources and reload">Refresh</button>
    <span class="spacer"></span>
    <button onclick={() => session.setFullWidth(!s.fullWidthViewer)} title="Toggle full-width viewer">
      {s.fullWidthViewer ? "Show editor" : "Full width"}
    </button>
  </div>
  <div class="viewer-bar sub">
    <label><input type="checkbox" checked={s.previewOnSave} onchange={(e) => session.setPreviewOnSave(e.currentTarget.checked)} /> Preview on save</label>
    <label><input type="checkbox" checked={s.keepWarm} onchange={(e) => session.setKeepWarm(e.currentTarget.checked)} /> Keep both servers warm</label>
    <span class="spacer"></span>
    <button disabled={!!session.busy} onclick={() => session.fullBuild().catch(session.fail)} title={session.errorCount ? `${session.errorCount} validation error(s): the build will be blocked` : "Validate, then build both editions and leak-check"}>{session.busy === "build" ? "Building..." : "Build"}</button>
    <button disabled={!!session.busy} onclick={() => session.leakCheck().catch(session.fail)}>{session.busy === "leak" ? "Checking..." : "Check student build"}</button>
    {#if session.errorCount}<span class="err" title="Open the Validation panel in the top bar">Fix {session.errorCount} error{session.errorCount === 1 ? "" : "s"} to build</span>{/if}
    {#if session.leakResult === "clean"}<span class="ok">No leaks</span>{:else if session.leakResult === "leaks"}<span class="err">Leaks found</span>{/if}
  </div>
  {#if session.toolError}<div class="banner" role="alert">{session.toolError}</div>{/if}

  <div class="panes" class:two={session.panes.length === 2}>
    {#each session.panes as e (e)}
      <div class="pane">
        <div class="pane-head">
          <strong>{label(e)}</strong>
          <span class="badge {session.status[e]}">{badge[session.status[e]]}</span>
        </div>
        {#key reload + ":" + session.reloadTick}
          {#if url(e)}
            <iframe title="{label(e)} edition" src={url(e)}></iframe>
          {:else}
            <div class="placeholder pane-empty">
              {session.status[e] === "starting" ? "Starting server..." : session.status[e] === "error" ? "The server reported an error. See the build log." : "Not running."}
            </div>
          {/if}
        {/key}
      </div>
    {/each}
  </div>
</div>
