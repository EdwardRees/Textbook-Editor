// Pure, unit-tested logic for the exercise editor and runner (no Tauri imports).

export type ExerciseFile = "prompt.md" | "starter.py" | "solution.py" | "tests.py";
export const EXERCISE_FILES: ExerciseFile[] = ["prompt.md", "starter.py", "solution.py", "tests.py"];
export const REQUIRED_FILES: ExerciseFile[] = ["prompt.md", "starter.py", "solution.py"];
export const DEFAULT_TIMEOUT_SECS = 10;

/** Part of the chapter folder name before the first '-': ch02-loops -> ch02. Matches exercises.ts resolveExerciseDir. */
export function chapterPrefix(slug: string): string {
  const i = slug.indexOf("-");
  return i > 0 ? slug.slice(0, i) : slug;
}

/** resolveExerciseDir picks the first folder equal to the prefix or starting with "<prefix>-"; flag clashes. */
export function prefixIsAmbiguous(slug: string, allSlugs: string[]): boolean {
  const p = chapterPrefix(slug);
  return allSlugs.filter((s) => s === p || s.startsWith(p + "-")).length > 1;
}

export function exerciseMarker(slug: string, exercise: string): string {
  return `{{exercise ${chapterPrefix(slug)}/${exercise}}}`;
}

/** Next free "exN": one more than the highest existing N (so names are never reused). */
export function nextExerciseName(existing: string[]): string {
  let max = 0;
  for (const n of existing) {
    const m = /^ex(\d+)$/.exec(n);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `ex${max + 1}`;
}

/** Natural sort so ex2 comes before ex10. */
export const sortExercises = (names: string[]): string[] =>
  [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

/**
 * Text to insert at `pos` in `doc` so the marker sits on its own paragraph
 * (blank line before and after unless already at a boundary).
 */
export function markerInsertion(doc: string, pos: number, marker: string): string {
  const before = doc.slice(0, pos);
  const after = doc.slice(pos);
  const pre = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const post = after === "" ? "\n" : after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  return pre + marker + post;
}

export interface ExerciseTemplate { prompt: string; starter: string; solution: string; }

export function exerciseTemplates(name: string): ExerciseTemplate {
  return {
    prompt: `Describe the task for ${name} here.\n`,
    starter: "def solve():\n    # your code here\n    pass\n",
    solution: "def solve():\n    return None\n",
  };
}

export const TESTS_TEMPLATE = "from solution import solve\n\nassert solve() is None\nprint(\"ok\")\n";

/** Required files that are missing, for the validation hint. */
export function missingRequired(present: Partial<Record<ExerciseFile, boolean>>): ExerciseFile[] {
  return REQUIRED_FILES.filter((f) => !present[f]);
}

export interface RunResult { stdout: string; stderr: string; exit_code: number | null; timed_out: boolean; }
export interface OutLine { text: string; level: "error" | "info" | "muted"; }

/** Turns a run result into output lines for the output pane. */
export function formatRunResult(label: string, r: RunResult, timeoutSecs: number): OutLine[] {
  const out: OutLine[] = [{ text: `$ ${label}`, level: "muted" }];
  const split = (s: string) => s.replace(/\n$/, "").split("\n");
  if (r.stdout) for (const t of split(r.stdout)) out.push({ text: t, level: "info" });
  if (r.stderr) for (const t of split(r.stderr)) out.push({ text: t, level: "error" });
  if (r.timed_out) out.push({ text: `Timed out after ${timeoutSecs}s and was killed.`, level: "error" });
  else if (r.exit_code === 0) out.push({ text: "Exited with code 0", level: "muted" });
  else out.push({ text: r.exit_code === null ? "Terminated by a signal" : `Exited with code ${r.exit_code}`, level: "error" });
  return out;
}

export function parseTimeout(raw: string | number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 600) : DEFAULT_TIMEOUT_SECS;
}

/** Interpreter candidates for GUI apps without the shell PATH; the user override comes first. */
export function pythonCandidates(home: string, override?: string): string[] {
  const dirs = [
    "/opt/homebrew/bin", "/usr/local/bin", `${home}/.pyenv/shims`, `${home}/.local/bin`,
    `${home}/.asdf/shims`, `${home}/.volta/bin`, "/usr/bin",
  ];
  const c: string[] = [];
  for (const n of ["python3", "python"]) for (const d of dirs) c.push(`${d}/${n}`);
  return override && override.trim() ? [override.trim(), ...c] : c;
}

export const missingPythonMessage =
  "Python was not found. Install it (brew install python) or set its path in settings (localStorage key textbook-editor:tool-paths, field \"python\").";
