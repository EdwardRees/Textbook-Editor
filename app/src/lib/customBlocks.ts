// Preview-only handling of the custom markers (not the Phase 1 compiler).
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Rewrites ':::instructor' blocks and '{{exercise ...}}' markers into HTML
 * that marked passes through. Fenced code is left untouched.
 */
export function preprocessCustomBlocks(src: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  let inInstructor = false;
  for (const line of src.split("\n")) {
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      out.push(line);
      continue;
    }
    if (fence !== null) {
      out.push(line);
      continue;
    }
    if (/^:::\s*instructor\s*$/.test(line) && !inInstructor) {
      inInstructor = true;
      out.push('<div class="instructor-block"><div class="block-label">Instructor only</div>', "");
    } else if (/^:::\s*$/.test(line) && inInstructor) {
      inInstructor = false;
      out.push("", "</div>");
    } else {
      out.push(
        line.replace(
          /\{\{\s*exercise\s+([^}]*?)\s*\}\}/g,
          (_m, ref: string) => `<span class="exercise-chip">Exercise: ${esc(ref)}</span>`,
        ),
      );
    }
  }
  if (inInstructor) out.push("", "</div>");
  return out.join("\n");
}
