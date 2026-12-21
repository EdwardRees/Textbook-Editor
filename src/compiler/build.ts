import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isValidSectionPath, loadChapter, loadConfig, loadSection, stripTextbook } from "./config.ts";
import { processChapter } from "./edition.ts";
import { loadExercise } from "./exercises.ts";
import { fixReadmeLinks } from "./links.ts";
import { missingParents, nestedUnderExercises, renderSummary, sectionKey, sectionLeaf, separatedChildren } from "../../app/src/lib/bookModel.ts";
import { EDITIONS, type Edition, type Issue } from "./types.ts";

export interface BuildOptions {
  root: string;
  editions?: Edition[];
  /** run `mdbook build` after generating sources (default true) */
  mdbook?: boolean;
  mdbookPath?: string;
  /**
   * Wipe build/<edition> first (default true; a top-level `.git` is kept). With `clean: false` generated files are overwritten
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

/** Deletes files under `dir` that are not in `keep` (slash-separated paths relative to `dir`), then folders left empty. */
function prune(dir: string, rel: string, keep: Set<string>) {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    const full = path.join(dir, r);
    if (e.isDirectory()) {
      prune(dir, r, keep);
      if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
    } else if (!keep.has(r)) fs.rmSync(full, { force: true });
  }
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

/** Folders of reusable code that chapters pull in with mdBook's `{{#include ...}}`. `code/` is the main one. */
export const CODE_DIRS = ["code", "snippets"];

/**
 * Project file an `{{#include <href>}}` points at, when it targets a code folder; null for anything else.
 * `outRel` is where the including page ends up inside build/<edition>/ (e.g. `src/01/casting.md`), because includes are
 * relative to that page. The code folders are copied to build/<edition>/<dir> and build/<edition>/src/<dir>, so
 * `../code/x.py` (flat chapter), `../../code/x.py` (chapter in a folder) and `code/x.py` all resolve.
 */
export function includeTarget(root: string, href: string, outRel: string): string | null {
  const file = href.split(":")[0].trim();
  if (!file) return null;
  const abs = path.posix.normalize(path.posix.join(path.posix.dirname(outRel), file));
  if (abs.startsWith("..")) return null;
  const rel = abs.startsWith("src/") ? abs.slice(4) : abs;
  const [dir, ...rest] = rel.split("/");
  if (!CODE_DIRS.includes(dir) || !rest.length) return null;
  return path.join(root, dir, ...rest);
}

/**
 * Where a chapter or section page is written inside build/<edition>/. Every chapter is a folder: the chapter text is
 * src/<slug>/README.md and its sections sit beside it. That mirrors the usual mdBook layout, so links such as
 * `./casting.md`, `../other-chapter/README.md` and includes such as `../../code/x.py` keep working.
 */
export function outRelPath(slug: string, section: string | null): string {
  return `src/${slug}/${section ? `${section}.md` : "README.md"}`;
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
    if (seenSlugs.has(slug)) issues.push({ level: "error", message: `chapter "${slug}" is listed more than once in book.toml` });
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
    if (!seenSlugs.has(d)) issues.push({ level: "warning", file: `chapters/${d}`, message: `chapter folder "${d}" is not listed in book.toml` });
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
    const sections = cfg.sections[slug] ?? [];
    if (!ch && !cfg.drafts[slug]) {
      issues.push({ level: "error", file: `chapters/${slug}`, message: `chapter "${slug}" listed in book.toml has no chapters/${slug}/chapter.md` });
      continue;
    }
    if (CODE_DIRS.includes(slug)) {
      issues.push({ level: "error", file: `chapters/${slug}`, message: `chapter name "${slug}" is reserved (it would collide with the ${slug}/ folder in the build); rename the folder` });
    }
    // dry-run student processing to collect reference errors; ambiguous prefixes are errors when actually used
    const checkPage = (file: string, source: string, outRel: string) => {
      const ambiguous: string[] = [];
      const res = processChapter(
        source,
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
      for (const m of source.matchAll(/\{\{#(?:include|rustdoc_include|playground)\s+([^}\s]+)\s*\}\}/g)) {
        const target = includeTarget(root, m[1], outRel);
        if (target && !fs.existsSync(target)) {
          issues.push({ level: "warning", file, message: `{{#include ${m[1]}}} points to ${path.relative(root, target)}, which does not exist` });
        }
      }
    };
    if (ch) checkPage(`chapters/${slug}/chapter.md`, ch.source, outRelPath(slug, null)); // else: an outline-only draft

    // sections: chapters/<slug>/<name>.md, listed in order under [textbook.sections]
    const seenSections = new Set<string>();
    for (const name of sections) {
      const rel = `chapters/${slug}/${name}.md`;
      if (nestedUnderExercises(name)) {
        issues.push({ level: "error", file: `chapters/${slug}`, message: `section "${name}" of chapter "${slug}" is not allowed: nothing can be nested under a top-level "exercises" section, because chapters/${slug}/exercises/ is the chapter's exercises folder (rename the parent section)` });
        continue;
      }
      if (!isValidSectionPath(name)) {
        issues.push({ level: "error", file: `chapters/${slug}`, message: `section name "${name}" of chapter "${slug}" is not allowed (use plain file names, nested with "/", not chapter/readme/index/summary)` });
        continue;
      }
      if (seenSections.has(name)) {
        issues.push({ level: "error", file: rel, message: `section "${name}" is listed more than once for chapter "${slug}"` });
        continue;
      }
      seenSections.add(name);
      const sec = loadSection(root, slug, name);
      if (!sec && cfg.drafts[sectionKey(slug, name)]) continue; // outline-only draft
      if (!sec) {
        issues.push({ level: "error", file: rel, message: `section "${name}" listed for chapter "${slug}" has no ${rel}` });
        continue;
      }
      checkPage(rel, sec.source, outRelPath(slug, name));
    }
    const validSections = sections.filter(isValidSectionPath);
    for (const { name, parent } of missingParents(validSections)) {
      issues.push({ level: "error", file: `chapters/${slug}/${name}.md`, message: `section "${name}" of chapter "${slug}" needs its parent "${parent}" listed before it` });
    }
    for (const { name, parent } of separatedChildren(validSections)) {
      issues.push({ level: "error", file: `chapters/${slug}/${name}.md`, message: `section "${name}" of chapter "${slug}" must directly follow its parent "${parent}" (a parent is directly followed by all its nested sections)` });
    }
    const walk = (rel: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(path.join(chaptersDir, slug, rel), { withFileTypes: true });
      } catch { return; /* unreadable chapter folder: reported elsewhere */ }
      for (const f of entries) {
        const relName = rel ? `${rel}/${f.name}` : f.name;
        if (f.isDirectory()) {
          if (!f.name.startsWith(".") && !(rel === "" && f.name === "exercises")) walk(relName);
        } else if (f.isFile() && /\.md$/i.test(f.name) && relName !== "chapter.md") {
          if (!seenSections.has(relName.replace(/\.md$/i, ""))) {
            issues.push({ level: "warning", file: `chapters/${slug}/${relName}`, message: `${relName} in chapter "${slug}" is not listed under [textbook.sections] in book.toml, so it is not built` });
          }
        }
      }
    };
    walk("");
    const exDir = path.join(chaptersDir, slug, "exercises");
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
  for (const slug of Object.keys(cfg.sections)) {
    if (!seenSlugs.has(slug)) issues.push({ level: "warning", message: `[textbook.sections] has an entry for "${slug}", which is not a listed chapter` });
  }
  return issues;
}

/**
 * Empties `dir` except a top-level `.git` (directory or worktree/submodule file), so a clean build never
 * destroys a repository the user keeps in build/<edition>. Anything that is not a real directory is removed.
 */
function wipeKeepingGit(dir: string) {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dir);
  } catch {
    return; // missing
  }
  if (!st.isDirectory()) {
    fs.rmSync(dir, { recursive: true, force: true });
    return;
  }
  for (const e of fs.readdirSync(dir)) {
    if (e !== ".git") fs.rmSync(path.join(dir, e), { recursive: true, force: true });
  }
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
    // Default: wipe the whole edition so stale solutions can never linger (a nested repo's .git is kept).
    if (clean) wipeKeepingGit(out);
    const src = path.join(out, "src");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(out, "book.toml"), stripTextbook(fs.readFileSync(tomlPath, "utf8")));
    for (const dir of CODE_DIRS) {
      const from = path.join(root, dir);
      if (fs.existsSync(from)) {
        syncDir(from, path.join(src, dir)); // {{#include code/x.py}}
        syncDir(from, path.join(out, dir)); // {{#include ../code/x.py}}
      } else if (!clean) {
        for (const stale of [path.join(out, dir), path.join(src, dir)]) fs.rmSync(stale, { recursive: true, force: true }); // folder was removed
      }
    }

    const generated = new Set<string>(["SUMMARY.md"]); // top-level names in src/ that belong to the build (one folder per chapter)
    const built = new Set<string>(); // chapters already written (a chapter listed twice is only built once)
    const titleOf = new Map<string, string>(); // chapter slug or "<slug>/<section>" -> title
    const draftKeys = new Set<string>(); // listed entries that have no file yet (outline-only)
    const render = (source: string, file: string) => {
      const res = processChapter(source, edition, (r) => loadExercise(root, r), file);
      return { ...res, text: fixReadmeLinks(res.text) };
    };
    for (const part of cfg.parts) {
      for (const slug of part.chapters) {
        if (built.has(slug)) continue; // listed twice (validate reports it)
        built.add(slug);
        const ch = loadChapter(root, slug);
        const sections = cfg.sections[slug] ?? [];
        const dir = path.join(src, slug);
        const files = new Set<string>(); // every path written under dir, relative and slash-separated
        const seen = new Set<string>(); // section names already handled (a name listed twice is built once)
        if (ch) {
          fs.mkdirSync(dir, { recursive: true });
          const res = render(ch.source, `chapters/${slug}/chapter.md`);
          issues.push(...res.issues);
          writeIfChanged(path.join(dir, "README.md"), res.text);
          files.add("README.md");
          titleOf.set(slug, ch.title);
        } else {
          draftKeys.add(slug);
          titleOf.set(slug, cfg.drafts[slug] ?? slug);
        }
        for (const name of sections) {
          if (seen.has(name)) continue;
          seen.add(name);
          const key = sectionKey(slug, name);
          const sec = loadSection(root, slug, name);
          if (!sec) {
            draftKeys.add(key); // validate guarantees a draft entry exists for a missing file
            titleOf.set(key, cfg.drafts[key] ?? sectionLeaf(name));
            continue;
          }
          const target = path.join(dir, `${name}.md`);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          const sres = render(sec.source, `chapters/${slug}/${name}.md`);
          issues.push(...sres.issues);
          writeIfChanged(target, sres.text);
          files.add(`${name}.md`);
          titleOf.set(key, sec.title);
        }
        generated.add(slug);
        if (fs.existsSync(dir)) prune(dir, "", files);
      }
    }
    const summary = renderSummary(cfg.parts, cfg.sections, { title: (k) => titleOf.get(k) ?? k, isDraft: (k) => draftKeys.has(k) });
    writeIfChanged(path.join(src, "SUMMARY.md"), summary);
    if (!clean) {
      // Remove stale generated files (renamed/removed chapters, anything else that is not ours).
      for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        if (CODE_DIRS.includes(e.name) || generated.has(e.name)) continue;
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
