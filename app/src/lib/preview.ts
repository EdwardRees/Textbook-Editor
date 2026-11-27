import { Marked } from "marked";
import DOMPurify from "dompurify";
import { preprocessCustomBlocks } from "./customBlocks.ts";

const md = new Marked({ gfm: true, breaks: false });

export function renderPreview(source: string): string {
  const html = md.parse(preprocessCustomBlocks(source), { async: false }) as string;
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
}
