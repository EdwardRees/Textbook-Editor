// Pure logic for the validation panel: parse `validate --json` output, count, sort and map issues to UI targets.

export interface Issue {
  level: "error" | "warning";
  message: string;
  file?: string;
}

/** Defensive parse of the compiler's `{"issues":[...]}` stdout. Anything unusable becomes one error issue. */
export function parseIssues(stdout: string): Issue[] {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  try {
    if (start < 0 || end < start) throw new Error("no JSON object");
    const v = JSON.parse(stdout.slice(start, end + 1));
    if (!v || !Array.isArray(v.issues)) throw new Error("no issues array");
    const out: Issue[] = [];
    for (const i of v.issues) {
      if (!i || typeof i.message !== "string") continue;
      out.push({
        level: i.level === "warning" ? "warning" : "error",
        message: i.message,
        ...(typeof i.file === "string" && i.file ? { file: i.file } : {}),
      });
    }
    return out;
  } catch (e) {
    return [{ level: "error", message: `Could not read validation output (${e instanceof Error ? e.message : e}).` }];
  }
}

export function countIssues(issues: Issue[]): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const i of issues) i.level === "error" ? errors++ : warnings++;
  return { errors, warnings };
}

/** Errors first, then warnings; stable within a level. */
export function sortIssues(issues: Issue[]): Issue[] {
  return [...issues.filter((i) => i.level === "error"), ...issues.filter((i) => i.level === "warning")];
}

export interface JumpTarget {
  slug: string;
  exercise?: string;
}

/**
 * Where an issue lives: `chapters/<slug>/chapter.md` -> chapter, `chapters/<slug>/exercises/<ex>` -> exercise.
 * `knownSlugs` (the chapters in the tree) limits targets to ones the UI can open (orphans cannot be opened).
 */
export function jumpTarget(issue: Issue, knownSlugs: string[]): JumpTarget | null {
  const m = /^chapters\/([^/]+)(?:\/exercises\/([^/]+))?(?:\/.*)?$/.exec(issue.file ?? "");
  if (!m || !knownSlugs.includes(m[1])) return null;
  return m[2] ? { slug: m[1], exercise: m[2] } : { slug: m[1] };
}

export function badgeText(issues: Issue[]): string {
  const { errors, warnings } = countIssues(issues);
  if (!errors && !warnings) return "No issues";
  return [errors ? `${errors} error${errors === 1 ? "" : "s"}` : "", warnings ? `${warnings} warning${warnings === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
}
