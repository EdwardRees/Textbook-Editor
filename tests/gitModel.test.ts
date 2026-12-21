import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LOG_FORMAT, capList, committable, describeFailure, friendlyLabel, gitCandidates, parseLog, parseStatusV2,
} from "../app/src/lib/gitModel.ts";

const OID = "a".repeat(40);
const Z = "\0";
const hdr = (extra: string[] = []) =>
  [`# branch.oid ${OID}`, "# branch.head main", "# branch.upstream origin/main", "# branch.ab +2 -1", ...extra];
const join = (...recs: string[]) => recs.join(Z) + Z;
const sub = "N...";
const rest = `100644 100644 100644 ${OID} ${OID}`;

test("parseStatusV2 header", () => {
  const r = parseStatusV2(join(...hdr()));
  assert.deepEqual(r.branch, { head: "main", detached: false, oid: OID, upstream: "origin/main", ahead: 2, behind: 1 });
  assert.deepEqual(r.changes, []);
});

test("parseStatusV2 ordinary, staged add, both", () => {
  const r = parseStatusV2(join(...hdr([`1 .M ${sub} ${rest} a.md`, `1 A. ${sub} ${rest} b.md`, `1 MM ${sub} ${rest} c.md`, `1 .D ${sub} ${rest} d.md`])));
  assert.deepEqual(r.changes, [
    { path: "a.md", kind: "modified", staged: false, unstaged: true },
    { path: "b.md", kind: "added", staged: true, unstaged: false },
    { path: "c.md", kind: "modified", staged: true, unstaged: true },
    { path: "d.md", kind: "deleted", staged: false, unstaged: true },
  ]);
});

test("parseStatusV2 rename consumes orig path record", () => {
  const r = parseStatusV2(join(...hdr([`2 R. ${sub} ${rest} R100 new.md`, "old.md", `? x.md`])));
  assert.deepEqual(r.changes, [
    { path: "new.md", origPath: "old.md", kind: "renamed", staged: true, unstaged: false },
    { path: "x.md", kind: "untracked", staged: false, unstaged: true },
  ]);
});

test("parseStatusV2 untracked, conflicted, typechange", () => {
  const r = parseStatusV2(join(...hdr(["? u.md", `u UU ${sub} 100644 100644 100644 100644 ${OID} ${OID} ${OID} z.md`, `1 T. ${sub} ${rest} t.md`])));
  assert.deepEqual(r.changes, [
    { path: "u.md", kind: "untracked", staged: false, unstaged: true },
    { path: "z.md", kind: "conflicted", staged: false, unstaged: true },
    { path: "t.md", kind: "typechange", staged: true, unstaged: false },
  ]);
});

test("parseStatusV2 detached and initial", () => {
  const r = parseStatusV2(join("# branch.oid (initial)", "# branch.head (detached)"));
  assert.deepEqual(r.branch, { head: null, detached: true, oid: null, upstream: null, ahead: 0, behind: 0 });
});

test("parseStatusV2 spaces, unicode, quotes round-trip", () => {
  const p = 'caf\u00e9 notes "q".md';
  const r = parseStatusV2(join(...hdr([`1 .M ${sub} ${rest} ${p}`, `? ${p}2`])));
  assert.equal(r.changes[0].path, p);
  assert.equal(r.changes[1].path, p + "2");
});

test("parseLog", () => {
  const rec = (h: string, s: string) => [h, "Ann", "2026-01-02T03:04:05+00:00", s].join("\x1f") + "\x1e";
  const h1 = "1234567890abcdef".repeat(2) + "12345678";
  const out = rec(h1, "fix | pipe") + "\n" + rec("b".repeat(40), "second");
  const c = parseLog(out);
  assert.equal(c.length, 2);
  assert.deepEqual(c[0], { hash: h1, short: h1.slice(0, 7), author: "Ann", date: "2026-01-02T03:04:05+00:00", subject: "fix | pipe" });
  assert.equal(c[1].subject, "second");
  assert.deepEqual(parseLog(""), []);
  assert.equal(LOG_FORMAT, "--format=%H%x1f%an%x1f%aI%x1f%s%x1e");
});

test("capList", () => {
  const items = Array.from({ length: 600 }, (_, i) => i);
  const r = capList(items);
  assert.equal(r.shown.length, 500);
  assert.equal(r.hidden, 100);
  assert.deepEqual(capList([1, 2], 5), { shown: [1, 2], hidden: 0 });
});

test("friendlyLabel", () => {
  const t = (s: string) => (s === "why-python" ? "Why Python" : undefined);
  assert.equal(friendlyLabel("chapters/why-python/chapter.md", t), "Why Python");
  assert.equal(friendlyLabel("chapters/why-python/history.md", t), "Why Python \u203a history");
  assert.equal(friendlyLabel("chapters/why-python/exercises/ex1.py", t), null);
  assert.equal(friendlyLabel("README.md", t), null);
});

test("gitCandidates", () => {
  assert.deepEqual(gitCandidates("/Users/x"), ["/opt/homebrew/bin/git", "/usr/local/bin/git", "/usr/bin/git"]);
  assert.deepEqual(gitCandidates("/Users/x", "/my/git"), ["/my/git", "/opt/homebrew/bin/git", "/usr/local/bin/git", "/usr/bin/git"]);
});

test("describeFailure", () => {
  assert.match(describeFailure({ stderr: "", stdout: "", code: null, timedOut: true }), /waiting for authentication/);
  assert.equal(describeFailure({ stderr: " fatal: no \n", stdout: "o", code: 128, timedOut: false }), "fatal: no");
  assert.equal(describeFailure({ stderr: "", stdout: " out \n", code: 1, timedOut: false }), "out");
  assert.equal(describeFailure({ stderr: "", stdout: "", code: 3, timedOut: false }), "git exited with code 3");
});

test("committable: conflicted entries and embedded repos (path ending in /) cannot be ticked", () => {
  const c = (path: string, kind: "modified" | "conflicted" | "untracked") => ({ path, kind, staged: false, unstaged: true });
  assert.equal(committable(c("a.md", "modified")), true);
  assert.equal(committable(c("n.md", "untracked")), true);
  assert.equal(committable(c("a.md", "conflicted")), false);
  assert.equal(committable(c("sub/", "untracked")), false);
});
