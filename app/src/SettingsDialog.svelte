<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import { setTheme } from "./lib/themeState.svelte.ts";
  import { THEMES } from "./lib/themes.ts";
  import { bundledCompiler, detectAll, detectGit, detectWakaTime, type WakaTimeStatus } from "./lib/tools.ts";
  import {
    clampTimeout, loadGlobalSettings, loadToolPaths, missingTools, saveGlobalSettings, saveToolPaths, TOOL_NAMES,
    type GlobalSettings, type ToolName, type ToolPaths, type ToolStatus,
  } from "./lib/settings.ts";

  interface Props {
    firstRun: boolean;
    /** leak_markers of the open project (null when no project is open) */
    leakMarkers: string[] | null;
    onsavemarkers: (markers: string[]) => Promise<void>;
    /** called after settings were saved; the app re-detects tools and refreshes defaults */
    onchanged: (g: GlobalSettings) => void;
    onclose: () => void;
  }
  let { firstRun, leakMarkers, onsavemarkers, onchanged, onclose }: Props = $props();

  const LABEL: Record<ToolName, string> = { mdbook: "mdbook", node: "Node.js", python: "Python 3" };
  const HINT: Record<ToolName, string> = {
    mdbook: "Builds and serves the book (brew install mdbook, or cargo install mdbook).",
    node: "Runs the bundled compiler (brew install node).",
    python: "Only needed for the exercise Run buttons (brew install python).",
  };

  let overrides: ToolPaths = $state(loadToolPaths());
  let g: GlobalSettings = $state(loadGlobalSettings());
  let statuses: ToolStatus[] = $state([]);
  let detecting = $state(false);
  let compiler = $state({ ok: true, text: "" });
  let message = $state("");
  // svelte-ignore state_referenced_locally
  let markersText = $state((leakMarkers ?? []).join("\n"));
  let timeoutText = $state(String(g.timeoutSecs));
  let waka: WakaTimeStatus | null = $state(null);
  let gitStatus: { path: string | null; version: string | null } | null = $state(null);
  const lightThemes = THEMES.filter((t) => !t.dark);
  const darkThemes = THEMES.filter((t) => t.dark);
  // Live preview while the dialog is open; closing without Save puts the saved theme back.
  $effect(() => { setTheme(g.theme); });
  onDestroy(() => setTheme(loadGlobalSettings().theme));

  async function detectWaka() {
    waka = null;
    try { waka = await detectWakaTime(g.wakatimePath); } catch { waka = { path: null, version: null, configured: false }; }
  }

  async function detectGitTool() {
    gitStatus = null;
    try { gitStatus = await detectGit(g.gitPath); } catch { gitStatus = { path: null, version: null }; }
  }

  async function browseGit() {
    try {
      const r = await open({ directory: false, multiple: false, title: "Choose the git executable" });
      if (typeof r === "string") { g.gitPath = r; await detectGitTool(); }
    } catch (e) {
      message = `Could not open the file dialog: ${e}`;
    }
  }

  async function browseWaka() {
    try {
      const r = await open({ directory: false, multiple: false, title: "Choose the wakatime-cli executable" });
      if (typeof r === "string") { g.wakatimePath = r; await detectWaka(); }
    } catch (e) {
      message = `Could not open the file dialog: ${e}`;
    }
  }

  let missing = $derived(missingTools(statuses));
  const statusOf = (n: ToolName) => statuses.find((s) => s.name === n);

  async function detect() {
    detecting = true;
    try {
      statuses = await detectAll(overrides);
    } catch (e) {
      message = `Detection failed: ${e}`;
    } finally {
      detecting = false;
    }
  }

  async function browse(n: ToolName) {
    try {
      const r = await open({ directory: false, multiple: false, title: `Choose the ${LABEL[n]} executable` });
      if (typeof r === "string") { overrides[n] = r; await detect(); }
    } catch (e) {
      message = `Could not open the file dialog: ${e}`;
    }
  }

  async function save() {
    message = "";
    g.timeoutSecs = clampTimeout(Number(timeoutText), g.timeoutSecs);
    timeoutText = String(g.timeoutSecs);
    const okTools = saveToolPaths(overrides);
    const okGlobal = saveGlobalSettings(g);
    if (!okTools || !okGlobal) { message = "Could not store settings (browser storage unavailable)."; return; }
    onchanged($state.snapshot(g));
    await detect();
    await detectWaka();
    await detectGitTool();
    message = "Saved.";
  }

  async function saveMarkers() {
    try {
      await onsavemarkers(markersText.split("\n").map((l) => l.trim()).filter(Boolean));
      message = "Leak markers written to book.toml.";
    } catch (e) {
      message = `Could not write book.toml: ${e}`;
    }
  }

  onMount(() => {
    void detect();
    void detectWaka();
    void detectGitTool();
    void bundledCompiler().then((c) => (compiler = c));
    // Opening the dialog counts as the first-run welcome: store defaults so it does not auto-open again.
    saveGlobalSettings(g);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onclose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
</script>

<div class="overlay" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) onclose(); }}>
  <div class="dialog" role="dialog" aria-modal="true" aria-label="Settings">
    <div class="dhead">
      <strong>{firstRun ? "Welcome - let's find your tools" : "Settings"}</strong>
      <span class="spacer"></span>
      <button class="small" onclick={onclose}>Close</button>
    </div>
    <div class="dbody">
      {#if firstRun}
        <p class="intro">
          Desktop apps do not always see the PATH from your terminal, so the editor looks in the usual install folders
          (Homebrew, cargo, nvm, ...). {#if missing.length}Missing: <strong>{missing.map((m) => LABEL[m]).join(", ")}</strong>.
          Install them or point to them below, then press Re-detect.{:else}Everything was found, you are ready to go.{/if}
        </p>
      {/if}

      <h3>Tools</h3>
      {#each TOOL_NAMES as n}
        {@const st = statusOf(n)}
        <div class="tool">
          <div class="trow">
            <span class="dot" class:okc={st?.found} class:badc={st && !st.found} aria-hidden="true"></span>
            <strong>{LABEL[n]}</strong>
            <span class="muted">{!st ? "detecting..." : st.found ? `found${st.version ? " - " + st.version : ""}` : "missing"}</span>
          </div>
          <div class="muted small-note">{st?.path ?? HINT[n]}</div>
          <div class="trow">
            <input placeholder="Override path (optional)" bind:value={overrides[n]} aria-label="{LABEL[n]} path override" />
            <button class="small" onclick={() => browse(n)}>Browse...</button>
          </div>
        </div>
      {/each}
      <div class="trow">
        <button onclick={() => void detect()} disabled={detecting}>{detecting ? "Detecting..." : "Re-detect"}</button>
        <span class="muted small-note">Compiler bundle: <span class:err={!compiler.ok}>{compiler.text || "..."}</span></span>
      </div>

      <h3>Appearance</h3>
      <label class="row">Theme
        <select bind:value={g.theme} aria-label="Colour theme">
          <option value="system">System (follow light/dark)</option>
          <optgroup label="Light">{#each lightThemes as t}<option value={t.id}>{t.name}</option>{/each}</optgroup>
          <optgroup label="Dark">{#each darkThemes as t}<option value={t.id}>{t.name}</option>{/each}</optgroup>
        </select>
      </label>
      <p class="muted small-note">Applies to the app and the editors (including line numbers). Choose, then press Save to keep it. The book preview on the right is rendered by mdBook and keeps its own look.</p>

      <h3>Defaults</h3>
      <label class="row"><input type="checkbox" bind:checked={g.previewOnSave} /> Preview on save (for projects that have not set it)</label>
      <label class="row"><input type="checkbox" bind:checked={g.keepWarm} /> Keep both servers warm (for projects that have not set it)</label>
      <label class="row">Exercise timeout <input type="number" min="1" max="600" bind:value={timeoutText} style="width:5em" /> seconds</label>
      <p class="muted small-note">Per-project choices (viewer mode, edition, toggles) are remembered separately for each project and take priority over these defaults.</p>

      <h3>WakaTime</h3>
      <label class="row"><input type="checkbox" bind:checked={g.wakatime} /> Track time with WakaTime</label>
      <p class="muted small-note">
        Sends a heartbeat (file path, book title as the project, language) via <code>wakatime-cli</code> when you open, edit or save a
        chapter or exercise file. Off by default; the API key stays in <code>~/.wakatime.cfg</code> and is never read by this app.
      </p>
      <div class="tool">
        <div class="trow">
          <span class="dot" class:okc={waka?.path} class:badc={waka && !waka.path} aria-hidden="true"></span>
          <strong>wakatime-cli</strong>
          <span class="muted">{!waka ? "detecting..." : waka.path ? `found${waka.version ? " - " + waka.version : ""}` : "not found"}</span>
        </div>
        <div class="muted small-note">
          {waka?.path ?? "Install it from wakatime.com/terminal, or from an editor's WakaTime plugin (it installs ~/.wakatime/wakatime-cli)."}
        </div>
        {#if waka?.path && !waka.configured}
          <div class="muted small-note err">No API key found. Add <code>api_key = ...</code> under <code>[settings]</code> in <code>~/.wakatime.cfg</code>.</div>
        {/if}
        <div class="trow">
          <input placeholder="Override path (optional)" bind:value={g.wakatimePath} aria-label="wakatime-cli path override" />
          <button class="small" onclick={browseWaka}>Browse...</button>
        </div>
      </div>
      <label class="row"><input type="checkbox" bind:checked={g.wakatimeHideNames} /> Hide file names (WakaTime shows only the project and language)</label>

      <h3>Git</h3>
      <p class="muted small-note">
        Optional. When <code>git</code> is found and the book folder is a repository, the Git panel can show changes, commit and push.
        On macOS, if git is missing, running it may prompt you to install the Command Line Tools.
      </p>
      <div class="tool">
        <div class="trow">
          <span class="dot" class:okc={gitStatus?.path} class:badc={gitStatus && !gitStatus.path} aria-hidden="true"></span>
          <strong>git</strong>
          <span class="muted">{!gitStatus ? "detecting..." : gitStatus.path ? `found${gitStatus.version ? " - " + gitStatus.version : ""}` : "not found"}</span>
        </div>
        <div class="muted small-note">
          {gitStatus?.path ?? "Install git (on macOS, run xcode-select --install for the Command Line Tools, or use Homebrew), or set the path below."}
        </div>
        <div class="trow">
          <input placeholder="Override path (optional)" bind:value={g.gitPath} aria-label="git path override" />
          <button class="small" onclick={browseGit}>Browse...</button>
        </div>
      </div>

      <h3>Leak-check markers</h3>
      {#if leakMarkers === null}
        <p class="muted small-note">Open a project to see its extra leak markers. They live in <code>book.toml</code> under <code>leak_markers</code>.</p>
      {:else}
        <p class="muted small-note">Extra strings that must never appear in the student build (one per line). Stored in <code>book.toml</code> as <code>leak_markers</code>; other keys are preserved.</p>
        <textarea rows="3" bind:value={markersText} aria-label="Leak markers"></textarea>
        <div class="trow"><button class="small" onclick={saveMarkers}>Write to book.toml</button></div>
      {/if}
    </div>
    <div class="dfoot">
      <span class="muted">{message}</span>
      <span class="spacer"></span>
      <button class="primary" onclick={save}>Save</button>
    </div>
  </div>
</div>
