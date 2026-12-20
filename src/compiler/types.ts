export type Edition = "student" | "instructor";
export const EDITIONS: Edition[] = ["student", "instructor"];

export interface BookPart {
  title?: string;
  chapters: string[]; // chapter folder names
}

export interface BookConfig {
  title: string;
  parts: BookPart[];
  leakMarkers: string[];
  /** chapter slug -> ordered section names (files chapters/<slug>/<name>.md) */
  sections: Record<string, string[]>;
  /** outline-only entries (`[Title]()` in SUMMARY.md): chapter slug or "<slug>/<section>" -> title. Only count while the file is missing. */
  drafts: Record<string, string>;
}

export interface Exercise {
  /** Reference id as written in chapters, e.g. "ch02/ex1" */
  ref: string;
  dir: string;
  prompt: string;
  starter?: string;
  solution?: string;
  tests?: string;
}

export interface Issue {
  level: "error" | "warning";
  message: string;
  file?: string;
}

export interface Chapter {
  slug: string; // folder name
  dir: string;
  title: string;
  source: string;
}
