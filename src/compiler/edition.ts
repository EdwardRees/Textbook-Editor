import type { Edition, Exercise, Issue } from "./types.ts";
import { renderExercise } from "./exercises.ts";

const FENCE = /^\s*(```|~~~)/;
const OPEN = /^:::\s*instructor\s*$/;
const CLOSE = /^:::\s*$/;
const EXERCISE = /\{\{\s*exercise\s+([^\s}]+)\s*\}\}/g;

export interface ProcessResult {
  text: string;
  issues: Issue[];
}

/**
 * Applies edition logic to chapter markdown:
 *  - `:::instructor` ... `:::` blocks are removed (student) or shown as a labelled quote (instructor)
 *  - `{{exercise ch/ex}}` markers are expanded
 * Markers inside code fences are left untouched.
 */
export function processChapter(
  source: string,
  edition: Edition,
  loadEx: (ref: string) => Exercise | null,
  file?: string,
): ProcessResult {
  const issues: Issue[] = [];
  const out: string[] = [];
  let fenceMark: string | null = null;
  let inBlock = false;
  let blockStart = 0;

  source.split(/\r?\n/).forEach((line, i) => {
    const f = line.match(FENCE);
    if (f && !inBlock) {
      if (!fenceMark) fenceMark = f[1];
      else if (f[1] === fenceMark) fenceMark = null;
    }
    if (!fenceMark) {
      if (!inBlock && OPEN.test(line)) {
        inBlock = true;
        blockStart = i + 1;
        if (edition === "instructor") out.push("> **Instructor note**", ">");
        return;
      }
      if (inBlock && CLOSE.test(line)) {
        inBlock = false;
        return;
      }
    }
    if (inBlock) {
      if (edition === "instructor") out.push(line.trim() === "" ? ">" : "> " + line);
      return;
    }
    if (fenceMark || f) {
      out.push(line);
      return;
    }
    out.push(
      line.replace(EXERCISE, (_m, ref: string) => {
        const ex = loadEx(ref);
        if (!ex) {
          issues.push({ level: "error", file, message: `line ${i + 1}: broken exercise reference "${ref}"` });
          return `<!-- missing exercise ${ref} -->`;
        }
        return renderExercise(ex, edition);
      }),
    );
  });

  if (inBlock) {
    issues.push({ level: "error", file, message: `unclosed :::instructor block starting at line ${blockStart}` });
  }
  return { text: out.join("\n"), issues };
}
