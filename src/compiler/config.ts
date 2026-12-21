import fs from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";
import { isValidSectionPath, sectionLeaf } from "../../app/src/lib/bookModel.ts";
import type { BookConfig, Chapter } from "./types.ts";

/**
 * book.toml is mdBook's config file; our own settings live in a `[textbook]` table (mdBook ignores unknown tables).
 *
 *   [book]
 *   title = "My Book"
 *
 *   [textbook]
 *   leak_markers = ["TODO-INSTRUCTOR"]
 *
 *   [[textbook.parts]]
 *   title = "Part I"                      # optional
 *   chapters = ["ch01-intro", "ch02-loops"]
 *
 *   # or just a flat `chapters = [...]` under [textbook] (one untitled part)
 *
 *   # optional subsections: chapters/<slug>/<name>.md, listed in order per chapter.
 *   # A slash path nests a section under another one (chapters/<slug>/casting/implicit.md); parents are listed first.
 *   [textbook.sections]
 *   "01" = ["casting", "casting/implicit", "data_types"]
 *
 *   # optional outline-only entries (SUMMARY.md's `[Title]()`): listed in parts/sections but no file yet
 *   [textbook.drafts]
 *   boolean-algebra = "Boolean Algebra"
 *   "01/loops" = "Loops"
 */
export function loadConfig(root: string): BookConfig {
  const file = path.join(root, "book.toml");
  if (!fs.existsSync(file)) throw new Error(`book.toml not found in ${root}`);
  const doc: any = parse(fs.readFileSync(file, "utf8"));
  const tb: any = doc.textbook && typeof doc.textbook === "object" ? doc.textbook : {};
  const parts = Array.isArray(tb.parts)
    ? tb.parts.map((p: any) => ({
        title: p.title ? String(p.title) : undefined,
        chapters: (p.chapters ?? []).map(String),
      }))
    : [{ chapters: (tb.chapters ?? []).map(String) }];
  const sections: Record<string, string[]> = {};
  if (tb.sections && typeof tb.sections === "object" && !Array.isArray(tb.sections)) {
    for (const [slug, list] of Object.entries(tb.sections)) {
      if (Array.isArray(list) && list.length) sections[slug] = list.map(String);
    }
  }
  const drafts: Record<string, string> = {};
  if (tb.drafts && typeof tb.drafts === "object" && !Array.isArray(tb.drafts)) {
    for (const [k, v] of Object.entries(tb.drafts)) if (typeof v === "string" && v.trim()) drafts[k] = v;
  }
  return {
    title: String(doc.book?.title ?? "Untitled Book"),
    parts,
    leakMarkers: (tb.leak_markers ?? []).map(String),
    sections,
    drafts,
  };
}

/** Section file names: plain file stems, never the names the build uses for the chapter itself. */
export const RESERVED_SECTION_NAMES = ["chapter", "readme", "index", "summary"];
/** Section paths (`a/b/c`): the same rule as the app (app/src/lib/bookModel.ts). */
export { isValidSectionPath };

/** A section of a chapter: chapters/<slug>/<name>.md (`name` may be a slash path). `slug` of the result is the section name. */
export function loadSection(root: string, slug: string, name: string): Chapter | null {
  const dir = path.join(root, "chapters", slug);
  const file = path.join(dir, ...name.split("/").slice(0, -1), `${name.split("/").pop()}.md`);
  if (!isValidSectionPath(name) || !fs.existsSync(file)) return null;
  const source = fs.readFileSync(file, "utf8");
  const m = source.match(/^#\s+(.+)$/m);
  return { slug: name, dir, source, title: m ? m[1].trim() : sectionLeaf(name) };
}

/**
 * book.toml without the `[textbook]` tables: this is what goes into build/<edition>/, so instructor-side settings
 * (leak markers, chapter order) never end up in a student-facing project.
 */
export function stripTextbook(text: string): string {
  const kept: string[] = [];
  let skipping = false;
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*\[\[?\s*([^\[\]]+?)\s*\]\]?\s*(#.*)?$/);
    if (m) skipping = /^["']?textbook["']?(\s*\.|$)/.test(m[1]);
    if (!skipping) kept.push(line);
  }
  return kept.join("\n").replace(/\s+$/, "") + "\n";
}

export function loadChapter(root: string, slug: string): Chapter | null {
  const dir = path.join(root, "chapters", slug);
  const file = path.join(dir, "chapter.md");
  if (!fs.existsSync(file)) return null;
  const source = fs.readFileSync(file, "utf8");
  const m = source.match(/^#\s+(.+)$/m);
  return { slug, dir, source, title: m ? m[1].trim() : slug };
}
