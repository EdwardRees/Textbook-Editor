import fs from "node:fs";
import path from "node:path";
import { loadChapter, loadConfig } from "./config.ts";
import { resolveExerciseDir } from "./exercises.ts";
import type { Issue } from "./types.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(html|js|json|md|txt)$/.test(e.name)) out.push(p);
  }
  return out;
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/\\n|\\t|\\r/g, "").replace(/\\"/g, '"').replace(/\\\//g, "/")
    .replace(/\s+/g, "");

/** Scans build/student for solution code, instructor remnants and user markers. */
export function leakCheck(root: string): Issue[] {
  const dir = path.join(root, "build", "student");
  if (!fs.existsSync(dir)) return [{ level: "error", message: "build/student not found; run build first" }];
  const cfg = loadConfig(root);

  // Solution fingerprints: lines of each solution that are not in its starter.
  const needles: { label: string; text: string }[] = [];
  for (const slug of cfg.parts.flatMap((p) => p.chapters)) {
    const exRoot = path.join(root, "chapters", slug, "exercises");
    if (!fs.existsSync(exRoot)) continue;
    for (const ex of fs.readdirSync(exRoot)) {
      const sol = path.join(exRoot, ex, "solution.py");
      if (!fs.existsSync(sol)) continue;
      const starter = path.join(exRoot, ex, "starter.py");
      const starterLines = new Set(
        (fs.existsSync(starter) ? fs.readFileSync(starter, "utf8") : "").split("\n").map((l) => l.trim()),
      );
      for (const l of fs.readFileSync(sol, "utf8").split("\n").map((l) => l.trim())) {
        const n = decode(l);
        if (n.length >= 10 && !starterLines.has(l)) needles.push({ label: `${slug}/${ex}/solution.py`, text: n });
      }
    }
  }
  const markers = ["Instructor note", ":::instructor", ...cfg.leakMarkers];

  const issues: Issue[] = [];
  for (const f of walk(dir)) {
    const raw = fs.readFileSync(f, "utf8");
    const hay = decode(raw);
    const rel = path.relative(root, f);
    const seen = new Set<string>();
    for (const n of needles) {
      if (hay.includes(n.text) && !seen.has(n.label)) {
        seen.add(n.label);
        issues.push({ level: "error", file: rel, message: `contains solution code from ${n.label}` });
      }
    }
    for (const m of markers) {
      if (raw.includes(m) || hay.includes(decode(m))) issues.push({ level: "error", file: rel, message: `contains marker "${m}"` });
    }
  }
  return issues;
}
