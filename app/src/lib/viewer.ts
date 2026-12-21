// Pure, unit-tested logic for the book viewer: URLs, status state machine, server reconciliation,
// debounced/queued rebuilds, tool path candidates and per-project settings.

export type Edition = "student" | "instructor";
export const EDITIONS: Edition[] = ["student", "instructor"];
export type ViewerMode = "single" | "split";
export type ServerStatus = "stopped" | "starting" | "building" | "ready" | "error";

/**
 * URL of a chapter (or section) page on a running mdbook server. build.ts writes every chapter as <slug>/README.md
 * (mdbook serves README.md as index.html) and its sections as <slug>/<name>.md.
 */
export function chapterUrl(port: number, slug: string | null, section: string | null = null): string {
  const base = `http://127.0.0.1:${port}/`;
  if (!slug) return base;
  return `${base}${encodeURIComponent(slug)}/${section ? section.split("/").map(encodeURIComponent).join("/") + ".html" : "index.html"}`;
}

export interface StatusEvent {
  type: "start" | "log" | "exit" | "stop";
  line?: string;
  code?: number | null;
}

/** mdbook serve (0.5) logs: "Book building has started", "Serving on: ...", "ERROR ...". */
export function reduceStatus(prev: ServerStatus, ev: StatusEvent): ServerStatus {
  switch (ev.type) {
    case "start":
      return "starting";
    case "stop":
      return "stopped";
    case "exit":
      return prev === "stopped" ? "stopped" : "error";
    case "log": {
      if (prev === "stopped") return prev;
      const l = ev.line ?? "";
      if (/\bERROR\b/.test(l)) return "error";
      // During the initial build the status stays "starting" until the server is listening.
      if (/Book building has started|Files changed/.test(l)) return prev === "starting" ? prev : "building";
      if (/Serving on:/.test(l)) return "ready";
      if (/HTML book written/.test(l)) return prev === "building" ? "ready" : prev;
      return prev;
    }
  }
}

/** Editions that must have a server running for the given view state. */
export function neededEditions(mode: ViewerMode, active: Edition, keepWarm: boolean): Edition[] {
  if (mode === "split" || keepWarm) return [...EDITIONS];
  return [active];
}

export function reconcile(needed: Edition[], running: Edition[]): { start: Edition[]; stop: Edition[] } {
  return {
    start: EDITIONS.filter((e) => needed.includes(e) && !running.includes(e)),
    stop: EDITIONS.filter((e) => !needed.includes(e) && running.includes(e)),
  };
}

export interface Timers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (h: unknown) => void;
}
const realTimers: Timers = { set: (f, ms) => setTimeout(f, ms), clear: (h) => clearTimeout(h as any) };

/**
 * Debounced, serialised job runner: many request() calls within `delay` collapse into one run;
 * a request that arrives while a run is in flight triggers exactly one follow-up run afterwards.
 */
export class RebuildScheduler {
  private handle: unknown = null;
  private running = false;
  private pending = false;
  constructor(
    private job: () => Promise<void>,
    private delay = 800,
    private timers: Timers = realTimers,
  ) {}

  request(): void {
    if (this.handle !== null) this.timers.clear(this.handle);
    this.handle = this.timers.set(() => {
      this.handle = null;
      void this.kick();
    }, this.delay);
  }

  /** Run now (still serialised), e.g. for the manual refresh button. */
  async flush(): Promise<void> {
    if (this.handle !== null) {
      this.timers.clear(this.handle);
      this.handle = null;
    }
    await this.kick();
  }

  cancel(): void {
    if (this.handle !== null) this.timers.clear(this.handle);
    this.handle = null;
    this.pending = false;
  }

  private async kick(): Promise<void> {
    if (this.running) {
      this.pending = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.pending = false;
        try {
          await this.job();
        } catch {
          /* job reports its own errors */
        }
      } while (this.pending);
    } finally {
      this.running = false;
    }
  }
}

/** Common install locations for GUI apps, which do not inherit the shell PATH. */
export function toolCandidates(name: "mdbook" | "node", home: string, override?: string): string[] {
  const dirs = ["/opt/homebrew/bin", "/usr/local/bin", `${home}/.cargo/bin`, `${home}/.volta/bin`, `${home}/.local/bin`, "/usr/bin"];
  const c = dirs.map((d) => `${d}/${name}`);
  if (name === "node") c.push(`${home}/.nvm/current/bin/node`);
  return override && override.trim() ? [override.trim(), ...c] : c;
}

export function missingToolMessage(name: "mdbook" | "node"): string {
  return name === "mdbook"
    ? "mdbook was not found. Install it (brew install mdbook, or cargo install mdbook) or set its path in settings."
    : "Node.js was not found. Install it (brew install node) or set its path in settings.";
}

export interface ProjectSettings {
  viewerMode: ViewerMode;
  activeEdition: Edition;
  previewOnSave: boolean;
  keepWarm: boolean;
  fullWidthViewer: boolean;
}
export const DEFAULT_SETTINGS: ProjectSettings = {
  viewerMode: "single",
  activeEdition: "student",
  previewOnSave: true,
  keepWarm: false,
  fullWidthViewer: false,
};

/** Schema version of the per-project blob (see settings.ts for the global one). */
export const PROJECT_SETTINGS_VERSION = 1;

/**
 * Per-project settings from stored JSON. Missing/invalid keys fall back to `defaults` (the global defaults),
 * unknown keys are dropped, a missing version is treated as the legacy (compatible) v0 shape, and a blob written
 * by a newer schema is ignored entirely.
 */
export function mergeSettings(raw: unknown, defaults: Partial<ProjectSettings> = {}): ProjectSettings {
  let r = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  if (typeof r.version === "number" && r.version > PROJECT_SETTINGS_VERSION) r = {};
  const d = { ...DEFAULT_SETTINGS, ...defaults };
  return {
    viewerMode: r.viewerMode === "split" ? "split" : r.viewerMode === "single" ? "single" : d.viewerMode,
    activeEdition: r.activeEdition === "instructor" ? "instructor" : r.activeEdition === "student" ? "student" : d.activeEdition,
    previewOnSave: typeof r.previewOnSave === "boolean" ? r.previewOnSave : d.previewOnSave,
    keepWarm: typeof r.keepWarm === "boolean" ? r.keepWarm : d.keepWarm,
    fullWidthViewer: typeof r.fullWidthViewer === "boolean" ? r.fullWidthViewer : d.fullWidthViewer,
  };
}

export const serializeProjectSettings = (s: ProjectSettings) => ({ version: PROJECT_SETTINGS_VERSION, ...s });

/** Classifies a compiler output line for the log panel. */
export function lineLevel(line: string): "error" | "warning" | "info" {
  if (/^ERROR\b|\bERROR\b|^Failed with/.test(line)) return "error";
  if (/^WARNING\b|\bWARN\b/.test(line)) return "warning";
  return "info";
}
