// Import a standard mdBook project (src/SUMMARY.md + chapter files) into this editor's layout:
//   src/foo.md  ->  chapters/foo/chapter.md, with the order/parts recorded in book.toml's [textbook] table.
// Non-destructive: src/ is left untouched and no existing chapter folder is overwritten.
import fs from "node:fs";
import path from "node:path";
// One implementation of book.toml editing and slug rules, shared with the desktop app.
import { serializeParts, slugify, uniqueSlug, type Part } from "../../app/src/lib/bookModel.ts";
import { loadConfig } from "./config.ts";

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
  for (const line of text.split(/\r?\n/)) {
    const h = line.match(/^#\s+(.+?)\s*#*\s*$/);
    if (h) {
      // the very first heading is the book's "Summary" title, not a part
      if (!sawContent && /^summary$/i.test(h[1].trim())) { sawContent = true; continue; }
      sawContent = true;
      startPart(h[1].trim());
      pendingBreak = false;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { if (current >= 0) pendingBreak = true; continue; }
    const m = line.match(LINK);
    if (!m) continue;
    sawContent = true;
    if (current < 0 || (pendingBreak && entries.some((e) => e.partIndex === current))) startPart();
    pendingBreak = false;
    let href = m[3].replace(/^<|>$/g, "").trim();
    entries.push({ partIndex: current, title: m[2].trim(), href: href || undefined, depth: Math.floor(m[1].replace(/\t/g, "    ").length / 2) });
  }
  return { parts, entries };
}

export interface ImportFile {
  slug: string;
  title: string;
  from: string; // path relative to the project root
}

export interface ImportPlan {
  parts: Part[];
  files: ImportFile[];
  warnings: string[];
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

/** True when the project has an mdBook src/SUMMARY.md and no chapters configured or present yet. */
export function needsImport(root: string): boolean {
  if (!fs.existsSync(path.join(root, "src", "SUMMARY.md"))) return false;
  if (fs.existsSync(path.join(root, "book.toml"))) {
    try {
      if (loadConfig(root).parts.some((p) => p.chapters.length)) return false;
    } catch { return false; }
  }
  const chapters = path.join(root, "chapters");
  return !(fs.existsSync(chapters) && fs.readdirSync(chapters).length);
}

export function planImport(root: string): ImportPlan {
  const srcDir = path.join(root, "src");
  const summaryFile = path.join(srcDir, "SUMMARY.md");
  if (!fs.existsSync(summaryFile)) throw new Error(`No src/SUMMARY.md found in ${root}; this is not an mdBook project.`);
  const parsed = parseSummary(fs.readFileSync(summaryFile, "utf8"));
  const warnings: string[] = [];
  const taken = new Set<string>(fs.existsSync(path.join(root, "chapters")) ? fs.readdirSync(path.join(root, "chapters")) : []);
  const seen = new Set<string>();
  const files: ImportFile[] = [];
  const parts: Part[] = parsed.parts.map((p) => ({ ...(p.title ? { title: p.title } : {}), chapters: [] as string[] }));
  let nested = 0;
  for (const e of parsed.entries) {
    if (!e.href) { warnings.push(`Skipped draft chapter "${e.title}" (no file).`); continue; }
    if (isExternal(e.href)) { warnings.push(`Skipped external link "${e.title}" (${e.href}).`); continue; }
    const abs = resolveHref(srcDir, e.href);
    if (!abs) { warnings.push(`Skipped "${e.title}": ${e.href} is not a Markdown file inside src/.`); continue; }
    if (!fs.existsSync(abs)) { warnings.push(`Skipped "${e.title}": src/${e.href} does not exist.`); continue; }
    if (seen.has(abs)) { warnings.push(`Skipped duplicate entry for src/${e.href}.`); continue; }
    seen.add(abs);
    if (e.depth > 0) nested++;
    const rel = path.relative(srcDir, abs).replace(/\.md$/i, "");
    const slug = uniqueSlug(slugify(rel.split(path.sep).join("-")), taken);
    taken.add(slug);
    files.push({ slug, title: e.title, from: path.relative(root, abs) });
    parts[e.partIndex].chapters.push(slug);
  }
  if (nested) warnings.push(`${nested} nested sub-chapter(s) were flattened: this editor lists chapters in one level per part.`);
  const kept = parts.filter((p) => p.chapters.length);
  return { parts: kept, files, warnings };
}

/** Copies the chapters and updates book.toml's [textbook] table. Returns the plan that was applied. */
export function applyImport(root: string): ImportPlan {
  const plan = planImport(root);
  if (!plan.files.length) throw new Error("No chapters found in src/SUMMARY.md.");
  for (const f of plan.files) {
    const source = fs.readFileSync(path.join(root, f.from), "utf8");
    // Chapter titles come from the first `# Heading`; keep the SUMMARY title when the file has none.
    const text = /^#[ \t]+\S/m.test(source) ? source : `# ${f.title}\n\n${source}`;
    const dir = path.join(root, "chapters", f.slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "chapter.md"), text);
  }
  const tomlPath = path.join(root, "book.toml");
  const original = fs.existsSync(tomlPath) ? fs.readFileSync(tomlPath, "utf8") : `[book]\ntitle = ${JSON.stringify(path.basename(root))}\n`;
  fs.writeFileSync(tomlPath, serializeParts(original, plan.parts));
  return plan;
}
