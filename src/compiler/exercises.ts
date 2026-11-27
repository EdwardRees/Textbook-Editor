import fs from "node:fs";
import path from "node:path";
import type { Edition, Exercise } from "./types.ts";

const read = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : undefined);

/** "ch02/ex1" -> chapters/ch02*(exact or "ch02-...")/exercises/ex1 */
export function resolveExerciseDir(root: string, ref: string): string | null {
  const [chap, ex, ...rest] = ref.split("/");
  if (!chap || !ex || rest.length) return null;
  const chaptersDir = path.join(root, "chapters");
  if (!fs.existsSync(chaptersDir)) return null;
  const match = fs
    .readdirSync(chaptersDir)
    .find((d) => d === chap || d.startsWith(chap + "-"));
  if (!match) return null;
  const dir = path.join(chaptersDir, match, "exercises", ex);
  return fs.existsSync(dir) ? dir : null;
}

export function loadExercise(root: string, ref: string): Exercise | null {
  const dir = resolveExerciseDir(root, ref);
  if (!dir) return null;
  return {
    ref,
    dir,
    prompt: read(path.join(dir, "prompt.md")) ?? "",
    starter: read(path.join(dir, "starter.py")),
    solution: read(path.join(dir, "solution.py")),
    tests: read(path.join(dir, "tests.py")),
  };
}

const fence = (code: string) => "```python\n" + code.replace(/\n*$/, "\n") + "```\n";

/** Markdown that replaces an `{{exercise ...}}` marker for a given edition. */
export function renderExercise(ex: Exercise, edition: Edition): string {
  const out: string[] = [`<div class="exercise">\n`, ex.prompt.trim() + "\n"];
  if (ex.starter) out.push("**Starter code**\n\n" + fence(ex.starter));
  if (edition === "instructor") {
    if (ex.solution) {
      out.push(`<details>\n<summary>Solution (instructor)</summary>\n\n${fence(ex.solution)}\n</details>\n`);
    }
    if (ex.tests) {
      out.push(`<details>\n<summary>Tests (instructor)</summary>\n\n${fence(ex.tests)}\n</details>\n`);
    }
  }
  out.push(`</div>\n`);
  return out.join("\n");
}
