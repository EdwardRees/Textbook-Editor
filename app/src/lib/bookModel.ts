// Pure logic for book.yaml editing: no DOM, no Tauri. Unit-tested via node:test.
import YAML from "yaml";

export interface Part {
  title?: string;
  chapters: string[];
}

export interface ChapterRef {
  part: number;
  index: number;
}

export function parseParts(text: string): Part[] {
  const raw = YAML.parse(text) ?? {};
  if (Array.isArray(raw.parts)) {
    return raw.parts.map((p: any) => ({
      ...(p?.title ? { title: String(p.title) } : {}),
      chapters: (p?.chapters ?? []).map(String),
    }));
  }
  return [{ chapters: (raw.chapters ?? []).map(String) }];
}

export function parseTitle(text: string): string {
  const raw = YAML.parse(text) ?? {};
  return String(raw.title ?? "Untitled Book");
}

/**
 * Write `parts` back into the original book.yaml text, preserving every other
 * key (title, leak_markers, ...) and comments. A flat `chapters:` file stays
 * flat as long as it is a single untitled part.
 */
export function serializeParts(originalText: string, parts: Part[]): string {
  const doc = YAML.parseDocument(originalText);
  if (doc.contents == null || !YAML.isMap(doc.contents)) {
    doc.contents = doc.createNode({}) as any;
  }
  const hadParts = doc.has("parts");
  const flat = !hadParts && parts.length === 1 && !parts[0].title;
  const chaptersNode = (list: string[]) => {
    const seq = doc.createNode(list) as YAML.YAMLSeq;
    seq.flow = true;
    return seq;
  };
  if (flat) {
    doc.set("chapters", chaptersNode(parts[0].chapters));
  } else {
    doc.delete("chapters");
    const seq = doc.createNode(
      parts.map((p) => (p.title ? { title: p.title, chapters: [] } : { chapters: [] })),
    ) as YAML.YAMLSeq<YAML.YAMLMap>;
    seq.items.forEach((item, i) => item.set("chapters", chaptersNode(parts[i].chapters)));
    doc.set("parts", seq);
  }
  return doc.toString();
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
    const raw = YAML.parse(text) ?? {};
    return Array.isArray(raw.leak_markers) ? raw.leak_markers.map(String) : [];
  } catch {
    return [];
  }
}

/** Replaces `leak_markers` in book.yaml text, preserving every other key and comment. Empty list removes the key. */
export function setLeakMarkers(originalText: string, markers: string[]): string {
  const doc = YAML.parseDocument(originalText);
  if (doc.contents == null || !YAML.isMap(doc.contents)) doc.contents = doc.createNode({}) as any;
  const list = markers.map((m) => m.trim()).filter(Boolean);
  if (list.length) {
    const seq = doc.createNode(list) as YAML.YAMLSeq;
    seq.flow = true;
    doc.set("leak_markers", seq);
  } else doc.delete("leak_markers");
  return doc.toString();
}
