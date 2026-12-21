// Tauri wrapper: locate mdbook/node/python (override first, then common install dirs, then PATH) and read versions.
import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { pythonCandidates } from "./exerciseModel.ts";
import { cleanVersion, TOOL_NAMES, type ToolName, type ToolPaths, type ToolStatus } from "./settings.ts";
import { gitCandidates } from "./gitModel.ts";
import { toolCandidates } from "./viewer.ts";
import { wakatimeCandidates } from "./wakatime.ts";

async function home(): Promise<string> {
  try { return (await homeDir()).replace(/\/$/, ""); } catch { return ""; }
}

export function candidatesFor(name: ToolName, h: string, override?: string): string[] {
  return name === "python" ? pythonCandidates(h, override) : toolCandidates(name, h, override);
}

export async function detectTool(name: ToolName, overrides: ToolPaths, h?: string): Promise<ToolStatus> {
  const hd = h ?? (await home());
  let path: string | null = null;
  try {
    path = await invoke<string | null>("find_executable", {
      name: name === "python" ? "python3" : name,
      candidates: candidatesFor(name, hd, overrides[name]),
    });
  } catch { path = null; }
  let version: string | null = null;
  if (path) {
    try { version = cleanVersion(await invoke<string | null>("tool_version", { path })); } catch { version = null; }
  }
  return { name, path, version, found: !!path };
}

export async function detectAll(overrides: ToolPaths): Promise<ToolStatus[]> {
  const h = await home();
  return Promise.all(TOOL_NAMES.map((n) => detectTool(n, overrides, h)));
}

export async function bundledCompiler(): Promise<{ ok: boolean; text: string }> {
  try { return { ok: true, text: await invoke<string>("compiler_path") }; } catch (e) { return { ok: false, text: String(e) }; }
}

export interface WakaTimeStatus {
  path: string | null;
  version: string | null;
  /** an API key is available to wakatime-cli (the key itself is never read by the app) */
  configured: boolean;
}

/** wakatime-cli is optional, so it is detected on its own and never counts as a "missing tool". */
export async function detectWakaTime(override?: string): Promise<WakaTimeStatus> {
  const h = await home();
  let path: string | null = null;
  try {
    path = await invoke<string | null>("find_executable", { name: "wakatime-cli", candidates: wakatimeCandidates(h, override) });
  } catch { path = null; }
  let version: string | null = null;
  if (path) {
    try { version = cleanVersion(await invoke<string | null>("tool_version", { path })); } catch { version = null; }
  }
  let configured = false;
  try { configured = await invoke<boolean>("wakatime_configured"); } catch { configured = false; }
  return { path, version, configured };
}

export function sendHeartbeat(cli: string, heartbeat: unknown): Promise<unknown> {
  return invoke("wakatime_heartbeat", { cli, heartbeat });
}

/** git is optional (the Git panel only appears when it is found), so it is detected on its own and never counts as a "missing tool". */
export async function detectGit(override?: string): Promise<{ path: string | null; version: string | null }> {
  const h = await home();
  let path: string | null = null;
  try {
    path = await invoke<string | null>("find_executable", { name: "git", candidates: gitCandidates(h, override) });
  } catch { path = null; }
  let version: string | null = null;
  if (path) {
    try { version = cleanVersion(await invoke<string | null>("tool_version", { path })); } catch { version = null; }
  }
  return { path, version };
}
