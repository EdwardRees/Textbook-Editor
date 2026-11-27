import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import type { BookConfig, Chapter } from "./types.ts";

/**
 * book.yaml:
 *   title: My Book
 *   leak_markers: ["TODO-INSTRUCTOR"]
 *   parts:
 *     - title: Part I        # optional
 *       chapters: [ch01-intro, ch02-loops]
 *   # or just a flat `chapters:` list (one untitled part)
 */
export function loadConfig(root: string): BookConfig {
  const file = path.join(root, "book.yaml");
  if (!fs.existsSync(file)) throw new Error(`book.yaml not found in ${root}`);
  const raw = YAML.parse(fs.readFileSync(file, "utf8")) ?? {};
  const parts = Array.isArray(raw.parts)
    ? raw.parts.map((p: any) => ({
        title: p.title ? String(p.title) : undefined,
        chapters: (p.chapters ?? []).map(String),
      }))
    : [{ chapters: (raw.chapters ?? []).map(String) }];
  return {
    title: String(raw.title ?? "Untitled Book"),
    parts,
    leakMarkers: (raw.leak_markers ?? []).map(String),
  };
}

export function loadChapter(root: string, slug: string): Chapter | null {
  const dir = path.join(root, "chapters", slug);
  const file = path.join(dir, "chapter.md");
  if (!fs.existsSync(file)) return null;
  const source = fs.readFileSync(file, "utf8");
  const m = source.match(/^#\s+(.+)$/m);
  return { slug, dir, source, title: m ? m[1].trim() : slug };
}
