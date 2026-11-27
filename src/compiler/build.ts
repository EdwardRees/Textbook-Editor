import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadChapter, loadConfig } from "./config.ts";
import { processChapter } from "./edition.ts";
import { loadExercise } from "./exercises.ts";
import { EDITIONS, type Edition, type Issue } from "./types.ts";

export interface BuildOptions {
  root: string;
  editions?: Edition[];
  /** run `mdbook build` after generating sources (default true) */
  mdbook?: boolean;
  mdbookPath?: string;
  /**
   * Wipe build/<edition> first (default true). With `clean: false` generated files are overwritten
   * in place (only when their content changed) and stale generated files are removed, so a running
   * `mdbook serve` keeps its watch directory.
   */
  clean?: boolean;
  log?: (line: string) => void;
}

export interface BuildResult {
  issues: Issue[];
  dirs: Partial<Record<Edition, string>>;
  ok: boolean;
}

function writeIfChanged(file: string, text: string) {
  try {
    if (fs.readFileSync(file, "utf8") === text) return;
  } catch {
    /* new file */
  }
  fs.writeFileSync(file, text);
}

/** Copies a directory, rewriting only files whose bytes changed and dropping files that no longer exist. */
function syncDir(from: string, to: string) {
  fs.mkdirSync(to, { recursive: true });
  const names = new Set<string>();
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    names.add(e.name);
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) syncDir(a, b);
    else {
      const buf = fs.readFileSync(a);
      let same = false;
      try {
        same = buf.equals(fs.readFileSync(b));
      } catch {
        /* missing */
      }
      if (!same) fs.writeFileSync(b, buf);
    }
  }
  for (const e of fs.readdirSync(to)) if (!names.has(e)) fs.rmSync(path.join(to, e), { recursive: true, force: true });
}

/** Static checks that don't need any output: missing chapters, broken refs, missing solutions. */
export function validate(root: string): Issue[] {
  const cfg = loadConfig(root);
  const issues: Issue[] = [];
  for (const slug of cfg.parts.flatMap((p) => p.chapters)) {
    const ch = loadChapter(root, slug);
    if (!ch) {
      issues.push({ level: "error", message: `chapter "${slug}" listed in book.yaml has no chapters/${slug}/chapter.md` });
      continue;
    }
    // dry-run student processing to collect reference errors
    issues.push(...processChapter(ch.source, "student", (r) => loadExercise(root, r), `chapters/${slug}/chapter.md`).issues);
    const exDir = path.join(ch.dir, "exercises");
    if (fs.existsSync(exDir)) {
      for (const d of fs.readdirSync(exDir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
        const rel = `chapters/${slug}/exercises/${d.name}`;
        const has = (f: string) => fs.existsSync(path.join(exDir, d.name, f));
        if (!has("prompt.md")) issues.push({ level: "error", file: rel, message: "missing prompt.md" });
        if (!has("solution.py")) issues.push({ level: "error", file: rel, message: "missing solution.py" });
        if (!has("starter.py")) issues.push({ level: "warning", file: rel, message: "missing starter.py" });
      }
    }
  }
  return issues;
}

export function build(opts: BuildOptions): BuildResult {
  const { root } = opts;
  const log = opts.log ?? (() => {});
  const editions = opts.editions ?? EDITIONS;
  const cfg = loadConfig(root);
  const issues = validate(root);
  const dirs: BuildResult["dirs"] = {};
  if (issues.some((i) => i.level === "error")) return { issues, dirs, ok: false };

  const tomlPath = path.join(root, "book.toml");
  if (!fs.existsSync(tomlPath)) {
    issues.push({ level: "error", message: "book.toml not found" });
    return { issues, dirs, ok: false };
  }

  for (const edition of editions) {
    const out = path.join(root, "build", edition);
    const clean = opts.clean !== false;
    // Default: wipe the whole edition so stale solutions can never linger.
    if (clean) fs.rmSync(out, { recursive: true, force: true });
    const src = path.join(out, "src");
    fs.mkdirSync(src, { recursive: true });
    fs.copyFileSync(tomlPath, path.join(out, "book.toml"));
    const snippets = path.join(root, "snippets");
    if (fs.existsSync(snippets)) syncDir(snippets, path.join(src, "snippets"));

    const generated = new Set<string>(["SUMMARY.md"]);
    const summary: string[] = ["# Summary", ""];
    for (const part of cfg.parts) {
      if (part.title) summary.push(`# ${part.title}`, "");
      for (const slug of part.chapters) {
        const ch = loadChapter(root, slug)!;
        const res = processChapter(ch.source, edition, (r) => loadExercise(root, r), `chapters/${slug}/chapter.md`);
        issues.push(...res.issues);
        writeIfChanged(path.join(src, `${slug}.md`), res.text);
        generated.add(`${slug}.md`);
        summary.push(`- [${ch.title}](${slug}.md)`);
      }
      summary.push("");
    }
    writeIfChanged(path.join(src, "SUMMARY.md"), summary.join("\n"));
    if (!clean) {
      // Remove stale generated files (renamed/removed chapters, anything else that is not ours).
      for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        if (e.name === "snippets" || generated.has(e.name)) continue;
        fs.rmSync(path.join(src, e.name), { recursive: true, force: true });
      }
    }
    dirs[edition] = out;
    log(`[${edition}] sources generated in ${path.relative(root, out)}`);

    if (opts.mdbook !== false) {
      const r = spawnSync(opts.mdbookPath ?? "mdbook", ["build"], { cwd: out, encoding: "utf8" });
      for (const l of `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n")) if (l.trim()) log(`[${edition}] ${l}`);
      if (r.error || r.status !== 0) {
        issues.push({ level: "error", message: `mdbook build failed for ${edition}${r.error ? ": " + r.error.message : ""}` });
      }
    }
  }
  return { issues, dirs, ok: !issues.some((i) => i.level === "error") };
}
