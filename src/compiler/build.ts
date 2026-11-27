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

/** Chapter folders whose name matches an `{{exercise <prefix>/...}}` prefix (same rule as resolveExerciseDir). */
export function prefixMatches(dirs: string[], prefix: string): string[] {
  return dirs.filter((d) => d === prefix || d.startsWith(prefix + "-"));
}

/** Static checks that don't need any output: missing chapters, broken refs, missing solutions, orphans, duplicates. */
export function validate(root: string): Issue[] {
  const cfg = loadConfig(root);
  const issues: Issue[] = [];
  const listed = cfg.parts.flatMap((p) => p.chapters);

  // chapters listed more than once
  const seenSlugs = new Set<string>();
  for (const slug of listed) {
    if (seenSlugs.has(slug)) issues.push({ level: "error", message: `chapter "${slug}" is listed more than once in book.yaml` });
    seenSlugs.add(slug);
  }

  // folders on disk (with or without chapter.md)
  const chaptersDir = path.join(root, "chapters");
  let onDisk: string[] = [];
  try {
    onDisk = fs.readdirSync(chaptersDir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name);
  } catch {
    /* no chapters dir: every listed chapter is reported missing below */
  }
  for (const d of onDisk) {
    if (!seenSlugs.has(d)) issues.push({ level: "warning", file: `chapters/${d}`, message: `chapter folder "${d}" is not listed in book.yaml` });
  }

  // chapter prefixes shared by several folders make `{{exercise chNN/exN}}` ambiguous
  const byPrefix = new Map<string, string[]>();
  for (const d of onDisk) {
    const i = d.indexOf("-");
    const p = i > 0 ? d.slice(0, i) : d;
    byPrefix.set(p, [...(byPrefix.get(p) ?? []), d]);
  }
  for (const [p, dirs] of byPrefix) {
    if (dirs.length > 1) issues.push({ level: "warning", message: `chapters ${dirs.join(", ")} share the prefix "${p}", so {{exercise ${p}/exN}} is ambiguous` });
  }

  for (const slug of [...seenSlugs]) {
    const ch = loadChapter(root, slug);
    if (!ch) {
      issues.push({ level: "error", file: `chapters/${slug}`, message: `chapter "${slug}" listed in book.yaml has no chapters/${slug}/chapter.md` });
      continue;
    }
    // dry-run student processing to collect reference errors; ambiguous prefixes are errors when actually used
    const file = `chapters/${slug}/chapter.md`;
    const ambiguous: string[] = [];
    const res = processChapter(
      ch.source,
      "student",
      (r) => {
        const prefix = r.split("/")[0];
        if (prefix && prefixMatches(onDisk, prefix).length > 1 && !ambiguous.includes(r)) ambiguous.push(r);
        return loadExercise(root, r);
      },
      file,
    );
    issues.push(...res.issues);
    for (const r of ambiguous) {
      issues.push({ level: "error", file, message: `exercise reference "${r}" is ambiguous: ${prefixMatches(onDisk, r.split("/")[0]).join(", ")} all match` });
    }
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
        if (generated.has(`${slug}.md`)) continue; // listed twice (validate reports it)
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
