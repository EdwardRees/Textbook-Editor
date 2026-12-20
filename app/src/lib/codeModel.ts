// Pure logic for the project's `code/` folder (reusable snippets that chapters pull in with {{#include}}). No Tauri/DOM.

export const CODE_DIR = "code";

/**
 * The include line for a file under code/ (relative path with forward slashes). Every chapter and section page is built
 * as build/<edition>/src/<slug>/<page>.md, two levels below the copy of code/ that sits beside src/.
 */
export const includeLine = (rel: string) => `{{#include ../../${CODE_DIR}/${rel}}}`;

export type CodeLanguage = "python" | "markdown" | "text";

export function languageOf(rel: string): CodeLanguage {
  if (/\.pyi?$/i.test(rel)) return "python";
  if (/\.(md|markdown)$/i.test(rel)) return "markdown";
  return "text";
}

/**
 * Validates a new file name typed by the user. Returns the normalised relative path, or an error message.
 * Subfolders are allowed (`loops/range.py`); no `..`, absolute paths, hidden files or odd characters.
 */
export function checkNewName(input: string, existing: string[]): { ok: true; name: string } | { ok: false; error: string } {
  const name = input.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!name) return { ok: false, error: "Enter a file name." };
  const segs = name.split("/");
  if (segs.some((s) => !s || s === "." || s === ".." || s.startsWith("."))) return { ok: false, error: "Use plain folder and file names (no '..', no hidden files)." };
  if (!segs.every((s) => /^[\w][\w.\- ]*$/.test(s))) return { ok: false, error: "Use letters, digits, spaces, '_', '-' and '.' only." };
  if (!/\.[A-Za-z0-9]+$/.test(segs[segs.length - 1])) return { ok: false, error: "Give the file an extension, e.g. loops.py." };
  if (existing.some((e) => e.toLowerCase() === name.toLowerCase())) return { ok: false, error: `${name} already exists.` };
  return { ok: true, name };
}

/** Starting text for a new file, by extension. */
export function newFileTemplate(rel: string): string {
  return languageOf(rel) === "python" ? "# \n" : "";
}

/** Folders first in tree order, then files, case-insensitive, so `loops/a.py` sorts next to its siblings. */
export function sortFiles(files: string[]): string[] {
  return [...files].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
}
