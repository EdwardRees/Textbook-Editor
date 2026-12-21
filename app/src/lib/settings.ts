// Pure, unit-tested settings logic: versioned JSON blobs with safe fallbacks. No Tauri/DOM imports.
// Two scopes are kept apart on purpose:
//  - global (all projects): tool path overrides + defaults for new projects + exercise timeout
//  - per project: viewer mode, active edition, toggles (these start from the global defaults)

import { DEFAULT_THEME, isThemeId } from "./themes.ts";

export const SETTINGS_VERSION = 1;
export const TOOLS_KEY = "textbook-editor:tool-paths";
export const GLOBAL_KEY = "textbook-editor:global-settings";
export const projectKey = (root: string) => `textbook-editor:settings:${root}`;

/** Minimal slice of the Storage API (so tests can pass a fake). */
export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

/** Parses JSON; returns null for missing, corrupt or non-object values. */
export function parseJsonObject(text: string | null | undefined): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function readObject(kv: KV | undefined, key: string): Record<string, unknown> | null {
  try {
    return kv ? parseJsonObject(kv.getItem(key)) : null;
  } catch {
    return null;
  }
}

export function writeObject(kv: KV | undefined, key: string, value: unknown): boolean {
  try {
    kv?.setItem(key, JSON.stringify(value));
    return !!kv;
  } catch {
    return false;
  }
}

/** localStorage when available (it can throw or be missing in odd webviews). */
export function defaultKV(): KV | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

// ---- tool paths (global) ----------------------------------------------------------------------
export type ToolName = "mdbook" | "node" | "python";
export const TOOL_NAMES: ToolName[] = ["mdbook", "node", "python"];
export type ToolPaths = Partial<Record<ToolName, string>>;

/** Keeps only non-empty string paths for known tools; ignores version and unknown keys. Newer schema -> no overrides. */
export function parseToolPaths(raw: Record<string, unknown> | null): ToolPaths {
  if (!raw) return {};
  if (typeof raw.version === "number" && raw.version > SETTINGS_VERSION) return {};
  const out: ToolPaths = {};
  for (const t of TOOL_NAMES) {
    const v = raw[t];
    if (typeof v === "string" && v.trim()) out[t] = v.trim();
  }
  return out;
}

export function serializeToolPaths(p: ToolPaths): Record<string, unknown> {
  const out: Record<string, unknown> = { version: SETTINGS_VERSION };
  for (const t of TOOL_NAMES) if (p[t]?.trim()) out[t] = p[t]!.trim();
  return out;
}

// ---- global settings ----------------------------------------------------------------------------
export interface GlobalSettings {
  /** default for new projects (a project that never stored a value uses it) */
  previewOnSave: boolean;
  keepWarm: boolean;
  /** exercise Run timeout (seconds) a new exercise panel starts with */
  timeoutSecs: number;
  /** send WakaTime heartbeats (off by default: it shares file paths and the book title with a third party) */
  wakatime: boolean;
  /** send "hidden" file names (wakatime-cli --hide-file-names) */
  wakatimeHideNames: boolean;
  /** optional wakatime-cli path override */
  wakatimePath: string;
  /** optional git executable path override */
  gitPath: string;
  /** colour theme id (see themes.ts); "system" follows the OS light/dark setting */
  theme: string;
}
export const DEFAULT_GLOBAL: GlobalSettings = {
  previewOnSave: true, keepWarm: false, timeoutSecs: 10, wakatime: false, wakatimeHideNames: false, wakatimePath: "", gitPath: "", theme: DEFAULT_THEME,
};

export function clampTimeout(n: unknown, fallback = DEFAULT_GLOBAL.timeoutSecs): number {
  return typeof n === "number" && Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 600) : fallback;
}

export function parseGlobalSettings(raw: Record<string, unknown> | null): GlobalSettings {
  const d = DEFAULT_GLOBAL;
  if (!raw || (typeof raw.version === "number" && raw.version > SETTINGS_VERSION)) return { ...d };
  return {
    previewOnSave: typeof raw.previewOnSave === "boolean" ? raw.previewOnSave : d.previewOnSave,
    keepWarm: typeof raw.keepWarm === "boolean" ? raw.keepWarm : d.keepWarm,
    timeoutSecs: clampTimeout(raw.timeoutSecs),
    wakatime: typeof raw.wakatime === "boolean" ? raw.wakatime : d.wakatime,
    wakatimeHideNames: typeof raw.wakatimeHideNames === "boolean" ? raw.wakatimeHideNames : d.wakatimeHideNames,
    wakatimePath: typeof raw.wakatimePath === "string" ? raw.wakatimePath.trim() : d.wakatimePath,
    gitPath: typeof raw.gitPath === "string" ? raw.gitPath.trim() : d.gitPath,
    theme: isThemeId(raw.theme) ? raw.theme : d.theme,
  };
}

export const serializeGlobalSettings = (g: GlobalSettings) => ({ version: SETTINGS_VERSION, ...g });

/**
 * First run = nothing was ever stored for the global settings or tool paths.
 * (The settings dialog writes the global blob when it is first shown, so it only auto-opens once.)
 */
export function isFirstRun(kv: KV | undefined): boolean {
  if (!kv) return false;
  try {
    return kv.getItem(GLOBAL_KEY) === null && kv.getItem(TOOLS_KEY) === null;
  } catch {
    return false;
  }
}

export function loadToolPaths(kv: KV | undefined = defaultKV()): ToolPaths {
  return parseToolPaths(readObject(kv, TOOLS_KEY));
}
export function saveToolPaths(p: ToolPaths, kv: KV | undefined = defaultKV()): boolean {
  return writeObject(kv, TOOLS_KEY, serializeToolPaths(p));
}
export function loadGlobalSettings(kv: KV | undefined = defaultKV()): GlobalSettings {
  return parseGlobalSettings(readObject(kv, GLOBAL_KEY));
}
export function saveGlobalSettings(g: GlobalSettings, kv: KV | undefined = defaultKV()): boolean {
  return writeObject(kv, GLOBAL_KEY, serializeGlobalSettings(g));
}

// ---- detection results ------------------------------------------------------------------------
export interface ToolStatus {
  name: ToolName;
  path: string | null;
  version: string | null;
  found: boolean;
}

/** First non-empty line of `--version` output, trimmed and length-limited. */
export function cleanVersion(out: string | null | undefined): string | null {
  const line = (out ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return line ? line.slice(0, 80) : null;
}

/** Summary used by the first-run dialog. */
export function missingTools(statuses: ToolStatus[]): ToolName[] {
  return statuses.filter((s) => !s.found).map((s) => s.name);
}
