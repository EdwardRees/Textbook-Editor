// Orchestrates build, leak check and mdbook servers for the open project.
// Pure decisions live in viewer.ts (unit tested); this file only wires them to Tauri.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { homeDir } from "@tauri-apps/api/path";
import {
  EDITIONS, RebuildScheduler, lineLevel, mergeSettings, missingToolMessage, neededEditions, reconcile, reduceStatus,
  toolCandidates, type Edition, type ProjectSettings, type ServerStatus, type StatusEvent, type ViewerMode,
} from "./viewer.ts";

export interface LogLine { text: string; level: "error" | "warning" | "info"; }
type Tool = "mdbook" | "node";

const SETTINGS_KEY = (root: string) => `textbook-editor:settings:${root}`;
const TOOLS_KEY = "textbook-editor:tool-paths";
const IDLE_STOP_MS = 5000;
const READY_TIMEOUT_MS = 90_000;
const MAX_LOG = 2000;

const read = (k: string): unknown => {
  try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; }
};
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ViewerSession {
  root: string | null = $state(null);
  settings: ProjectSettings = $state(mergeSettings(null));
  status: Record<Edition, ServerStatus> = $state({ student: "stopped", instructor: "stopped" });
  ports: Record<Edition, number | null> = $state({ student: null, instructor: null });
  log: LogLine[] = $state([]);
  busy: "" | "build" | "leak" = $state("");
  toolError = $state("");
  paths: Record<Tool, string | null> = $state({ mdbook: null, node: null });
  /** bumped to force iframes to reload */
  reloadTick = $state(0);
  leakResult: "" | "clean" | "leaks" = $state("");

  private unlisten: UnlistenFn[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  private idleTimers: Partial<Record<Edition, ReturnType<typeof setTimeout>>> = {};
  private scheduler = new RebuildScheduler(() => this.regenerate(), 400);
  private gen = 0; // bumped on project switch so stale async work gives up

  async init() {
    this.unlisten.push(
      await listen<{ line: string }>("build-log", (e) => this.addLog(e.payload.line)),
      await listen<{ edition: Edition; line: string }>("server-log", (e) => {
        this.addLog(`[mdbook ${e.payload.edition}] ${e.payload.line.trim()}`, /\bERROR\b/.test(e.payload.line) ? "error" : "info");
        this.apply(e.payload.edition, { type: "log", line: e.payload.line });
      }),
      await listen<{ edition: Edition; code: number | null }>("server-exit", (e) => {
        this.addLog(`[mdbook ${e.payload.edition}] exited unexpectedly (code ${e.payload.code})`, "error");
        this.ports[e.payload.edition] = null;
        this.apply(e.payload.edition, { type: "exit", code: e.payload.code });
      }),
    );
  }

  dispose() {
    this.unlisten.forEach((u) => u());
    this.unlisten = [];
    this.scheduler.cancel();
    void invoke("stop_all_servers").catch(() => {});
  }

  // ---- helpers -----------------------------------------------------------------------------
  private addLog(text: string, level?: LogLine["level"]) {
    if (!text.trim()) return;
    this.log.push({ text, level: level ?? lineLevel(text) });
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
  }
  clearLog() { this.log = []; }
  private apply(e: Edition, ev: StatusEvent) { this.status[e] = reduceStatus(this.status[e], ev); }
  private saveSettings() { if (this.root) write(SETTINGS_KEY(this.root), $state.snapshot(this.settings)); }
  /** Serialise all start/stop/compile work so editions are built one after another. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => {});
    return p;
  }
  running(): Edition[] { return EDITIONS.filter((e) => this.status[e] !== "stopped"); }

  // ---- tools -------------------------------------------------------------------------------
  async detectTools() {
    let home = "";
    try { home = await homeDir(); } catch { /* ignore */ }
    home = home.replace(/\/$/, "");
    const overrides = (read(TOOLS_KEY) ?? {}) as Partial<Record<Tool, string>>;
    for (const t of ["mdbook", "node"] as Tool[]) {
      try {
        this.paths[t] = await invoke<string | null>("find_executable", { name: t, candidates: toolCandidates(t, home, overrides[t]) });
      } catch { this.paths[t] = null; }
    }
    const missing = (["node", "mdbook"] as Tool[]).filter((t) => !this.paths[t]);
    this.toolError = missing.map(missingToolMessage).join(" ");
  }

  // ---- project lifecycle -------------------------------------------------------------------
  async open(root: string) {
    await this.close();
    this.gen++;
    this.root = root;
    this.settings = mergeSettings(read(SETTINGS_KEY(root)));
    this.log = [];
    this.leakResult = "";
    await this.detectTools();
    await this.reconcileNow();
  }

  /** Project close/switch: stop every server (backend kills the processes). */
  async close() {
    this.gen++;
    this.scheduler.cancel();
    for (const e of EDITIONS) clearTimeout(this.idleTimers[e]);
    this.idleTimers = {};
    try { await invoke("stop_all_servers"); } catch { /* ignore */ }
    for (const e of EDITIONS) { this.status[e] = "stopped"; this.ports[e] = null; }
    this.root = null;
  }

  // ---- compiler ----------------------------------------------------------------------------
  private async compile(args: string[]): Promise<number> {
    if (!this.paths.node) { this.addLog(missingToolMessage("node"), "error"); return -1; }
    try {
      return await invoke<number>("run_compiler", { node: this.paths.node, args });
    } catch (e) {
      this.addLog(String(e), "error");
      return -1;
    }
  }

  /** Live flow: rewrite edition sources in place (no wipe, no mdbook) so a running `mdbook serve` rebuilds. */
  private async regenerate(): Promise<void> {
    if (!this.root) return;
    await this.enqueue(async () => {
      if (!this.root) return;
      const code = await this.compile(["build", this.root, "--no-mdbook", "--no-clean"]);
      if (code !== 0) this.addLog("Source regeneration failed; the viewer keeps showing the last good build.", "error");
    });
  }

  /** Called after the editor autosaves a chapter. */
  onSaved() {
    if (this.settings.previewOnSave && this.running().length) this.scheduler.request();
  }

  /** Manual refresh: regenerate now and reload the iframes. */
  async refresh() {
    await this.scheduler.flush();
    if (!this.running().length) await this.reconcileNow();
    this.reloadTick++;
  }

  // ---- full build + leak check ---------------------------------------------------------------
  async fullBuild() {
    if (!this.root || this.busy) return;
    if (!this.paths.mdbook || !this.paths.node) { this.toolError = [!this.paths.node && missingToolMessage("node"), !this.paths.mdbook && missingToolMessage("mdbook")].filter(Boolean).join(" "); return; }
    const root = this.root;
    this.busy = "build";
    this.scheduler.cancel();
    const wasRunning = this.running();
    try {
      // A clean build wipes build/<edition>, which would break a running `mdbook serve`'s watch dir.
      await this.stopServers(wasRunning);
      this.addLog("--- Build started ---");
      const code = await this.enqueue(() => this.compile(["build", root, "--mdbook", this.paths.mdbook!]));
      this.addLog(code === 0 ? "--- Build finished OK ---" : "--- Build finished with errors ---", code === 0 ? "info" : "error");
      this.leakResult = code === 0 ? "clean" : this.leakResult;
    } finally {
      this.busy = "";
    }
    if (this.root === root) await this.reconcileNow();
  }

  async leakCheck() {
    if (!this.root || this.busy) return;
    this.busy = "leak";
    try {
      this.addLog("--- Checking student build for leaks ---");
      const code = await this.enqueue(() => this.compile(["check", this.root!]));
      this.leakResult = code === 0 ? "clean" : "leaks";
    } finally {
      this.busy = "";
    }
  }

  // ---- servers -----------------------------------------------------------------------------
  private async stopServers(eds: Edition[]) {
    for (const e of eds) {
      clearTimeout(this.idleTimers[e]);
      delete this.idleTimers[e];
      try { await invoke("stop_server", { edition: e }); } catch { /* ignore */ }
      this.apply(e, { type: "stop" });
      this.ports[e] = null;
    }
  }

  private async waitReady(e: Edition, gen: number) {
    const t0 = Date.now();
    while (this.gen === gen && Date.now() - t0 < READY_TIMEOUT_MS) {
      if (this.status[e] === "ready" || this.status[e] === "error" || this.status[e] === "stopped") return;
      await sleep(150);
    }
  }

  /** Brings the set of running servers in line with the view state. Editions start one at a time. */
  reconcileNow(): Promise<void> {
    return this.enqueue(async () => {
      const root = this.root;
      if (!root) return;
      const gen = this.gen;
      const needed = neededEditions(this.settings.viewerMode, this.settings.activeEdition, this.settings.keepWarm);
      const { start, stop } = reconcile(needed, this.running());
      for (const e of needed) { clearTimeout(this.idleTimers[e]); delete this.idleTimers[e]; }
      for (const e of stop) {
        if (this.idleTimers[e]) continue;
        this.idleTimers[e] = setTimeout(() => { delete this.idleTimers[e]; void this.enqueue(() => this.stopServers([e])); }, IDLE_STOP_MS);
      }
      if (!start.length) return;
      if (!this.paths.mdbook || !this.paths.node) return; // toolError already explains
      this.addLog("Preparing edition sources...");
      const code = await this.compile(["build", root, "--no-mdbook", "--no-clean"]);
      if (code !== 0 || this.gen !== gen) {
        if (code !== 0) this.addLog("Cannot start the viewer until the errors above are fixed.", "error");
        return;
      }
      for (const e of start) {
        if (this.gen !== gen) return;
        this.apply(e, { type: "start" });
        try {
          this.ports[e] = await invoke<number>("start_server", { edition: e, projectDir: root, mdbook: this.paths.mdbook });
        } catch (err) {
          this.addLog(`[mdbook ${e}] ${err}`, "error");
          this.status[e] = "error";
          continue;
        }
        await this.waitReady(e, gen); // sequential: second preprocessor run starts after the first finished
      }
    });
  }

  setMode(m: ViewerMode) { this.settings.viewerMode = m; this.saveSettings(); void this.reconcileNow(); }
  setEdition(e: Edition) { this.settings.activeEdition = e; this.saveSettings(); void this.reconcileNow(); }
  setKeepWarm(v: boolean) { this.settings.keepWarm = v; this.saveSettings(); void this.reconcileNow(); }
  setPreviewOnSave(v: boolean) { this.settings.previewOnSave = v; this.saveSettings(); }
  setFullWidth(v: boolean) { this.settings.fullWidthViewer = v; this.saveSettings(); }
  /** Editions currently shown in panes. */
  get panes(): Edition[] { return this.settings.viewerMode === "split" ? [...EDITIONS] : [this.settings.activeEdition]; }
}
