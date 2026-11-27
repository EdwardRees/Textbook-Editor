// Thin wrappers over the Tauri dialog + fs plugins.
import { open } from "@tauri-apps/plugin-dialog";
import { exists, mkdir, readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { join } from "@tauri-apps/api/path";
import { extractTitle, newChapterMarkdown } from "./bookModel.ts";

const LAST_KEY = "textbook-editor:last-project";

export const getLastProject = (): string | null => {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
};
export const setLastProject = (p: string | null) => {
  try {
    if (p) localStorage.setItem(LAST_KEY, p);
    else localStorage.removeItem(LAST_KEY);
  } catch {
    /* ignore */
  }
};

export async function pickProjectFolder(): Promise<string | null> {
  const r = await open({ directory: true, multiple: false, title: "Open textbook project" });
  return typeof r === "string" ? r : null;
}

/** Reads book.yaml; throws a user-readable Error if it is missing. */
export async function readBook(root: string): Promise<string> {
  const file = await join(root, "book.yaml");
  let ok = false;
  try {
    ok = await exists(file);
  } catch (e) {
    throw new Error(`Cannot access ${root}: ${e}. Try choosing the folder again.`);
  }
  if (!ok) throw new Error(`No book.yaml found in ${root}. Choose the project folder that contains book.yaml.`);
  return readTextFile(file);
}

export async function writeBook(root: string, text: string): Promise<void> {
  await writeTextFile(await join(root, "book.yaml"), text);
}

const chapterFile = (root: string, slug: string) => join(root, "chapters", slug, "chapter.md");

export async function readChapter(root: string, slug: string): Promise<string | null> {
  const f = await chapterFile(root, slug);
  return (await exists(f)) ? readTextFile(f) : null;
}

export async function writeChapter(root: string, slug: string, text: string): Promise<void> {
  await writeTextFile(await chapterFile(root, slug), text);
}

export async function createChapter(root: string, slug: string, title: string): Promise<string> {
  const dir = await join(root, "chapters", slug);
  await mkdir(dir, { recursive: true });
  const text = newChapterMarkdown(title);
  await writeTextFile(await join(dir, "chapter.md"), text);
  return text;
}

export async function chapterTitle(root: string, slug: string): Promise<string> {
  try {
    const t = await readChapter(root, slug);
    return t == null ? slug : extractTitle(t, slug);
  } catch {
    return slug;
  }
}
