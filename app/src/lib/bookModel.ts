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
 */
export function serializeParts(originalText: string, parts: Part[]): string {
  const tb = { ...textbookOf(parseDoc(originalText)) };
  const hadParts = Array.isArray(tb.parts);
  delete tb.parts;
  delete tb.chapters;
  if (!hadParts && parts.length === 1 && !parts[0].title) {
    tb.chapters = [...parts[0].chapters];
  } else {
    tb.parts = parts.map((p) => (p.title ? { title: p.title, chapters: [...p.chapters] } : { chapters: [...p.chapters] }));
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
