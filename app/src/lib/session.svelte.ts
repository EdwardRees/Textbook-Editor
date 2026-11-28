// Orchestrates build, leak check and mdbook servers for the open project.
// Pure decisions live in viewer.ts (unit tested); this file only wires them to Tauri.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  EDITIONS, RebuildScheduler, lineLevel, mergeSettings, missingToolMessage, neededEditions, reconcile, reduceStatus,
  serializeProjectSettings, type Edition, type ProjectSettings, type ServerStatus, type StatusEvent, type ViewerMode,
} from "./viewer.ts";
import { defaultKV, loadGlobalSettings, loadToolPaths, projectKey, readObject, writeObject } from "./settings.ts";
import { detectTool } from "./tools.ts";
import { countIssues, parseIssues, type Issue } from "./validation.ts";

export interface LogLine { text: string; level: "error" | "warning" | "info"; }
type Tool = "mdbook" | "node";

const IDLE_STOP_MS = 5000;
const READY_TIMEOUT_MS = 90_000;
const MAX_LOG = 2000;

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
  /** live validation result for the open project (null until the first run finishes) */
  issues: Issue[] = $state([]);
  validated = $state(false);
  validating = $state(false);

  private unlisten: UnlistenFn[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  private idleTimers: Partial<Record<Edition, ReturnType<typeof setTimeout>>> = {};
  private scheduler = new RebuildScheduler(() => this.regenerate(), 400);
  private validator = new RebuildScheduler(async () => { await this.validate(); }, 700);
  private gen = 0; // bumped on project switch so stale async work gives up

  async init() {
    // Push one at a time so dispose() can release the ones that registered if a later listen() fails.
    this.unlisten.push(await listen<{ line: string }>("build-log", (e) => this.addLog(e.payload.line)));
    this.unlisten.push(await listen<{ edition: Edition; line: string }>("server-log", (e) => {
      this.addLog(`[mdbook ${e.payload.edition}] ${e.payload.line.trim()}`, /\bERROR\b/.test(e.payload.line) ? "error" : "info");
      this.apply(e.payload.edition, { type: "log", line: e.payload.line });
    }));
    this.unlisten.push(await listen<{ edition: Edition; code: number | null }>("server-exit", (e) => {
      this.addLog(`[mdbook ${e.payload.edition}] exited unexpectedly (code ${e.payload.code})`, "error");
      this.ports[e.payload.edition] = null;
      this.apply(e.payload.edition, { type: "exit", code: e.payload.code });
    }));
  }

  dispose() {
    this.unlisten.forEach((u) => u());
    this.unlisten = [];
    this.scheduler.cancel();
    this.validator.cancel();
    for (const e of EDITIONS) clearTimeout(this.idleTimers[e]);
    this.idleTimers = {};
    void invoke("stop_all_servers").catch(() => {});
  }

  // ---- helpers -----------------------------------------------------------------------------
  private sawLeak = false;
  private addLog(text: string, level?: LogLine["level"]) {
    if (!text.trim()) return;
    if (/: contains (solution code from|marker ")/.test(text)) this.sawLeak = true;
    this.log.push({ text, level: level ?? lineLevel(text) });
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
  }
  clearLog() { this.log = []; }
  /** Catch-all for fire-and-forget calls from the UI so a failure shows in the log instead of an unhandled rejection. */
  fail = (e: unknown) => this.addLog(`Unexpected error: ${e}`, "error");
  private apply(e: Edition, ev: StatusEvent) { this.status[e] = reduceStatus(this.status[e], ev); }
  private saveSettings() {
    if (this.root) writeObject(defaultKV(), projectKey(this.root), serializeProjectSettings($state.snapshot(this.settings)));
  }
  /** Serialise all start/stop/compile work so editions are built one after another. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => {});
    return p;
  }
  running(): Edition[] { return EDITIONS.filter((e) => this.status[e] !== "stopped"); }

  // ---- tools -------------------------------------------------------------------------------
  async detectTools() {
    const overrides = loadToolPaths();
    for (const t of ["mdbook", "node"] as Tool[]) {
      try { this.paths[t] = (await detectTool(t, overrides)).path; } catch { this.paths[t] = null; }
    }
    const missing = (["node", "mdbook"] as Tool[]).filter((t) => !this.paths[t]);
    this.toolError = missing.map(missingToolMessage).join(" ");
  }

  /** After the user changed tool paths in Settings: detect again and start whatever was waiting for tools. */
  async redetect() {
    await this.detectTools();
    if (this.root) { this.requestValidationNow().catch(this.fail); await this.reconcileNow(); }
  }

  // ---- project lifecycle -------------------------------------------------------------------
  async open(root: string) {
    await this.close();
    const gen = ++this.gen;
    this.root = root;
    const g = loadGlobalSettings();
    this.settings = mergeSettings(readObject(defaultKV(), projectKey(root)), { previewOnSave: g.previewOnSave, keepWarm: g.keepWarm });
    this.log = [];
    this.leakResult = "";
    this.issues = [];
    this.validated = false;
    await this.detectTools();
    if (this.gen !== gen) return;
    this.requestValidationNow().catch(this.fail);
    await this.reconcileNow();
  }

  /** Project close/switch: stop every server (backend kills the processes). */
  async close() {
    this.gen++;
    this.scheduler.cancel();
    this.validator.cancel();
    this.issues = [];
    this.validated = false;
    this.validating = false;
    this.busy = "";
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

  /** Called after the editor autosaves a chapter or exercise file. */
  onSaved() {
    this.requestValidation();
    if (this.settings.previewOnSave && this.running().length) this.scheduler.request();
  }

  // ---- validation --------------------------------------------------------------------------
  /** Debounced; call after anything that changes the project (saves, book.yaml edits). */
  requestValidation() { if (this.root) this.validator.request(); }
  requestValidationNow(): Promise<void> { return this.validator.flush(); }

  /** Runs `validate --json` through the bundled compiler. Returns the issues (also stored in `issues`). */
  async validate(): Promise<Issue[]> {
    const root = this.root;
    const gen = this.gen;
    if (!root || !this.paths.node) return this.issues;
    this.validating = true;
    try {
      const r = await invoke<{ stdout: string; stderr: string; code: number }>("run_compiler_capture", {
        node: this.paths.node, args: ["validate", root, "--json"],
      });
      const issues = r.stdout.trim() ? parseIssues(r.stdout) : [{ level: "error" as const, message: `Validation did not run: ${r.stderr.trim() || "no output"}` }];
      if (this.gen === gen) { this.issues = issues; this.validated = true; }
      return issues;
    } catch (e) {
      const issues: Issue[] = [{ level: "error", message: `Validation did not run: ${e}` }];
      if (this.gen === gen) { this.issues = issues; this.validated = true; }
      return issues;
    } finally {
      if (this.gen === gen) this.validating = false;
    }
  }
  get errorCount() { return countIssues(this.issues).errors; }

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
    this.validator.cancel();
    const wasRunning = this.running();
    try {
      // Validate first: the compiler refuses to build on errors, so do not disturb running servers for nothing.
      this.addLog("--- Validating project ---");
      const issues = await this.validate();
      for (const i of issues) this.addLog(`${i.level.toUpperCase()}${i.file ? " " + i.file : ""}: ${i.message}`, i.level);
      if (issues.some((i) => i.level === "error")) {
        this.addLog("--- Build blocked: fix the validation errors above (see the Validation panel) ---", "error");
        return;
      }
      // A clean build wipes build/<edition>, which would break a running `mdbook serve`'s watch dir.
      await this.stopServers(wasRunning);
      this.sawLeak = false;
      this.addLog("--- Build started ---");
      const code = await this.enqueue(() => this.compile(["build", root, "--mdbook", this.paths.mdbook!]));
      this.addLog(code === 0 ? "--- Build finished OK ---" : "--- Build finished with errors ---", code === 0 ? "info" : "error");
      // A failed build may or may not be a leak failure; do not keep showing a stale "No leaks".
      this.leakResult = code === 0 ? "clean" : this.sawLeak ? "leaks" : "";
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
      this.sawLeak = false;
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

  setMode(m: ViewerMode) { this.settings.viewerMode = m; this.saveSettings(); this.reconcileNow().catch(this.fail); }
  setEdition(e: Edition) { this.settings.activeEdition = e; this.saveSettings(); this.reconcileNow().catch(this.fail); }
  setKeepWarm(v: boolean) { this.settings.keepWarm = v; this.saveSettings(); this.reconcileNow().catch(this.fail); }
  setPreviewOnSave(v: boolean) { this.settings.previewOnSave = v; this.saveSettings(); }
  setFullWidth(v: boolean) { this.settings.fullWidthViewer = v; this.saveSettings(); }
  /** Editions currently shown in panes. */
  get panes(): Edition[] { return this.settings.viewerMode === "split" ? [...EDITIONS] : [this.settings.activeEdition]; }
}
