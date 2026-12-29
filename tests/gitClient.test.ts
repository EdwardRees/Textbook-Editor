import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GitClient, type FileChange, type GitOutput, type GitRunner, type RepoRef } from "../app/src/lib/gitClient.ts";
import { git, nodeGitRunner } from "./helpers/nodeGitRunner.ts";

// NTFS forbids `"`, `*` and `?` in file names, so tests of those names only run off Windows.
const WIN = process.platform === "win32";
const QUOTED: Record<string, string> = WIN ? {} : { 'a "q".md': "q" };

/** What git reports for a path: long (not 8.3 short) names, forward slashes. Identity on POSIX. */
const canon = (p: string): string => realpathSync.native(p).replace(/\\/g, "/");

const temps: string[] = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

function tmp(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "gitclient-")));
  temps.push(d);
  return d;
}

function write(dir: string, files: Record<string, string | Buffer>) {
  for (const [p, c] of Object.entries(files)) {
    const f = join(dir, p);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, c);
  }
}

function init(dir: string) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test Author");
  git(dir, "config", "user.email", "author@example.com");
}

/** A repo with `files` committed (no commit when `files` is empty). */
function makeRepo(files: Record<string, string | Buffer> = {}, dir = tmp()): string {
  init(dir);
  if (Object.keys(files).length) {
    write(dir, files);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "initial");
  }
  return dir;
}

const noOp = async () => null;
const client = (op: (gitDir: string) => Promise<string | null> = noOp, run: GitRunner = nodeGitRunner) => new GitClient(run, op);

async function repoOf(dir: string, c = client()): Promise<RepoRef> {
  const { repo } = await c.discover(dir, []);
  assert.ok(repo, `expected a repo at ${dir}`);
  return repo;
}

const byPath = (cs: FileChange[], p: string) => cs.find((c) => c.bookPath === p);
const headFiles = (dir: string) => git(dir, "show", "-z", "--name-only", "--format=", "HEAD").split(/[\n\0]/).filter(Boolean);
const commitCount = (dir: string) => Number(git(dir, "rev-list", "--count", "HEAD").trim());

// ---------- discover ----------

test("discover: non-repo dir gives null", async () => {
  const d = tmp();
  const r = await client().discover(d, ["student"]);
  assert.equal(r.repo, null);
  assert.deepEqual(r.nested, []);
});

test("discover: repo at book root", async () => {
  const d = makeRepo({ "book.toml": "x" });
  const r = await client().discover(d, []);
  assert.ok(r.repo);
  assert.equal(r.repo.prefix, "");
  assert.equal(r.repo.label, "Book");
  assert.equal(r.repo.root, canon(d));
  assert.equal(r.repo.cwd, d);
  assert.ok(r.repo.gitDir.endsWith(".git"));
});

test("discover: book as subdirectory of a larger repo", async () => {
  const d = makeRepo({ "lib/book/book.toml": "x", "README.md": "r" });
  const r = await client().discover(join(d, "lib/book"), []);
  assert.ok(r.repo);
  assert.equal(r.repo.prefix, "lib/book/");
  assert.equal(r.repo.root, canon(d));
});

test("discover: nested build/student repo listed; plain build/instructor folder not", async () => {
  const d = makeRepo({ "book.toml": "x", "build/instructor/index.html": "i" });
  makeRepo({ "index.html": "s" }, join(d, "build/student"));
  const r = await client().discover(d, ["student", "instructor", "missing"]);
  assert.ok(r.repo);
  assert.equal(r.nested.length, 1);
  assert.equal(r.nested[0].label, "build/student");
  assert.equal(r.nested[0].root, canon(join(d, "build/student")));
  assert.equal(r.nested[0].prefix, "");
});

// ---------- status ----------

test("status: modified, untracked (individual), deleted; bookPath relative to cwd; outside counted", async () => {
  const d = makeRepo({ "lib/book/a.md": "a", "lib/book/gone.md": "g", "other.md": "o" });
  write(d, { "lib/book/a.md": "a2", "lib/book/newdir/x.md": "x", "lib/book/newdir/y.md": "y", "other.md": "o2", "outside-new.md": "n" });
  unlinkSync(join(d, "lib/book/gone.md"));
  const repo = await repoOf(join(d, "lib/book"));
  const s = await client().status(repo);
  assert.equal(byPath(s.changes, "a.md")?.kind, "modified");
  assert.equal(byPath(s.changes, "gone.md")?.kind, "deleted");
  assert.equal(byPath(s.changes, "newdir/x.md")?.kind, "untracked");
  assert.equal(byPath(s.changes, "newdir/y.md")?.kind, "untracked");
  assert.equal(byPath(s.changes, "a.md")?.path, "lib/book/a.md");
  assert.equal(s.changes.length, 4);
  assert.equal(s.outside, 2);
  assert.equal(s.hidden, 0);
  assert.equal(s.operation, null);
  assert.equal(s.branch.head, "main");
});

test("status: excludeDirs drops a nested repo's entry; trackedNested reports tracked files there", async () => {
  const d = makeRepo({ "book.toml": "x", "build/instructor/old.html": "tracked" });
  makeRepo({ "index.html": "s" }, join(d, "build/student"));
  makeRepo({ "index.html": "i" }, join(d, "build/instructor"));
  write(d, { "chapter.md": "c" });
  const repo = await repoOf(d);
  const plain = await client().status(repo);
  assert.ok(!plain.changes.some((c) => c.bookPath.startsWith("build/student")), JSON.stringify(plain.changes));
  assert.deepEqual(plain.embeddedRepos, ["build/student"]); // without excludeDirs it is just an embedded repo
  const s = await client().status(repo, ["build/student", "build/instructor"]);
  assert.deepEqual(s.changes.map((c) => c.bookPath), ["chapter.md"]);
  assert.deepEqual(s.trackedNested, ["build/instructor"]);
  assert.deepEqual(s.embeddedRepos, [], "build repos have their own tab, so they are not reported as embedded");
});

test("status: an untracked nested repo outside build/ is not listed as a change but reported in embeddedRepos", async () => {
  const d = makeRepo({ "lib/book/book.toml": "x" });
  makeRepo({ "n.md": "n" }, join(d, "lib/book/sub"));
  makeRepo({ "o.md": "o" }, join(d, "elsewhere"));
  write(d, { "lib/book/chapter.md": "c" });
  const repo = await repoOf(join(d, "lib/book"));
  const s = await client().status(repo);
  assert.deepEqual(s.changes.map((c) => c.bookPath), ["chapter.md"]);
  assert.deepEqual(s.embeddedRepos, ["sub"]);
  assert.equal(s.outside, 1);
});

test("status: 600 untracked files -> 500 listed, hidden 100", async () => {
  const d = makeRepo({ "a.md": "a" });
  const files: Record<string, string> = {};
  for (let i = 0; i < 600; i++) files[`many/f${String(i).padStart(3, "0")}.md`] = String(i);
  write(d, files);
  const s = await client().status(await repoOf(d));
  assert.equal(s.changes.length, 500);
  assert.equal(s.hidden, 100);
});

test("status: names with spaces, unicode and quotes round-trip", async () => {
  const d = makeRepo({ "a.md": "a" });
  write(d, { "my notes é.md": "n", ...QUOTED });
  const s = await client().status(await repoOf(d));
  assert.ok(byPath(s.changes, "my notes é.md"), JSON.stringify(s.changes));
  if (!WIN) assert.ok(byPath(s.changes, 'a "q".md'), JSON.stringify(s.changes));
});

// ---------- commit ----------

test("commit: subdirectory book leaves a pre-staged outside file staged and out of the commit", async () => {
  const d = makeRepo({ "lib/book/a.md": "a", "outside.md": "o" });
  write(d, { "lib/book/a.md": "a2", "outside.md": "o2" });
  git(d, "add", "outside.md");
  const c = client();
  const repo = await repoOf(join(d, "lib/book"), c);
  const s = await c.status(repo);
  assert.equal(s.outside, 1);
  const r = await c.commit(repo, s.changes, "edit a");
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(headFiles(d), ["lib/book/a.md"]);
  assert.equal(git(d, "diff", "--cached", "--name-only").trim(), "outside.md");
});

test("commit: outside paths smuggled into the list are not committed", async () => {
  const d = makeRepo({ "lib/book/a.md": "a", "outside.md": "o" });
  write(d, { "lib/book/a.md": "a2", "outside.md": "o2" });
  const c = client();
  const repo = await repoOf(join(d, "lib/book"), c);
  const fake: FileChange = { path: "outside.md", bookPath: "../outside.md", kind: "modified", staged: false, unstaged: true };
  const s = await c.status(repo);
  const r = await c.commit(repo, [...s.changes, fake], "edit a");
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(headFiles(d), ["lib/book/a.md"]);
});

test("commit: untracked + modified + deleted together", async () => {
  const d = makeRepo({ "a.md": "a", "gone.md": "g", "keep.md": "k" });
  write(d, { "a.md": "a2", "new/n.md": "n", "keep.md": "k2" });
  unlinkSync(join(d, "gone.md"));
  const c = client();
  const repo = await repoOf(d, c);
  const s = await c.status(repo);
  const picked = s.changes.filter((x) => x.bookPath !== "keep.md");
  const r = await c.commit(repo, picked, "three kinds");
  assert.equal(r.ok, true, r.message);
  const ns = git(d, "show", "--name-status", "--format=", "HEAD");
  assert.match(ns, /^M\ta\.md$/m);
  assert.match(ns, /^A\tnew\/n\.md$/m);
  assert.match(ns, /^D\tgone\.md$/m);
  assert.doesNotMatch(ns, /keep\.md/);
  assert.equal(byPath((await c.status(repo)).changes, "keep.md")?.kind, "modified");
});

test("commit: git rm-staged deletion alongside an untracked file", async () => {
  const d = makeRepo({ "a.md": "a", "gone.md": "g" });
  git(d, "rm", "-q", "gone.md");
  write(d, { "fresh.md": "f" });
  const c = client();
  const repo = await repoOf(d, c);
  const s = await c.status(repo);
  const r = await c.commit(repo, s.changes, "rm and add");
  assert.equal(r.ok, true, r.message);
  const ns = git(d, "show", "--name-status", "--format=", "HEAD");
  assert.match(ns, /^D\tgone\.md$/m);
  assert.match(ns, /^A\tfresh\.md$/m);
});

test("commit: a rename (git mv) is committed as R", async () => {
  const d = makeRepo({ "old name.md": "same content here\n".repeat(5) });
  git(d, "mv", "old name.md", "new name.md");
  const c = client();
  const repo = await repoOf(d, c);
  const s = await c.status(repo);
  const ren = s.changes.find((x) => x.kind === "renamed");
  assert.ok(ren, JSON.stringify(s.changes));
  assert.equal(ren.origPath, "old name.md");
  assert.equal(ren.path, "new name.md");
  const r = await c.commit(repo, [ren], "rename");
  assert.equal(r.ok, true, r.message);
  assert.match(git(d, "show", "--name-status", "--format=", "HEAD"), /^R\d*\told name\.md\tnew name\.md$/m);
  assert.equal(git(d, "status", "--porcelain").trim(), "");
});

function conflictedRepo(): string {
  // a.md conflicted with no operation in progress (git stash pop), b.md modified
  const d = makeRepo({ "a.md": "a\n", "b.md": "b\n" });
  write(d, { "a.md": "a1\n" });
  git(d, "stash", "-q");
  write(d, { "a.md": "a2\n" });
  git(d, "commit", "-q", "-am", "two");
  try { git(d, "stash", "pop", "-q"); } catch { /* exits 1 on conflict */ }
  write(d, { "b.md": "b2\n" });
  return d;
}

test("commit: a conflicted change (no operation in progress) is refused without running git", async () => {
  const d = conflictedRepo();
  const sp = spy();
  const c = client(noOp, sp.run);
  const repo = await repoOf(d, c);
  const s = await c.status(repo);
  assert.equal(s.operation, null);
  assert.equal(byPath(s.changes, "a.md")?.kind, "conflicted");
  sp.calls.length = 0;
  const r = await c.commit(repo, s.changes, "with conflict");
  assert.equal(r.ok, false);
  assert.match(r.message, /conflict/i);
  assert.match(r.message, /terminal/i);
  assert.ok(!sp.calls.some((a) => a.includes("commit") || a.includes("add")), JSON.stringify(sp.calls));
  assert.equal(commitCount(d), 2);
  assert.match(git(d, "status", "--porcelain"), /^UU a\.md$/m);
});

test("commit: other changes still commit while an unpicked file is conflicted", async () => {
  const d = conflictedRepo();
  const c = client();
  const repo = await repoOf(d, c);
  const s = await c.status(repo);
  const r = await c.commit(repo, s.changes.filter((x) => x.kind !== "conflicted"), "just b");
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(headFiles(d), ["b.md"]);
  assert.match(git(d, "status", "--porcelain"), /^UU a\.md$/m);
});

test("commit: a picked embedded repo (path ending in /) is refused, no gitlink is created", async () => {
  const d = makeRepo({ "a.md": "a" });
  makeRepo({ "n.md": "n" }, join(d, "sub"));
  write(d, { "a.md": "a2" });
  const sp = spy();
  const c = client(noOp, sp.run);
  const repo = await repoOf(d, c);
  const fake: FileChange = { path: "sub/", bookPath: "sub/", kind: "untracked", staged: false, unstaged: true };
  const a = byPath((await c.status(repo)).changes, "a.md");
  assert.ok(a);
  sp.calls.length = 0;
  const r = await c.commit(repo, [a, fake], "with sub");
  assert.equal(r.ok, false);
  assert.match(r.message, /separate repository/i);
  assert.ok(!sp.calls.some((x) => x.includes("commit") || x.includes("add")), JSON.stringify(sp.calls));
  assert.equal(commitCount(d), 1);
});

test("commit: a staged add deleted from disk (AD) is dropped and the rest commits", async () => {
  const d = makeRepo({ "a.md": "a" });
  write(d, { "tmp.md": "t", "a.md": "a2" });
  git(d, "add", "tmp.md");
  unlinkSync(join(d, "tmp.md"));
  const c = client();
  const repo = await repoOf(d, c);
  const s = await c.status(repo);
  assert.ok(byPath(s.changes, "tmp.md"), JSON.stringify(s.changes));
  const r = await c.commit(repo, s.changes, "skip vanished");
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /Committed 1 change\./);
  assert.deepEqual(headFiles(d), ["a.md"]);
  assert.equal(git(d, "status", "--porcelain").trim(), "");
});

test("commit: only an AD entry picked gives a clear failure and no commit", async () => {
  const d = makeRepo({ "a.md": "a" });
  write(d, { "tmp.md": "t" });
  git(d, "add", "tmp.md");
  unlinkSync(join(d, "tmp.md"));
  const c = client();
  const repo = await repoOf(d, c);
  const r = await c.commit(repo, (await c.status(repo)).changes, "nothing");
  assert.equal(r.ok, false);
  assert.match(r.message, /nothing left to commit/i);
  assert.equal(commitCount(d), 1);
});

test("commit: empty or whitespace message refused without committing", async () => {
  const d = makeRepo({ "a.md": "a" });
  write(d, { "a.md": "a2" });
  const c = client();
  const repo = await repoOf(d, c);
  const s = await c.status(repo);
  for (const m of ["", "   \n\t"]) {
    const r = await c.commit(repo, s.changes, m);
    assert.equal(r.ok, false);
  }
  assert.equal(commitCount(d), 1);
});

test("commit: message beginning with '-' and containing a newline is stored intact", async () => {
  const d = makeRepo({ "a.md": "a" });
  write(d, { "a.md": "a2" });
  const c = client();
  const repo = await repoOf(d, c);
  const msg = "-n starts with dash\n\n# not a comment\nsecond line";
  const r = await c.commit(repo, (await c.status(repo)).changes, msg);
  assert.equal(r.ok, true, r.message);
  assert.equal(git(d, "log", "-1", "--format=%B").replace(/\n+$/, ""), msg);
});

test("commit: a file named -weird.md and names with quotes/unicode commit", async () => {
  const d = makeRepo({ "a.md": "a" });
  write(d, { "-weird.md": "w", ...QUOTED, "my notes é.md": "n" });
  const c = client();
  const repo = await repoOf(d, c);
  const r = await c.commit(repo, (await c.status(repo)).changes, "odd names");
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(headFiles(d).sort(), ["-weird.md", ...Object.keys(QUOTED), "my notes é.md"].sort());
});

test("commit: glob characters are literal", { skip: WIN && "`*` is not a valid file name on Windows" }, async () => {
  const d = makeRepo({ "a.md": "a" });
  write(d, { "*.md": "star", "b.md": "b" });
  const c = client();
  const repo = await repoOf(d, c);
  const star = byPath((await c.status(repo)).changes, "*.md");
  assert.ok(star);
  const r = await c.commit(repo, [star], "star");
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(headFiles(d), ["*.md"]);
});

// ---------- no-commit repo ----------

test("no-commit repo: status, diff of untracked, first commit, log", async () => {
  const d = makeRepo();
  write(d, { "hello.md": "hello\n" });
  const c = client();
  const repo = await repoOf(d, c);
  const s = await c.status(repo);
  assert.equal(s.branch.oid, null);
  const ch = byPath(s.changes, "hello.md");
  assert.ok(ch);
  assert.match(await c.diff(repo, ch), /^\+hello$/m);
  assert.deepEqual(await c.log(repo), []);
  const r = await c.commit(repo, s.changes, "first");
  assert.equal(r.ok, true, r.message);
  const log = await c.log(repo);
  assert.equal(log.length, 1);
  assert.equal(log[0].subject, "first");
  assert.equal(log[0].author, "Test Author");
});

test("no-commit repo: diff of a staged (added) file", async () => {
  const d = makeRepo();
  write(d, { "s.md": "staged\n" });
  git(d, "add", "s.md");
  const c = client();
  const repo = await repoOf(d, c);
  const ch = byPath((await c.status(repo)).changes, "s.md");
  assert.ok(ch);
  assert.match(await c.diff(repo, ch), /^\+staged$/m);
});

// ---------- diff ----------

test("diff: tracked modified file", async () => {
  const d = makeRepo({ "a.md": "old\n" });
  write(d, { "a.md": "new\n" });
  const c = client();
  const repo = await repoOf(d, c);
  const out = await c.diff(repo, byPath((await c.status(repo)).changes, "a.md")!);
  assert.match(out, /^-old$/m);
  assert.match(out, /^\+new$/m);
});

test("diff: binary files, tracked and untracked", async () => {
  const d = makeRepo({ "img.png": Buffer.from([0, 1, 2, 3, 0, 255]) });
  write(d, { "img.png": Buffer.from([0, 9, 9, 9, 0, 254]), "new.bin": Buffer.from([0, 0, 1, 0]) });
  const c = client();
  const repo = await repoOf(d, c);
  const s = await c.status(repo);
  assert.equal(await c.diff(repo, byPath(s.changes, "img.png")!), "binary file, no diff");
  assert.equal(await c.diff(repo, byPath(s.changes, "new.bin")!), "binary file, no diff");
});

test("diff: 300 KB text diff is truncated with a note", async () => {
  const d = makeRepo({ "big.md": "x\n" });
  write(d, { "big.md": "line of text number padding padding\n".repeat(Math.ceil(300 * 1024 / 36)) });
  const c = client();
  const repo = await repoOf(d, c);
  const out = await c.diff(repo, byPath((await c.status(repo)).changes, "big.md")!);
  assert.ok(out.length <= 200 * 1024 + 200, `length ${out.length}`);
  assert.match(out, /truncated/i);
});

test("diff: names with spaces, quotes, unicode and leading dash", async () => {
  const d = makeRepo({ "my notes é.md": "old\n", "-weird.md": "old\n" });
  write(d, { "my notes é.md": "new\n", "-weird.md": "new\n", ...(WIN ? {} : { 'a "q".md': "q\n" }) });
  const c = client();
  const repo = await repoOf(d, c);
  const s = await c.status(repo);
  for (const p of ["my notes é.md", "-weird.md"]) assert.match(await c.diff(repo, byPath(s.changes, p)!), /^\+new$/m, p);
  if (!WIN) assert.match(await c.diff(repo, byPath(s.changes, 'a "q".md')!), /^\+q$/m);
});

// ---------- operation in progress ----------

function spy(): { run: GitRunner; calls: string[][] } {
  const calls: string[][] = [];
  return { calls, run: (args, o) => { calls.push(args); return nodeGitRunner(args, o); } };
}

test("operation: mid-merge disables commit and pull without invoking them", async () => {
  const d = makeRepo({ "a.md": "a" });
  write(d, { "a.md": "a2" });
  const sp = spy();
  const c = client(async () => "merge", sp.run);
  const repo = await repoOf(d, c);
  const s = await c.status(repo);
  assert.equal(s.operation, "merge");
  sp.calls.length = 0;
  const cr = await c.commit(repo, s.changes, "msg");
  assert.equal(cr.ok, false);
  assert.match(cr.message, /terminal/i);
  const pr = await c.pull(repo);
  assert.equal(pr.ok, false);
  assert.match(pr.message, /terminal/i);
  assert.ok(!sp.calls.some((a) => a.includes("commit") || a.includes("pull") || a.includes("add")), JSON.stringify(sp.calls));
  assert.equal(commitCount(d), 1);
});

// ---------- push / pull ----------

function withRemote() {
  const base = tmp();
  const remote = join(base, "remote.git");
  git(base, "init", "-q", "--bare", "-b", "main", "remote.git");
  const a = makeRepo({ "a.md": "a\n" }, join(base, "a"));
  git(a, "remote", "add", "origin", remote);
  git(a, "push", "-q", "-u", "origin", "main");
  const b = join(base, "b");
  git(base, "clone", "-q", remote, "b");
  git(b, "config", "user.name", "Other");
  git(b, "config", "user.email", "other@example.com");
  return { remote, a, b };
}

const rev = (dir: string, ref = "HEAD") => git(dir, "rev-parse", ref).trim();

test("push: succeeds and remote has the commit", async () => {
  const { remote, a } = withRemote();
  write(a, { "a.md": "a2\n" });
  const c = client();
  const repo = await repoOf(a, c);
  assert.equal((await c.commit(repo, (await c.status(repo)).changes, "edit")).ok, true);
  const r = await c.push(repo);
  assert.equal(r.ok, true, r.message);
  assert.equal(rev(remote, "main"), rev(a));
});

test("push: branch without upstream is refused, nothing pushed", async () => {
  const { remote, a } = withRemote();
  git(a, "checkout", "-q", "-b", "feature");
  write(a, { "f.md": "f\n" });
  const sp = spy();
  const c = client(noOp, sp.run);
  const repo = await repoOf(a, c);
  assert.equal((await c.commit(repo, (await c.status(repo)).changes, "feat")).ok, true);
  sp.calls.length = 0;
  const r = await c.push(repo);
  assert.equal(r.ok, false);
  assert.match(r.message, /upstream/i);
  assert.ok(!sp.calls.some((x) => x.includes("push")), JSON.stringify(sp.calls));
  assert.equal(git(remote, "branch", "--list", "feature").trim(), "");
});

test("pull: fast-forwards when the remote is ahead", async () => {
  const { a, b } = withRemote();
  write(b, { "b.md": "b\n" });
  git(b, "add", "-A");
  git(b, "commit", "-q", "-m", "from b");
  git(b, "push", "-q");
  const c = client();
  const r = await c.pull(await repoOf(a, c));
  assert.equal(r.ok, true, r.message);
  assert.equal(rev(a), rev(b));
});

test("pull: diverged history fails with git's message and HEAD unchanged; ahead/behind after fetch", async () => {
  const { a, b } = withRemote();
  write(b, { "b.md": "b\n" });
  git(b, "add", "-A");
  git(b, "commit", "-q", "-m", "from b");
  git(b, "push", "-q");
  write(a, { "local.md": "l\n" });
  git(a, "add", "-A");
  git(a, "commit", "-q", "-m", "local");
  const before = rev(a);
  const c = client();
  const repo = await repoOf(a, c);
  git(a, "fetch", "-q");
  const s = await c.status(repo);
  assert.equal(s.branch.ahead, 1);
  assert.equal(s.branch.behind, 1);
  assert.equal(s.branch.upstream, "origin/main");
  const r = await c.pull(repo);
  assert.equal(r.ok, false);
  assert.match(r.message, /fast-forward/i);
  assert.equal(rev(a), before);
});

test("push: timeout message mentions waiting for authentication", async () => {
  const fake: GitRunner = async (args): Promise<GitOutput> => {
    if (args.includes("push")) return { stdout: "", stderr: "", code: null, timedOut: true };
    return { stdout: "origin/main\n", stderr: "", code: 0, timedOut: false };
  };
  const repo: RepoRef = { cwd: "/nowhere", root: "/nowhere", prefix: "", gitDir: "/nowhere/.git", label: "Book" };
  const r = await new GitClient(fake, noOp).push(repo);
  assert.equal(r.ok, false);
  assert.match(r.message, /waiting for authentication/);
});

// ---------- log ----------

test("log: newest first, default limit 20, n respected", async () => {
  const d = makeRepo({ "a.md": "0" });
  for (let i = 1; i <= 22; i++) { write(d, { "a.md": String(i) }); git(d, "commit", "-q", "-am", `c${i}`); }
  const c = client();
  const repo = await repoOf(d, c);
  const log = await c.log(repo);
  assert.equal(log.length, 20);
  assert.equal(log[0].subject, "c22");
  assert.equal((await c.log(repo, 3)).length, 3);
});

test("log: runs with log.showSignature=false so signature output cannot corrupt parsing", async () => {
  const d = makeRepo({ "a.md": "0" });
  const sp = spy();
  const c = client(noOp, sp.run);
  const repo = await repoOf(d, c);
  git(d, "config", "log.showSignature", "true");
  assert.equal((await c.log(repo)).length, 1);
  const call = sp.calls.find((a) => a.includes("log"));
  assert.ok(call);
  const i = call.indexOf("log");
  const cfg = call.findIndex((x, j) => j > 0 && call[j - 1] === "-c" && x === "log.showSignature=false");
  assert.ok(cfg >= 0 && cfg < i, JSON.stringify(call));
});
