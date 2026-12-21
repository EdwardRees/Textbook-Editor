// Pure parsing/formatting helpers for the Git panel. No Tauri/DOM imports (same rule as settings.ts).

export type ChangeKind = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted" | "typechange";
export interface Change { path: string; origPath?: string; kind: ChangeKind; staged: boolean; unstaged: boolean } // paths repo-root-relative
/** Whether a change may be ticked and committed from the panel: conflicted files must be resolved in the terminal,
 * and an untracked nested repository (porcelain path ending in "/") would be committed as a broken gitlink. */
export function committable(c: Change): boolean {
  return c.kind !== "conflicted" && !c.path.endsWith("/");
}
export interface BranchInfo { head: string | null; detached: boolean; oid: string | null; upstream: string | null; ahead: number; behind: number }

function kindOf(code: string): ChangeKind {
  switch (code) {
    case "A": case "C": return "added";
    case "D": return "deleted";
    case "R": return "renamed";
    case "T": return "typechange";
    default: return "modified";
  }
}

// Split at most `n` space-separated fields; the last field keeps any remaining spaces (paths).
function splitN(s: string, n: number): string[] {
  const parts: string[] = [];
  let rest = s;
  for (let i = 0; i < n - 1; i++) {
    const idx = rest.indexOf(" ");
    if (idx < 0) break;
    parts.push(rest.slice(0, idx));
    rest = rest.slice(idx + 1);
  }
  parts.push(rest);
  return parts;
}

// Input of `git status --porcelain=v2 -b -z --untracked-files=all`.
export function parseStatusV2(out: string): { branch: BranchInfo; changes: Change[] } {
  const branch: BranchInfo = { head: null, detached: false, oid: null, upstream: null, ahead: 0, behind: 0 };
  const changes: Change[] = [];
  const recs = out.split("\0");
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i];
    if (!rec) continue;
    if (rec.startsWith("# ")) {
      const [key, ...vals] = rec.slice(2).split(" ");
      const val = vals.join(" ");
      if (key === "branch.oid") branch.oid = val === "(initial)" ? null : val;
      else if (key === "branch.head") {
        if (val === "(detached)") { branch.detached = true; branch.head = null; } else branch.head = val;
      } else if (key === "branch.upstream") branch.upstream = val;
      else if (key === "branch.ab") {
        const m = /^\+(\d+) -(\d+)$/.exec(val);
        if (m) { branch.ahead = Number(m[1]); branch.behind = Number(m[2]); }
      }
    } else if (rec.startsWith("1 ")) {
      const f = splitN(rec, 9);
      const xy = f[1] ?? "..";
      const staged = xy[0] !== ".";
      changes.push({ path: f[8], kind: kindOf(staged ? xy[0] : xy[1]), staged, unstaged: xy[1] !== "." });
    } else if (rec.startsWith("2 ")) {
      const f = splitN(rec, 10);
      const xy = f[1] ?? "..";
      const staged = xy[0] !== ".";
      const origPath = recs[++i] ?? "";
      changes.push({ path: f[9], origPath, kind: kindOf(staged ? xy[0] : xy[1]), staged, unstaged: xy[1] !== "." });
    } else if (rec.startsWith("u ")) {
      const f = splitN(rec, 11);
      changes.push({ path: f[10], kind: "conflicted", staged: false, unstaged: true });
    } else if (rec.startsWith("? ")) {
      changes.push({ path: rec.slice(2), kind: "untracked", staged: false, unstaged: true });
    }
  }
  return { branch, changes };
}

export interface Commit { hash: string; short: string; author: string; date: string; subject: string }
export const LOG_FORMAT = "--format=%H%x1f%an%x1f%aI%x1f%s%x1e";

export function parseLog(out: string): Commit[] {
  const commits: Commit[] = [];
  for (const rec of out.split("\x1e")) {
    const r = rec.replace(/^\s+/, "");
    if (!r) continue;
    const [hash, author = "", date = "", ...subj] = r.split("\x1f");
    commits.push({ hash, short: hash.slice(0, 7), author, date, subject: subj.join("\x1f").replace(/\s+$/, "") });
  }
  return commits;
}

export function capList<T>(items: T[], max = 500): { shown: T[]; hidden: number } {
  return items.length > max ? { shown: items.slice(0, max), hidden: items.length - max } : { shown: items, hidden: 0 };
}

export function friendlyLabel(bookPath: string, title: (slug: string) => string | undefined): string | null {
  const m = /^chapters\/([^/]+)\/([^/]+)\.md$/.exec(bookPath);
  if (!m) return null;
  const [, slug, file] = m;
  const t = title(slug) ?? slug;
  return file === "chapter" ? t : `${t} \u203a ${file}`;
}

export function gitCandidates(home: string, override?: string): string[] {
  void home;
  const base = ["/opt/homebrew/bin/git", "/usr/local/bin/git", "/usr/bin/git"];
  return override ? [override, ...base] : base;
}

export function describeFailure(out: { stderr: string; stdout: string; code: number | null; timedOut: boolean }): string {
  if (out.timedOut) return "Git timed out, likely waiting for authentication. Check your credentials or SSH agent, then try again.";
  return out.stderr.trim() || out.stdout.trim() || `git exited with code ${out.code}`;
}
