// Thin wrappers over the Tauri dialog + fs plugins.
import { open } from "@tauri-apps/plugin-dialog";
import { exists, mkdir, readDir, readTextFile, remove, writeTextFile } from "@tauri-apps/plugin-fs";
import { join } from "@tauri-apps/api/path";
import { extractTitle, newChapterMarkdown, newSectionName, type Drafts } from "./bookModel.ts";
import { CODE_DIR, sortFiles } from "./codeModel.ts";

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
  // recursive: without it only the folder itself is added to the fs scope, and chapters/, code/ ... are "forbidden path"
  const r = await open({ directory: true, multiple: false, recursive: true, title: "Open textbook project" });
  return typeof r === "string" ? r : null;
}

/** Reads book.toml; throws a user-readable Error if it is missing. */
export async function readBook(root: string): Promise<string> {
  const file = await join(root, "book.toml");
  let ok = false;
  try {
    ok = await exists(file);
  } catch (e) {
    throw new Error(`Cannot access ${root}: ${e}. Try choosing the folder again.`);
  }
  if (!ok) throw new Error(`No book.toml found in ${root}. Choose the project folder that contains book.toml.`);
  return readTextFile(file);
}

/**
 * Throws a user-readable Error when the app was not granted access to the project's subfolders (a folder picked by an
 * older version, or remembered without recursive access). Choosing the folder again grants it.
 */
export async function checkAccess(root: string): Promise<void> {
  try {
    await exists(await join(root, "chapters"));
  } catch (e) {
    throw new Error(
      `The app does not have access to the files inside ${root} (${e}). Use "Open project…" and choose the folder again to grant access.`,
    );
  }
}

export async function writeBook(root: string, text: string): Promise<void> {
  await writeTextFile(await join(root, "book.toml"), text);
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

// ---- sections: chapters/<slug>/<name>.md ----------------------------------------------------------
const sectionFile = (root: string, slug: string, name: string) => join(root, "chapters", slug, ...`${name}.md`.split("/"));

export async function readSection(root: string, slug: string, name: string): Promise<string | null> {
  const f = await sectionFile(root, slug, name);
  return (await exists(f)) ? readTextFile(f) : null;
}

export async function writeSection(root: string, slug: string, name: string, text: string): Promise<void> {
  await writeTextFile(await sectionFile(root, slug, name), text);
}

/** Creates chapters/<slug>/<name>.md for a new section titled `title` without overwriting any existing file. */
export async function createSection(root: string, slug: string, title: string, taken: string[], parent: string | null = null): Promise<{ name: string; text: string }> {
  const used = [...taken];
  let name = newSectionName(title, used, parent);
  while (await exists(await sectionFile(root, slug, name))) {
    used.push(name);
    name = newSectionName(title, used, parent);
  }
  if (parent) await mkdir(await join(root, "chapters", slug, ...parent.split("/")), { recursive: true });
  const text = newChapterMarkdown(title);
  await writeTextFile(await sectionFile(root, slug, name), text);
  return { name, text };
}

export async function sectionTitle(root: string, slug: string, name: string): Promise<string> {
  const leaf = name.slice(name.lastIndexOf("/") + 1);
  try {
    const t = await readSection(root, slug, name);
    return t == null ? leaf : extractTitle(t, leaf);
  } catch {
    return leaf;
  }
}

/**
 * Starts an outline-only page: creates chapters/<slug>/chapter.md (or <section>.md) with a `# Title` heading. An
 * existing file is never overwritten; its text is returned instead.
 */
export async function startPage(root: string, slug: string, section: string | null, title: string): Promise<string> {
  const f = await (section ? sectionFile(root, slug, section) : chapterFile(root, slug));
  if (await exists(f)) return readTextFile(f);
  const dir = section ? section.split("/").slice(0, -1) : [];
  await mkdir(await join(root, "chapters", slug, ...dir), { recursive: true });
  const text = newChapterMarkdown(title);
  await writeTextFile(f, text);
  return text;
}

/** Deletes one page file (chapters/<slug>/chapter.md or <section>.md). Missing is fine. Folders are never removed. */
export async function deletePage(root: string, slug: string, section: string | null): Promise<void> {
  const f = await (section ? sectionFile(root, slug, section) : chapterFile(root, slug));
  if (await exists(f)) await remove(f);
}

/** Keeps only the drafts whose page file is still missing (an entry whose file exists is stale and is dropped). */
export async function liveDrafts(root: string, drafts: Drafts): Promise<Drafts> {
  const out: Drafts = {};
  for (const [key, title] of Object.entries(drafts)) {
    const i = key.indexOf("/");
    const f = await (i < 0 ? chapterFile(root, key) : sectionFile(root, key.slice(0, i), key.slice(i + 1)));
    if (!(await exists(f))) out[key] = title;
  }
  return out;
}

export async function chapterTitle(root: string, slug: string): Promise<string> {
  try {
    const t = await readChapter(root, slug);
    return t == null ? slug : extractTitle(t, slug);
  } catch {
    return slug;
  }
}

// ---- code/ folder (reusable snippets) --------------------------------------------------------------
const codePath = (root: string, rel: string) => join(root, CODE_DIR, ...rel.split("/"));

/** All files under code/ as relative paths (forward slashes); hidden entries are skipped. Missing folder = empty. */
export async function listCodeFiles(root: string): Promise<string[]> {
  const base = await join(root, CODE_DIR);
  if (!(await exists(base))) return [];
  const out: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await readDir(rel ? await codePath(root, rel) : base)) {
      if (e.name.startsWith(".")) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory) await walk(r);
      else if (e.isFile) out.push(r);
    }
  };
  await walk("");
  return sortFiles(out);
}

export async function readCodeFile(root: string, rel: string): Promise<string | null> {
  const p = await codePath(root, rel);
  return (await exists(p)) ? readTextFile(p) : null;
}

export async function writeCodeFile(root: string, rel: string, text: string): Promise<void> {
  const p = await codePath(root, rel);
  const i = rel.lastIndexOf("/");
  if (i > 0) await mkdir(await codePath(root, rel.slice(0, i)), { recursive: true });
  else await mkdir(await join(root, CODE_DIR), { recursive: true });
  await writeTextFile(p, text);
}
