import fs from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";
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
  return {
    title: String(doc.book?.title ?? "Untitled Book"),
    parts,
    leakMarkers: (tb.leak_markers ?? []).map(String),
  };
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
