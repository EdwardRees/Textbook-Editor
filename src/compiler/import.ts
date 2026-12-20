// Import a standard mdBook project (src/SUMMARY.md + chapter files) into this editor's layout:
//   src/foo.md           ->  chapters/foo/chapter.md
//   src/01/README.md     ->  chapters/01/chapter.md       (a README in a folder is named after the folder)
//   src/01/casting.md    ->  chapters/01/casting.md       (nested SUMMARY entries become sections of their chapter)
// with order, parts and sections recorded in book.toml's [textbook] table.
// Non-destructive: src/ is left untouched and no existing chapter folder is overwritten.
import fs from "node:fs";
import path from "node:path";
// One implementation of book.toml editing and slug rules, shared with the desktop app.
import { serializeParts, slugify, uniqueSlug, type Part } from "../../app/src/lib/bookModel.ts";
import { RESERVED_SECTION_NAMES, loadConfig } from "./config.ts";
import { isExternalTarget, mapLinkTargets } from "./links.ts";

export interface SummaryEntry {
  /** part heading this entry sits under (undefined = before the first part / after a `---` separator) */
  partIndex: number;
  title: string;
  /** link target as written (undefined for draft chapters such as `[Title]()`) */
  href?: string;
  depth: number;
}

export interface SummaryParse {
  parts: { title?: string }[];
  entries: SummaryEntry[];
}

const LINK = /^(\s*)(?:[-*+]|\d+[.)])?\s*\[([^\]]*)\]\(\s*([^)]*?)\s*\)/;

/** Parses mdBook's SUMMARY.md: part headings, (nested) list items, prefix/suffix links, drafts, `---` separators. */
export function parseSummary(text: string): SummaryParse {
  const parts: { title?: string }[] = [];
  const entries: SummaryEntry[] = [];
  let sawContent = false;
  let current = -1; // index into parts; -1 = none yet
  const startPart = (title?: string) => { parts.push(title ? { title } : {}); current = parts.length - 1; };
  let pendingBreak = false;
  const indents: number[] = []; // indentation widths of the open nesting levels, to turn indentation into a depth
  for (const line of text.split(/\r?\n/)) {
    const h = line.match(/^#\s+(.+?)\s*#*\s*$/);
    if (h) {
      // the very first heading is the book's "Summary" title, not a part
      if (!sawContent && /^summary$/i.test(h[1].trim())) { sawContent = true; continue; }
      sawContent = true;
      startPart(h[1].trim());
      indents.length = 0;
      pendingBreak = false;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { if (current >= 0) pendingBreak = true; continue; }
    const m = line.match(LINK);
    if (!m) continue;
    sawContent = true;
    if (current < 0 || (pendingBreak && entries.some((e) => e.partIndex === current))) { startPart(); indents.length = 0; }
    pendingBreak = false;
    const href = m[3].replace(/^<|>$/g, "").trim();
    const width = m[1].replace(/\t/g, "    ").length;
    while (indents.length && width < indents[indents.length - 1]) indents.pop();
    if (!indents.length || width > indents[indents.length - 1]) indents.push(width);
    entries.push({ partIndex: current, title: m[2].trim(), href: href || undefined, depth: indents.length - 1 });
  }
  return { parts, entries };
}

export interface ImportFile {
  slug: string;
  /** set for a section: the file is chapters/<slug>/<section>.md */
  section?: string;
  title: string;
  /** source path relative to the project root; undefined = no file, write a title-only stub */
  from?: string;
}

export interface ImportPlan {
  parts: Part[];
  /** chapter slug -> section names, in SUMMARY order */
  sections: Record<string, string[]>;
  files: ImportFile[];
  warnings: string[];
}

export interface ImportOptions {
  /** ignore (and, when applying, move aside) chapters that already exist */
  replace?: boolean;
}

const isExternal = (h: string) => /^[a-z][a-z0-9+.-]*:/i.test(h);

function resolveHref(srcDir: string, href: string): string | null {
  let p = href.split("#")[0].split("?")[0];
  try { p = decodeURIComponent(p); } catch { /* keep as written */ }
  if (!p || !/\.md$/i.test(p)) return null;
  const abs = path.resolve(srcDir, p);
  if (abs !== srcDir && !abs.startsWith(srcDir + path.sep)) return null; // stay inside src/
  return abs;
}

/** True when the project has an mdBook src/SUMMARY.md and (unless `replace`) no chapters configured or present yet. */
export function needsImport(root: string, opts: ImportOptions = {}): boolean {
  if (!fs.existsSync(path.join(root, "src", "SUMMARY.md"))) return false;
  if (opts.replace) return true;
  if (fs.existsSync(path.join(root, "book.toml"))) {
    try {
      if (loadConfig(root).parts.some((p) => p.chapters.length)) return false;
    } catch { return false; }
  }
  const chapters = path.join(root, "chapters");
  return !(fs.existsSync(chapters) && fs.readdirSync(chapters).length);
}

const isReadme = (stem: string) => /^(readme|index)$/i.test(stem);

/** Chapter slug for a source file: `01/README.md` -> `01` (the folder name, kept as written); `intro.md` -> `intro`. */
function chapterSlugFor(srcDir: string, abs: string): string {
  const parts = path.relative(srcDir, abs).split(path.sep);
  const stem = parts[parts.length - 1].replace(/\.md$/i, "");
  if (parts.length > 1 && isReadme(stem)) {
    const dir = parts.slice(0, -1).join("-");
    if (/^[\w.-]+$/.test(dir)) return dir;
    return slugify(dir);
  }
  return slugify([...parts.slice(0, -1), stem].join("-"));
}

/**
 * Section file name for a page of a chapter. Pages beside the chapter file keep their stem (so `./casting.md` links keep
 * working); deeper pages are named after their path (`exercises/01/README.md` -> `exercises-01`).
 */
function sectionNameFor(srcDir: string, chapterDir: string, abs: string): string {
  let rel = path.relative(chapterDir, abs);
  if (rel.startsWith("..")) rel = path.relative(srcDir, abs);
  const parts = rel.split(path.sep);
  const stem = parts[parts.length - 1].replace(/\.md$/i, "");
  const segs = parts.length > 1 && isReadme(stem) ? parts.slice(0, -1) : [...parts.slice(0, -1), stem];
  const name = segs.join("-").replace(/[^\w.-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "");
  return name || "section";
}

interface ChapterAcc {
  entry: SummaryEntry;
  abs: string | null;
  children: SummaryEntry[];
}

export function planImport(root: string, opts: ImportOptions = {}): ImportPlan {
  const srcDir = path.join(root, "src");
  const summaryFile = path.join(srcDir, "SUMMARY.md");
  if (!fs.existsSync(summaryFile)) throw new Error(`No src/SUMMARY.md found in ${root}; this is not an mdBook project.`);
  const parsed = parseSummary(fs.readFileSync(summaryFile, "utf8"));
  const warnings: string[] = [];
  const chaptersDir = path.join(root, "chapters");
  const taken = new Set<string>(!opts.replace && fs.existsSync(chaptersDir) ? fs.readdirSync(chaptersDir) : []);
  const seen = new Set<string>();
  const drafts: string[] = [];

  /** Resolves a SUMMARY link to an existing source file, or null (with a warning unless it is a draft). */
  const resolve = (e: SummaryEntry): string | null => {
    if (!e.href) { drafts.push(e.title); return null; }
    if (isExternal(e.href)) { warnings.push(`Skipped external link "${e.title}" (${e.href}).`); return null; }
    const abs = resolveHref(srcDir, e.href);
    if (!abs) { warnings.push(`Skipped "${e.title}": ${e.href} is not a Markdown file inside src/.`); return null; }
    if (!fs.existsSync(abs)) { warnings.push(`Skipped "${e.title}": src/${e.href} does not exist.`); return null; }
    if (seen.has(abs)) { warnings.push(`Skipped duplicate entry for src/${e.href}.`); return null; }
    seen.add(abs);
    return abs;
  };

  // depth-0 entries are chapters; everything nested below one (at any depth) becomes one of its sections
  const chapters: ChapterAcc[] = [];
  for (const e of parsed.entries) {
    if (e.depth === 0 || !chapters.length || chapters[chapters.length - 1].entry.partIndex !== e.partIndex) {
      chapters.push({ entry: { ...e, depth: 0 }, abs: null, children: [] });
    } else chapters[chapters.length - 1].children.push(e);
  }

  const files: ImportFile[] = [];
  const parts: Part[] = parsed.parts.map((p) => ({ ...(p.title ? { title: p.title } : {}), chapters: [] as string[] }));
  const sections: Record<string, string[]> = {};
  let flattened = 0;
  for (const ch of chapters) {
    ch.abs = ch.entry.href ? resolve(ch.entry) : null;
    // resolve children first so a draft chapter is only kept (as a stub) when it has real content below it
    const kids = ch.children.map((c) => ({ c, abs: resolve(c) })).filter((k): k is { c: SummaryEntry; abs: string } => !!k.abs);
    if (!ch.abs && !kids.length) {
      if (!ch.entry.href) drafts.push(ch.entry.title);
      continue;
    }
    const slug = uniqueSlug(ch.abs ? chapterSlugFor(srcDir, ch.abs) : slugify(ch.entry.title), taken);
    taken.add(slug);
    files.push({ slug, title: ch.entry.title, from: ch.abs ? path.relative(root, ch.abs) : undefined });
    parts[ch.entry.partIndex].chapters.push(slug);
    if (!ch.abs) warnings.push(`"${ch.entry.title}" has no file in SUMMARY.md; created a title-only chapter for its sections.`);
    const chapterDir = path.dirname(ch.abs ?? kids[0].abs); // a title-only chapter uses its first page's folder
    const used = new Set<string>(RESERVED_SECTION_NAMES);
    for (const { c, abs } of kids) {
      let name = sectionNameFor(srcDir, chapterDir, abs);
      if (RESERVED_SECTION_NAMES.includes(name.toLowerCase())) name += "-page";
      name = uniqueSlug(name, used);
      used.add(name);
      if (c.depth > 1) flattened++;
      files.push({ slug, section: name, title: c.title, from: path.relative(root, abs) });
      (sections[slug] ??= []).push(name);
    }
  }
  if (flattened) warnings.push(`${flattened} entr${flattened === 1 ? "y" : "ies"} nested more than one level below a chapter were flattened into that chapter's section list.`);
  if (drafts.length) {
    const shown = drafts.slice(0, 5).map((d) => `"${d}"`).join(", ");
    warnings.push(`Skipped ${drafts.length} draft entr${drafts.length === 1 ? "y" : "ies"} with no file yet (${shown}${drafts.length > 5 ? ", ..." : ""}).`);
  }
  return { parts: parts.filter((p) => p.chapters.length), sections, files, warnings };
}

/**
 * Pages move when they are imported (nested pages become sections beside their chapter), so relative links written for
 * the old location are re-pointed: each link is resolved against the page's old place in src/, mapped to the imported
 * page's new place, and rewritten relative to the new one. Links that are unchanged, external or not to an imported
 * page are left exactly as written.
 */
export function rewriteLinks(text: string, oldAbs: string, newRel: string, newRelByOldAbs: Map<string, string>): string {
  return mapLinkTargets(text, (target) => {
    if (isExternalTarget(target) || target.startsWith("#") || target.startsWith("/")) return target;
    const m = target.match(/^([^#?]*)([#?].*)?$/)!;
    const [pathPart, tail = ""] = [m[1], m[2]];
    if (!pathPart) return target;
    const base = path.resolve(path.dirname(oldAbs), pathPart);
    const isDir = /\/$/.test(pathPart) || !/\.[A-Za-z0-9]+$/.test(path.basename(pathPart));
    const hit = newRelByOldAbs.get(isDir ? path.join(base, "README.md") : base);
    if (!hit) return target;
    let rel = path.posix.relative(path.posix.dirname(newRel), hit);
    if (path.posix.normalize(pathPart) === rel) return target; // already right
    if (pathPart.startsWith("./") && !rel.startsWith(".")) rel = `./${rel}`;
    return rel + tail;
  });
}

/** Copies the chapters and updates book.toml's [textbook] table. Returns the plan that was applied. */
export function applyImport(root: string, opts: ImportOptions = {}): ImportPlan {
  const plan = planImport(root, opts);
  if (!plan.files.some((f) => !f.section)) throw new Error("No chapters found in src/SUMMARY.md.");
  const chaptersDir = path.join(root, "chapters");
  if (opts.replace && fs.existsSync(chaptersDir)) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    fs.renameSync(chaptersDir, path.join(root, `chapters.bak-${stamp}`));
  }
  // where every imported page ends up inside the built src/ (chapter = <slug>/README.md, section = <slug>/<name>.md)
  const builtPath = (f: ImportFile) => `${f.slug}/${f.section ? `${f.section}.md` : "README.md"}`;
  const newRelByOldAbs = new Map<string, string>();
  for (const f of plan.files) if (f.from) newRelByOldAbs.set(path.resolve(root, f.from), builtPath(f));
  for (const f of plan.files) {
    const raw = f.from ? fs.readFileSync(path.join(root, f.from), "utf8") : "";
    const source = f.from ? rewriteLinks(raw, path.resolve(root, f.from), builtPath(f), newRelByOldAbs) : raw;
    // Titles come from the first `# Heading`; keep the SUMMARY title when the file has none.
    const text = /^#[ \t]+\S/m.test(source) ? source : `# ${f.title}\n\n${source}`;
    const dir = path.join(chaptersDir, f.slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, f.section ? `${f.section}.md` : "chapter.md"), text);
  }
  const tomlPath = path.join(root, "book.toml");
  const original = fs.existsSync(tomlPath) ? fs.readFileSync(tomlPath, "utf8") : `[book]\ntitle = ${JSON.stringify(path.basename(root))}\n`;
  fs.writeFileSync(tomlPath, serializeParts(original, plan.parts, plan.sections));
  return plan;
}
