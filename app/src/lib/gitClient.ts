// Git policy for the Git panel: which commands run, with which arguments and timeouts.
// The runner (Tauri `git_run`, or real git in tests) only executes. No Tauri/DOM imports here.
import {
  LOG_FORMAT, capList, describeFailure, parseLog, parseStatusV2,
  type BranchInfo, type Change, type Commit,
} from "./gitModel.ts";

export interface GitOutput { stdout: string; stderr: string; code: number | null; timedOut: boolean }
export type GitRunner = (args: string[], o: { cwd: string; timeoutSecs: number }) => Promise<GitOutput>; // rejects only if git cannot start
export interface RepoRef { cwd: string; root: string; prefix: string; gitDir: string; label: string } // prefix "" or "sub/dir/"; label "Book" or "build/student"
export interface FileChange extends Change { bookPath: string } // path relative to RepoRef.cwd
export interface RepoStatus {
  branch: BranchInfo; changes: FileChange[]; hidden: number; outside: number; operation: string | null; trackedNested: string[];
  /** untracked nested repositories inside the book (outside the build/<edition> tabs), book-relative, no trailing "/" */
  embeddedRepos: string[];
}
export type GitResult = { ok: true; message: string } | { ok: false; message: string };

const T_READ = 15;
const T_COMMIT = 30;
const T_NET = 90;
const MAX_DIFF = 200 * 1024;
const BASE = ["-c", "core.quotepath=off"];

const terminalMsg = (op: string, what: string) =>
  `A ${op} is in progress. Finish or abort it in the terminal before you ${what}.`;

export class GitClient {
  constructor(
    private run: GitRunner,
    private operation: (gitDir: string) => Promise<string | null>,
  ) {}

  private git(repo: { root: string } | string, args: string[], timeoutSecs: number): Promise<GitOutput> {
    const cwd = typeof repo === "string" ? repo : repo.root;
    return this.run([...BASE, ...args], { cwd, timeoutSecs });
  }

  private async locate(dir: string, label: string): Promise<RepoRef | null> {
    let out: GitOutput;
    try {
      out = await this.git(dir, ["rev-parse", "--show-toplevel", "--show-prefix", "--absolute-git-dir"], T_READ);
    } catch {
      return null; // cwd missing or git cannot start
    }
    if (out.code !== 0) return null; // 128: not a repository
    const [root = "", prefix = "", gitDir = ""] = out.stdout.split("\n");
    if (!root || !gitDir) return null;
    return { cwd: dir, root, prefix, gitDir, label };
  }

  async discover(bookDir: string, editions: readonly string[]): Promise<{ repo: RepoRef | null; nested: RepoRef[] }> {
    const repo = await this.locate(bookDir, "Book");
    const base = bookDir.replace(/\/+$/, "");
    const nested: RepoRef[] = [];
    for (const ed of editions) {
      const label = `build/${ed}`;
      const r = await this.locate(`${base}/${label}`, label);
      if (r && r.root !== repo?.root) nested.push(r);
    }
    return { repo, nested };
  }

  private async hasCommits(repo: RepoRef): Promise<boolean> {
    const out = await this.git(repo, ["rev-parse", "--verify", "--quiet", "HEAD"], T_READ);
    return out.code === 0;
  }

  async status(repo: RepoRef, excludeDirs: string[] = []): Promise<RepoStatus> {
    const out = await this.git(repo, ["status", "--porcelain=v2", "-b", "-z", "--untracked-files=all"], T_READ);
    if (out.code !== 0) throw new Error(describeFailure(out));
    const { branch, changes } = parseStatusV2(out.stdout);
    const dirs = excludeDirs.map((d) => d.replace(/\/+$/, "")).filter(Boolean);
    const excluded = (p: string) => dirs.some((d) => p === d || p.startsWith(d + "/"));
    const inBook: FileChange[] = [];
    const embeddedRepos: string[] = [];
    let outside = 0;
    for (const c of changes) {
      if (!c.path.startsWith(repo.prefix)) { outside++; continue; }
      const bookPath = c.path.slice(repo.prefix.length);
      if (excluded(bookPath)) continue; // a build/<edition> repo: it has its own tab
      // With -uall an untracked nested repo is one "sub/" entry; committing it would add a broken gitlink.
      if (bookPath.endsWith("/")) { embeddedRepos.push(bookPath.replace(/\/+$/, "")); continue; }
      inBook.push({ ...c, bookPath });
    }
    const { shown, hidden } = capList(inBook);
    const trackedNested: string[] = [];
    for (const d of dirs) {
      const ls = await this.git(repo, ["--literal-pathspecs", "ls-files", "-z", "--", repo.prefix + d], T_READ);
      if (ls.code === 0 && ls.stdout.length > 0) trackedNested.push(d);
    }
    return { branch, changes: shown, hidden, outside, operation: await this.operation(repo.gitDir), trackedNested, embeddedRepos };
  }

  async diff(repo: RepoRef, change: FileChange): Promise<string> {
    const opts = ["--no-color", "--no-ext-diff"];
    let out: GitOutput;
    if (change.kind === "untracked") {
      out = await this.git(repo, ["diff", ...opts, "--no-index", "--", "/dev/null", change.path], T_READ);
      if (out.code !== 0 && out.code !== 1) return describeFailure(out); // 1 = differences found
    } else {
      const paths = change.origPath ? [change.origPath, change.path] : [change.path];
      const base = (await this.hasCommits(repo)) ? ["HEAD"] : ["--cached"];
      out = await this.git(repo, ["--literal-pathspecs", "diff", ...opts, "-M", ...base, "--", ...paths], T_READ);
      if (out.code !== 0) return describeFailure(out);
    }
    const text = out.stdout;
    if (!/^@@ /m.test(text) && /^Binary files .* differ$/m.test(text)) return "binary file, no diff";
    if (text.length > MAX_DIFF) {
      const kb = Math.round(text.length / 1024);
      return `${text.slice(0, MAX_DIFF)}\n… diff truncated: showing the first 200 KB of ${kb} KB.`;
    }
    return text;
  }

  async commit(repo: RepoRef, changes: FileChange[], message: string): Promise<GitResult> {
    if (!message.trim()) return { ok: false, message: "Enter a commit message." };
    const op = await this.operation(repo.gitDir);
    if (op) return { ok: false, message: terminalMsg(op, "commit") };
    const inBook = (p: string | undefined): p is string => !!p && p.startsWith(repo.prefix);
    const picked = changes.filter((c) => inBook(c.path));
    if (!picked.length) return { ok: false, message: "No changes in this book are selected." };
    const conflicted = picked.find((c) => c.kind === "conflicted");
    if (conflicted) return { ok: false, message: `${conflicted.path} has a merge conflict. Resolve it in the terminal before you commit it.` };
    const embedded = picked.find((c) => c.path.endsWith("/"));
    if (embedded) return { ok: false, message: `${embedded.path} is a separate repository and cannot be committed here.` };
    // `add` only paths with working-tree changes: a staged rename's origPath or a `git rm`ed file
    // exists in neither the index nor the work tree, and git rejects such a pathspec.
    const toAdd = uniq(picked.filter((c) => c.unstaged).map((c) => c.path));
    // `commit -- <paths>` commits exactly these paths, never the rest of the index.
    let toCommit = uniq(picked.flatMap((c) => [c.path, c.origPath]).filter(inBook));
    try {
      if (toAdd.length) {
        const add = await this.git(repo, ["--literal-pathspecs", "add", "-A", "--", ...toAdd], T_COMMIT);
        if (add.code !== 0) return { ok: false, message: describeFailure(add) };
        // A staged add since deleted from disk ("AD") is now in neither the index nor HEAD, and git would
        // reject its pathspec; drop such paths so the rest commits.
        toCommit = await this.known(repo, toCommit);
        if (!toCommit.length) return { ok: false, message: "Nothing left to commit: the selected files no longer exist." };
      }
      const out = await this.git(
        repo,
        ["--literal-pathspecs", "commit", "--no-edit", "--cleanup=whitespace", "-m", message, "--", ...toCommit],
        T_COMMIT,
      );
      if (out.code !== 0) return { ok: false, message: describeFailure(out) };
      const n = picked.filter((c) => toCommit.includes(c.path)).length; // AD entries dropped above are not counted
      return { ok: true, message: `Committed ${n} ${n === 1 ? "change" : "changes"}.` };
    } catch (e) {
      return { ok: false, message: String(e) };
    }
  }

  /** The subset of `paths` present in the index or in HEAD. */
  private async known(repo: RepoRef, paths: string[]): Promise<string[]> {
    const found = new Set<string>();
    const ls = await this.git(repo, ["--literal-pathspecs", "ls-files", "-z", "--full-name", "--", ...paths], T_READ);
    if (ls.code !== 0) throw new Error(describeFailure(ls));
    for (const p of ls.stdout.split("\0")) if (p) found.add(p);
    if (await this.hasCommits(repo)) {
      const tree = await this.git(repo, ["--literal-pathspecs", "ls-tree", "-r", "-z", "--name-only", "--full-tree", "HEAD", "--", ...paths], T_READ);
      if (tree.code !== 0) throw new Error(describeFailure(tree));
      for (const p of tree.stdout.split("\0")) if (p) found.add(p);
    }
    return paths.filter((p) => found.has(p));
  }

  private async upstream(repo: RepoRef): Promise<string | null> {
    const out = await this.git(repo, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], T_READ);
    return out.code === 0 && out.stdout.trim() ? out.stdout.trim() : null;
  }

  private noUpstream(): GitResult {
    return { ok: false, message: "This branch has no upstream. Set one in the terminal (e.g. git push -u origin <branch>)." };
  }

  async push(repo: RepoRef): Promise<GitResult> {
    try {
      const up = await this.upstream(repo);
      if (!up) return this.noUpstream();
      const out = await this.git(repo, ["push"], T_NET);
      if (out.code !== 0) return { ok: false, message: describeFailure(out) };
      return { ok: true, message: `Pushed to ${up}.` };
    } catch (e) {
      return { ok: false, message: String(e) };
    }
  }

  async pull(repo: RepoRef): Promise<GitResult> {
    const op = await this.operation(repo.gitDir);
    if (op) return { ok: false, message: terminalMsg(op, "pull") };
    try {
      const up = await this.upstream(repo);
      if (!up) return this.noUpstream();
      const out = await this.git(repo, ["pull", "--ff-only"], T_NET);
      if (out.code !== 0) return { ok: false, message: describeFailure(out) };
      return { ok: true, message: `Pulled from ${up}.` };
    } catch (e) {
      return { ok: false, message: String(e) };
    }
  }

  async log(repo: RepoRef, n = 20): Promise<Commit[]> {
    if (!(await this.hasCommits(repo))) return [];
    const out = await this.git(repo, ["-c", "log.showSignature=false", "log", "--no-color", `-n${Math.max(1, Math.floor(n))}`, LOG_FORMAT], T_READ);
    if (out.code !== 0) throw new Error(describeFailure(out));
    return parseLog(out.stdout);
  }
}

function uniq(xs: string[]): string[] {
  return [...new Set(xs)];
}
