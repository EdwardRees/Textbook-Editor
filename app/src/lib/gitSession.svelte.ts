// Git state for the open project: which repos exist (the book's, plus build/<edition> when those are
// their own repos), their status and recent commits, and the actions the Git panel runs.
// Git policy lives in gitClient.ts (unit tested); this file only wires it to Tauri and Svelte state.
// Nothing here throws into the UI: failures become `lastMessage`.
import { GitClient, type FileChange, type GitResult, type RepoRef, type RepoStatus } from "./gitClient.ts";
import type { Commit } from "./gitModel.ts";
import { tauriGitRunner, tauriOperation } from "./gitRunner.ts";
import { detectGit } from "./tools.ts";
import { EDITIONS } from "./viewer.ts";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface GitSessionDeps {
  detect: (override?: string) => Promise<{ path: string | null }>;
  client: (gitPath: string) => GitClient;
}

const tauriDeps: GitSessionDeps = {
  detect: detectGit,
  client: (path) => new GitClient(tauriGitRunner(path), tauriOperation),
};

export class GitSession {
  /** git was found */
  available = $state(false);
  /** [book repo, ...nested build/<edition> repos]; empty when the book is not in a repository */
  repos: RepoRef[] = $state([]);
  /** by repo.label */
  statuses: Record<string, RepoStatus> = $state({});
  /** last 20 commits, by repo.label */
  logs: Record<string, Commit[]> = $state({});
  /** label of the repo with a running action */
  busy: string | null = $state(null);
  refreshing = $state(false);
  lastMessage: GitResult | null = $state(null);

  private client: GitClient | null = null;
  private gen = 0; // bumped on open/close so stale async work gives up
  private seq = 0; // bumped per refresh so an older refresh cannot overwrite a newer one
  /** the running refresh: actions wait for it, since `git status` may hold .git/index.lock */
  private inflight: Promise<void> | null = null;

  constructor(private deps: GitSessionDeps = tauriDeps) {}

  /** Changes in the book's repo (listed + hidden by the cap); 0 when there are none or no repo. */
  get badgeCount(): number {
    const main = this.repos[0];
    const s = main ? this.statuses[main.label] : undefined;
    return s ? s.changes.length + s.hidden : 0;
  }

  /** Detects git, discovers the repos and loads their status. Quietly does nothing without git or a repo. */
  async open(bookDir: string, gitPath: string): Promise<void> {
    this.close();
    const my = this.gen;
    let path: string | null = null;
    try { path = (await this.deps.detect(gitPath || undefined)).path; } catch { path = null; }
    if (my !== this.gen) return;
    this.available = !!path;
    if (!path) return;
    const client = this.deps.client(path);
    let found: { repo: RepoRef | null; nested: RepoRef[] };
    try {
      found = await client.discover(bookDir, EDITIONS);
    } catch (e) {
      if (my === this.gen) this.lastMessage = { ok: false, message: `Could not inspect the repository: ${errText(e)}` };
      return;
    }
    if (my !== this.gen) return;
    this.client = client;
    this.repos = found.repo ? [found.repo, ...found.nested] : [];
    await this.refresh();
  }

  /** Reloads status and recent commits of every repo. Never rejects. Skipped while an action runs (it refreshes after). */
  refresh(): Promise<void> {
    if (!this.client || !this.repos.length || this.busy) return Promise.resolve();
    if (this.inflight) return this.inflight; // one `git status` at a time; this one is fresh enough
    const p = this.load();
    this.inflight = p;
    void p.then(() => { if (this.inflight === p) this.inflight = null; });
    return p;
  }

  private async load(): Promise<void> {
    const client = this.client;
    if (!client) return;
    const my = this.gen;
    const seq = ++this.seq;
    const repos = this.repos;
    const nestedDirs = repos.slice(1).map((r) => r.label);
    this.refreshing = true;
    try {
      const statuses: Record<string, RepoStatus> = {};
      const logs: Record<string, Commit[]> = {};
      const failures: string[] = [];
      for (const [i, repo] of repos.entries()) {
        try {
          statuses[repo.label] = await client.status(repo, i === 0 ? nestedDirs : []);
          logs[repo.label] = await client.log(repo, 20);
        } catch (e) {
          failures.push(`${repo.label}: ${errText(e)}`);
          const prev = this.statuses[repo.label];
          if (prev) statuses[repo.label] = prev; // keep the last good state rather than blanking it
          logs[repo.label] = this.logs[repo.label] ?? [];
        }
      }
      if (my !== this.gen || seq !== this.seq) return;
      this.statuses = statuses;
      this.logs = logs;
      if (failures.length) this.lastMessage = { ok: false, message: `Could not read git status. ${failures.join(" ")}` };
    } finally {
      if (seq === this.seq) this.refreshing = false;
    }
  }

  /** The diff of one change, or a sentence saying why there is none. Never rejects. */
  async diff(repo: RepoRef, change: FileChange): Promise<string> {
    if (!this.client) return "Git is not available.";
    try {
      return await this.client.diff(repo, change);
    } catch (e) {
      return `Could not load the diff: ${errText(e)}`;
    }
  }

  commit(repo: RepoRef, changes: FileChange[], message: string): Promise<GitResult> {
    return this.act(repo, (c) => c.commit(repo, changes, message));
  }

  push(repo: RepoRef): Promise<GitResult> {
    return this.act(repo, (c) => c.push(repo));
  }

  pull(repo: RepoRef): Promise<GitResult> {
    return this.act(repo, (c) => c.pull(repo));
  }

  /** Runs one action at a time, records its result and refreshes afterwards. */
  private async act(repo: RepoRef, run: (c: GitClient) => Promise<GitResult>): Promise<GitResult> {
    const client = this.client;
    if (!client) return this.report({ ok: false, message: "Git is not available." });
    if (this.busy) return this.report({ ok: false, message: "Another git action is still running." });
    const my = this.gen;
    this.busy = repo.label;
    let result: GitResult;
    try {
      await this.inflight; // never two git processes on one index
      if (my !== this.gen) return { ok: false, message: "The project was closed." };
      result = await run(client);
    } catch (e) {
      result = { ok: false, message: errText(e) };
    } finally {
      if (my === this.gen) this.busy = null;
    }
    if (my !== this.gen) return result;
    this.lastMessage = null;
    await this.load();
    if (my !== this.gen) return result;
    const after = this.lastMessage as GitResult | null; // set by refresh only when it failed
    this.lastMessage = after && !after.ok ? { ok: false, message: `${result.message} ${after.message}` } : result;
    return result;
  }

  private report(r: GitResult): GitResult {
    this.lastMessage = r;
    return r;
  }

  clearMessage() { this.lastMessage = null; }

  close(): void {
    this.gen++;
    this.seq++;
    this.client = null;
    this.available = false;
    this.repos = [];
    this.statuses = {};
    this.logs = {};
    this.busy = null;
    this.refreshing = false;
    this.lastMessage = null;
    this.inflight = null;
  }
}
