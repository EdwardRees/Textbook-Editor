// Pure logic for editing book.toml (mdBook's config, plus our own [textbook] table): no DOM, no Tauri.
// Unit-tested via node:test.
import { parse, stringify } from "smol-toml";

export interface Part {
  title?: string;
  chapters: string[];
}

export interface ChapterRef {
  part: number;
  index: number;
}

type Table = Record<string, any>;

function parseDoc(text: string): Table {
  return parse(text) as Table;
}

function textbookOf(doc: Table): Table {
  const t = doc.textbook;
  return t && typeof t === "object" && !Array.isArray(t) ? t : {};
}

export function parseParts(text: string): Part[] {
  const tb = textbookOf(parseDoc(text));
  if (Array.isArray(tb.parts)) {
    return tb.parts.map((p: any) => ({
      ...(p?.title ? { title: String(p.title) } : {}),
      chapters: (p?.chapters ?? []).map(String),
    }));
  }
  return [{ chapters: (tb.chapters ?? []).map(String) }];
}

/** chapter slug -> ordered section names (files chapters/<slug>/<name>.md). Chapters without sections are absent. */
export type Sections = Record<string, string[]>;

export function parseSections(text: string): Sections {
  const raw = textbookOf(parseDoc(text)).sections;
  const out: Sections = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [slug, list] of Object.entries(raw)) if (Array.isArray(list) && list.length) out[slug] = list.map(String);
  }
  return out;
}

/**
 * Outline-only entries ("drafts", mdBook's `[Title]()`): chapters and sections that are planned but have no file yet.
 * Keyed by the chapter slug (`"boolean-algebra"`) or `"<slug>/<section>"`; the value is the title shown in the outline.
 * An entry only counts as a draft while its file does not exist, so a stale entry is harmless.
 */
export type Drafts = Record<string, string>;

export function parseDrafts(text: string): Drafts {
  const raw = textbookOf(parseDoc(text)).drafts;
  const out: Drafts = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) if (typeof v === "string" && v.trim()) out[k] = v;
  }
  return out;
}

export const sectionKey = (slug: string, name: string) => `${slug}/${name}`;

/** The book title is mdBook's own `[book] title`. */
export function parseTitle(text: string): string {
  const book = parseDoc(text).book;
  return String(book?.title ?? "Untitled Book");
}

/** Table name of a `[a.b]` / `[[a.b]]` header line, or null if the line is not a table header. */
function headerTable(line: string): string | null {
  const m = line.match(/^\s*\[\[?\s*([^\[\]]+?)\s*\]\]?\s*(#.*)?$/);
  return m ? m[1] : null;
}

const isTextbookHeader = (name: string) => /^["']?textbook["']?(\s*\.|$)/.test(name);

/**
 * Replace every `[textbook]`, `[textbook.*]` and `[[textbook.*]]` section of `originalText` with a freshly generated
 * one (or drop it if `textbook` is empty). Everything else, including mdBook's own tables and all comments outside
 * the textbook sections, is kept byte for byte.
 */
function replaceTextbook(originalText: string, textbook: Table): string {
  const kept: string[] = [];
  let skipping = false;
  for (const line of originalText.split("\n")) {
    const name = headerTable(line);
    if (name !== null) skipping = isTextbookHeader(name);
    if (!skipping) kept.push(line);
  }
  const base = kept.join("\n").replace(/\s+$/, "");
  if (!Object.keys(textbook).length) return base ? base + "\n" : "";
  const section = stringify({ textbook }).trim();
  return base ? `${base}\n\n${section}\n` : `${section}\n`;
}

/**
 * Write `parts` back into the original book.toml text, preserving everything outside the `[textbook]` tables.
 * A flat `chapters = [...]` stays flat as long as it is a single untitled part.
 * `sections` replaces `[textbook.sections]` when given (empty lists are dropped); when omitted the table is kept as is.
 * `drafts` does the same for `[textbook.drafts]`.
 */
export function serializeParts(originalText: string, parts: Part[], sections?: Sections, drafts?: Drafts): string {
  const tb = { ...textbookOf(parseDoc(originalText)) };
  const hadParts = Array.isArray(tb.parts);
  delete tb.parts;
  delete tb.chapters;
  if (!hadParts && parts.length === 1 && !parts[0].title) {
    tb.chapters = [...parts[0].chapters];
  } else {
    tb.parts = parts.map((p) => (p.title ? { title: p.title, chapters: [...p.chapters] } : { chapters: [...p.chapters] }));
  }
  if (sections) {
    const kept = Object.fromEntries(Object.entries(sections).filter(([, list]) => list.length).map(([k, list]) => [k, [...list]]));
    if (Object.keys(kept).length) tb.sections = kept;
    else delete tb.sections;
  }
  if (drafts) {
    const kept = Object.fromEntries(Object.entries(drafts).filter(([, t]) => t.trim()));
    if (Object.keys(kept).length) tb.drafts = kept;
    else delete tb.drafts;
  }
  return replaceTextbook(originalText, tb);
}

const clone = (parts: Part[]): Part[] => parts.map((p) => ({ ...p, chapters: [...p.chapters] }));

/**
 * Move a chapter. `to.index` is the insertion position in the destination
 * list as it is *before* removal (i.e. "drop before the item currently at this
 * index"); same-list moves are adjusted for the removal.
 */
export function moveChapter(parts: Part[], from: ChapterRef, to: ChapterRef): Part[] {
  const out = clone(parts);
  const src = out[from.part]?.chapters;
  const dst = out[to.part]?.chapters;
  if (!src || !dst || from.index < 0 || from.index >= src.length) return parts;
  const [slug] = src.splice(from.index, 1);
  let at = to.index;
  if (from.part === to.part && from.index < at) at -= 1;
  at = Math.max(0, Math.min(at, dst.length));
  dst.splice(at, 0, slug);
  return out;
}

/** Move a part; `to` is the insertion position before removal. */
export function movePart(parts: Part[], from: number, to: number): Part[] {
  if (from < 0 || from >= parts.length) return parts;
  const out = clone(parts);
  const [p] = out.splice(from, 1);
  let at = to;
  if (from < at) at -= 1;
  at = Math.max(0, Math.min(at, out.length));
  out.splice(at, 0, p);
  return out;
}

export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "chapter"
  );
}

export function uniqueSlug(base: string, taken: Iterable<string>): string {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  let n = 2;
  while (set.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export function addChapter(parts: Part[], slug: string, partIndex = parts.length - 1): Part[] {
  const out = clone(parts.length ? parts : [{ chapters: [] }]);
  const i = Math.max(0, Math.min(partIndex, out.length - 1));
  out[i].chapters.push(slug);
  return out;
}

export function allSlugs(parts: Part[]): string[] {
  return parts.flatMap((p) => p.chapters);
}

export function extractTitle(markdown: string, fallback: string): string {
  const m = markdown.match(/^#[ \t]+(.+)$/m);
  return m ? m[1].trim() : fallback;
}

export function newChapterMarkdown(title: string): string {
  return `# ${title}\n\n`;
}

export function parseLeakMarkers(text: string): string[] {
  try {
    const lm = textbookOf(parseDoc(text)).leak_markers;
    return Array.isArray(lm) ? lm.map(String) : [];
  } catch {
    return [];
  }
}

/** Replaces `textbook.leak_markers` in book.toml text, preserving everything else. Empty list removes the key. */
export function setLeakMarkers(originalText: string, markers: string[]): string {
  const tb = { ...textbookOf(parseDoc(originalText)) };
  const list = markers.map((m) => m.trim()).filter(Boolean);
  if (list.length) tb.leak_markers = list;
  else delete tb.leak_markers;
  return replaceTextbook(originalText, tb);
}

// ---- sections ------------------------------------------------------------------------------------
export const RESERVED_SECTION_NAMES = ["chapter", "readme", "index", "summary"];

/** Same rule as the compiler: a plain file stem, not one the build uses for the chapter itself. */
export function isValidSectionName(name: string): boolean {
  return /^[A-Za-z0-9][\w.-]*$/.test(name) && !/\.md$/i.test(name) && !RESERVED_SECTION_NAMES.includes(name.toLowerCase());
}

export const sectionDepth = (name: string): number => name.split("/").length - 1;

/** Last segment of a section path: "a/b/c" -> "c". */
export const sectionLeaf = (name: string): string => name.slice(name.lastIndexOf("/") + 1);

export const sectionParent = (name: string): string | null => {
  const i = name.lastIndexOf("/");
  return i < 0 ? null : name.slice(0, i);
};

/**
 * True for a path nested under a top-level section named `exercises` (any case): its files would land in
 * chapters/<slug>/exercises/, the chapter's exercises folder. A flat top-level `exercises` page is fine.
 */
export function nestedUnderExercises(name: string): boolean {
  return /^exercises\//i.test(name);
}

/** A section name is a slash path; every segment follows the single-segment rule, and nothing nests under `exercises`. */
export function isValidSectionPath(name: string): boolean {
  return name.split("/").every(isValidSectionName) && !nestedUnderExercises(name);
}

/** [start, end) of `list[index]` plus the contiguous run of its descendants right after it. */
export function sectionSubtree(list: string[], index: number): [number, number] {
  const prefix = list[index] + "/";
  let end = index + 1;
  while (end < list.length && list[end].startsWith(prefix)) end++;
  return [index, end];
}

/** Sections whose parent path is not listed before them. */
export function missingParents(list: string[]): { name: string; parent: string }[] {
  const out: { name: string; parent: string }[] = [];
  list.forEach((name, i) => {
    const parent = sectionParent(name);
    if (parent !== null && !list.slice(0, i).includes(parent)) out.push({ name, parent });
  });
  return out;
}

/**
 * Sections whose parent is listed before them but not directly above their run: a parent must be directly followed by
 * its descendants (the tree, the build and moves all rely on a parent's subtree being contiguous).
 */
export function separatedChildren(list: string[]): { name: string; parent: string }[] {
  const out: { name: string; parent: string }[] = [];
  list.forEach((name, i) => {
    const parent = sectionParent(name);
    if (parent === null || !list.slice(0, i).includes(parent)) return; // top level, or reported by missingParents
    const prev = list[i - 1];
    if (prev !== parent && !prev.startsWith(parent + "/")) out.push({ name, parent });
  });
  return out;
}

/** A free section path for a new section titled `title` under `parent` (slugified, de-duplicated against full paths in `taken`). */
export function newSectionName(title: string, taken: Iterable<string>, parent: string | null = null): string {
  const used = new Set(taken);
  let base = slugify(title);
  if (RESERVED_SECTION_NAMES.includes(base)) base += "-page";
  const full = (leaf: string) => (parent ? `${parent}/${leaf}` : leaf);
  let leaf = base;
  let n = 2;
  while (used.has(full(leaf)) || RESERVED_SECTION_NAMES.includes(leaf)) leaf = `${base}-${n++}`;
  return full(leaf);
}

export function addSection(sections: Sections, slug: string, name: string): Sections {
  return { ...sections, [slug]: [...(sections[slug] ?? []), name] };
}

/** Adds `name` (a full path) after the last descendant of `parent`; appends when `parent` is null or not found. */
export function addChildSection(sections: Sections, slug: string, parent: string | null, name: string): Sections {
  const list = [...(sections[slug] ?? [])];
  const pi = parent === null ? -1 : list.indexOf(parent);
  if (pi < 0) list.push(name);
  else list.splice(sectionSubtree(list, pi)[1], 0, name);
  return { ...sections, [slug]: list };
}

/** Start of the sibling subtree adjacent to `list[index]` in direction `delta`, or -1 when there is none. */
function siblingStart(list: string[], index: number, delta: -1 | 1): number {
  if (index < 0 || index >= list.length) return -1;
  const parent = sectionParent(list[index]);
  const depth = sectionDepth(list[index]);
  if (delta === 1) {
    const end = sectionSubtree(list, index)[1];
    return end < list.length && sectionDepth(list[end]) === depth && sectionParent(list[end]) === parent ? end : -1;
  }
  for (let i = index - 1; i >= 0; i--) {
    const d = sectionDepth(list[i]);
    if (d === depth && sectionParent(list[i]) === parent) return i;
    if (d < depth) return -1;
  }
  return -1;
}

export function canMoveSection(list: string[], index: number, delta: -1 | 1): boolean {
  return siblingStart(list, index, delta) >= 0;
}

/** Moves a section with its descendants past the neighbouring sibling subtree (`delta` -1 = up, +1 = down). */
export function moveSection(sections: Sections, slug: string, index: number, delta: -1 | 1): Sections {
  const list = sections[slug];
  if (!list || !canMoveSection(list, index, delta)) return sections;
  const sib = siblingStart(list, index, delta);
  const [s, e] = sectionSubtree(list, index);
  const [ss, se] = sectionSubtree(list, sib);
  const [first, second] = delta === 1 ? [[s, e], [ss, se]] : [[ss, se], [s, e]];
  const next = [
    ...list.slice(0, first[0]),
    ...list.slice(second[0], second[1]),
    ...list.slice(first[0], first[1]),
    ...list.slice(second[1]),
  ];
  return { ...sections, [slug]: next };
}

// ---- SUMMARY.md ------------------------------------------------------------------------------------
/**
 * The mdBook SUMMARY.md for a book: parts as `# Title`, chapters as top-level items (`<slug>/README.md`), sections
 * nested under their chapter (`<slug>/<name>.md`), and drafts as `[Title]()`. This is exactly what the build writes
 * into build/<edition>/src/, and what the app's Outline view shows.
 */
export function renderSummary(
  parts: Part[],
  sections: Sections,
  opts: { title: (key: string) => string; isDraft: (key: string) => boolean },
): string {
  const out: string[] = ["# Summary", ""];
  const item = (indent: string, key: string, href: string) =>
    `${indent}- [${opts.title(key)}](${opts.isDraft(key) ? "" : href})`;
  for (const part of parts) {
    if (part.title) out.push(`# ${part.title}`, "");
    for (const slug of part.chapters) {
      out.push(item("", slug, `${slug}/README.md`));
      for (const name of sections[slug] ?? []) out.push(item("  ".repeat(1 + sectionDepth(name)), sectionKey(slug, name), `${slug}/${name}.md`));
    }
    out.push("");
  }
  return out.join("\n");
}

// ---- removing entries -----------------------------------------------------------------------------
const without = <T>(o: Record<string, T>, ...keys: string[]): Record<string, T> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** Takes a section and its descendants out of its chapter's list and out of the drafts. Files are not touched here. */
export function removeSection(sections: Sections, drafts: Drafts, slug: string, name: string): { sections: Sections; drafts: Drafts } {
  const gone = (n: string) => n === name || n.startsWith(name + "/");
  const all = sections[slug] ?? [];
  const rest = all.filter((n) => !gone(n));
  return {
    sections: rest.length ? { ...sections, [slug]: rest } : without(sections, slug),
    drafts: without(drafts, ...all.filter(gone).map((n) => sectionKey(slug, n)), sectionKey(slug, name)),
  };
}

/** Takes a chapter (and its section list and draft entries) out of the book. Files are not touched here. */
export function removeChapter(parts: Part[], sections: Sections, drafts: Drafts, slug: string): { parts: Part[]; sections: Sections; drafts: Drafts } {
  const keys = [slug, ...(sections[slug] ?? []).map((n) => sectionKey(slug, n))];
  return {
    parts: parts.map((p) => ({ ...p, chapters: p.chapters.filter((c) => c !== slug) })),
    sections: without(sections, slug),
    drafts: without(drafts, ...keys),
  };
}

/** True when a page is only the `# Title` heading the app created (so undoing it back to an outline entry loses nothing). */
export function isStubPage(text: string, title: string): boolean {
  return text.trim() === "" || text.trim() === `# ${title}`.trim();
}
