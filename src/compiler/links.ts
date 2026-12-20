// Markdown link-target helpers shared by the build and the importer.

const EXTERNAL = /^([a-z][a-z0-9+.-]*:|\/\/)/i;
export const isExternalTarget = (t: string) => EXTERNAL.test(t);

/**
 * Applies `fn` to every inline link target `](target)` and reference definition `[id]: target`, outside fenced code
 * blocks. Targets in angle brackets (`<../my dir/x.md>`) are passed without the brackets.
 */
export function mapLinkTargets(text: string, fn: (target: string) => string): string {
  let fence: string | null = null;
  return text
    .split("\n")
    .map((line) => {
      const f = line.match(/^\s*(```+|~~~+)/);
      if (f) {
        if (!fence) fence = f[1][0];
        else if (f[1][0] === fence) fence = null;
        return line;
      }
      if (fence) return line;
      return line
        .replace(/(\]\(\s*<)([^>]+)(?=>)/g, (_m, pre: string, target: string) => pre + fn(target))
        .replace(/(\]\(\s*)([^)\s<]+)/g, (_m, pre: string, target: string) => pre + fn(target))
        .replace(/^(\s{0,3}\[[^\]]+\]:\s*<?)([^\s>]+)/, (_m, pre: string, target: string) => pre + fn(target));
    })
    .join("\n");
}

// mdBook serves README.md as index.html but rewrites a *link* to README.md as README.html, which does not exist.
// Chapters are built as <slug>/README.md, so links such as `../01/README.md` must point at index.md instead.
function fixTarget(target: string): string {
  if (isExternalTarget(target)) return target;
  return target.replace(/(^|\/)README\.md(?=$|[#?])/i, "$1index.md");
}

export function fixReadmeLinks(text: string): string {
  return mapLinkTargets(text, fixTarget);
}
