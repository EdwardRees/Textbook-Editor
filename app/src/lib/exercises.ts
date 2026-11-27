// Thin Tauri wrappers for exercise folders and the Python runner. Pure logic is in exerciseModel.ts.
import { invoke } from "@tauri-apps/api/core";
import { homeDir, join } from "@tauri-apps/api/path";
import { exists, mkdir, readDir, readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import {
  EXERCISE_FILES, exerciseTemplates, nextExerciseName, pythonCandidates, sortExercises,
  type ExerciseFile, type RunResult,
} from "./exerciseModel.ts";

const TOOLS_KEY = "textbook-editor:tool-paths";

export const exercisesDir = (root: string, slug: string) => join(root, "chapters", slug, "exercises");
export const exerciseDir = async (root: string, slug: string, ex: string) => join(await exercisesDir(root, slug), ex);

export async function listExercises(root: string, slug: string): Promise<string[]> {
  const dir = await exercisesDir(root, slug);
  if (!(await exists(dir))) return [];
  const entries = await readDir(dir);
  return sortExercises(entries.filter((e) => e.isDirectory).map((e) => e.name));
}

/** Which of the four files exist in the exercise folder. */
export async function presentFiles(root: string, slug: string, ex: string): Promise<Record<ExerciseFile, boolean>> {
  const dir = await exerciseDir(root, slug, ex);
  const out = {} as Record<ExerciseFile, boolean>;
  for (const f of EXERCISE_FILES) out[f] = await exists(await join(dir, f));
  return out;
}

export async function readExerciseFile(root: string, slug: string, ex: string, f: ExerciseFile): Promise<string | null> {
  const p = await join(await exerciseDir(root, slug, ex), f);
  return (await exists(p)) ? readTextFile(p) : null;
}

export async function writeExerciseFile(root: string, slug: string, ex: string, f: ExerciseFile, text: string) {
  await writeTextFile(await join(await exerciseDir(root, slug, ex), f), text);
}

/** Creates chapters/<slug>/exercises/<next exN>/ with template files; returns the new name. */
export async function createExercise(root: string, slug: string, existing: string[]): Promise<string> {
  const name = nextExerciseName(existing);
  const dir = await exerciseDir(root, slug, name);
  await mkdir(dir, { recursive: true });
  const t = exerciseTemplates(name);
  await writeTextFile(await join(dir, "prompt.md"), t.prompt);
  await writeTextFile(await join(dir, "starter.py"), t.starter);
  await writeTextFile(await join(dir, "solution.py"), t.solution);
  return name;
}

let cachedPython: string | null | undefined;
export async function findPython(refresh = false): Promise<string | null> {
  if (cachedPython !== undefined && !refresh && cachedPython) return cachedPython;
  let home = "";
  try { home = (await homeDir()).replace(/\/$/, ""); } catch { /* ignore */ }
  let override: string | undefined;
  try { override = (JSON.parse(localStorage.getItem(TOOLS_KEY) ?? "{}") as { python?: string }).python; } catch { /* ignore */ }
  try {
    cachedPython = await invoke<string | null>("find_executable", { name: "python3", candidates: pythonCandidates(home, override) });
  } catch { cachedPython = null; }
  return cachedPython;
}

export const runPython = (python: string, file: string, cwd: string, timeoutSecs: number, args?: string[]) =>
  invoke<RunResult>("run_python", { python, file, cwd, timeoutSecs, args });
