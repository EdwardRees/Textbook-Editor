// Tauri wrapper: locate mdbook/node/python (override first, then common install dirs, then PATH) and read versions.
import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { pythonCandidates } from "./exerciseModel.ts";
import { cleanVersion, TOOL_NAMES, type ToolName, type ToolPaths, type ToolStatus } from "./settings.ts";
import { toolCandidates } from "./viewer.ts";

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
