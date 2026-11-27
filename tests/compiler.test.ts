import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build, leakCheck, processChapter, validate } from "../src/compiler/index.ts";

const example = path.resolve("example");
const tmpProject = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "tb-"));
  fs.cpSync(example, d, { recursive: true, filter: (s) => !s.includes(`${path.sep}build`) });
  return d;
};
const none = () => null;

test("instructor blocks: stripped for student, labelled for instructor", () => {
  const src = "a\n:::instructor\nsecret\n:::\nb";
  assert.equal(processChapter(src, "student", none).text, "a\nb");
  assert.match(processChapter(src, "instructor", none).text, /> secret/);
});

test("markers inside code fences are untouched", () => {
  const src = "```md\n:::instructor\nx\n:::\n```";
  assert.equal(processChapter(src, "student", none).text, src);
});

test("unclosed instructor block is an error", () => {
  assert.equal(processChapter(":::instructor\nx", "student", none).issues.length, 1);
});

test("broken exercise reference is reported", () => {
  const r = processChapter("{{exercise ch9/ex1}}", "student", none);
  assert.match(r.issues[0].message, /broken exercise reference/);
});

test("example project validates cleanly", () => {
  assert.deepEqual(validate(example), []);
});

test("student build contains no solution; instructor does; leak check passes", () => {
  const root = tmpProject();
  const r = build({ root, mdbook: true });
  assert.ok(r.ok, JSON.stringify(r.issues));
  const html = (e: string) => fs.readFileSync(path.join(root, "build", e, "book/ch02-loops.html"), "utf8");
  assert.ok(!html("student").includes("result += n"));
  assert.ok(!html("student").includes("Pace tip"));
  assert.ok(html("student").includes("your code here"));
  assert.ok(html("instructor").includes("result +="));
  assert.ok(html("instructor").includes("Pace tip"));
  assert.deepEqual(leakCheck(root), []);
});

test("leak check catches a leaked solution and custom markers", () => {
  const root = tmpProject();
  build({ root, mdbook: true });
  const f = path.join(root, "build/student/book/ch01-intro.html");
  fs.appendFileSync(f, "<pre>for n in nums:\n    result += n</pre> INSTRUCTOR-ONLY");
  const msgs = leakCheck(root).map((i) => i.message).join("\n");
  assert.match(msgs, /solution code from ch02-loops\/ex1/);
  assert.match(msgs, /INSTRUCTOR-ONLY/);
});

test("missing solution is a validation error and blocks the build", () => {
  const root = tmpProject();
  fs.rmSync(path.join(root, "chapters/ch02-loops/exercises/ex1/solution.py"));
  assert.ok(validate(root).some((i) => /solution/.test(i.message)));
  assert.equal(build({ root, mdbook: false }).ok, false);
});

test("clean:false updates in place, keeps the directory, removes stale chapter files", () => {
  const root = tmpProject();
  build({ root, mdbook: false });
  const stud = path.join(root, "build/student");
  const marker = path.join(stud, "keep.marker"); // lives outside src: must survive
  fs.writeFileSync(marker, "x");
  const stale = path.join(stud, "src/old-chapter.md");
  fs.writeFileSync(stale, "# old solution leak: result += n");
  const ino = fs.statSync(stud).ino;
  const f = path.join(stud, "src/ch01-intro.md");
  const m1 = fs.statSync(f).mtimeMs;
  const r = build({ root, mdbook: false, clean: false });
  assert.ok(r.ok);
  assert.equal(fs.statSync(stud).ino, ino);
  assert.ok(fs.existsSync(marker));
  assert.ok(!fs.existsSync(stale));
  assert.equal(fs.statSync(f).mtimeMs, m1, "unchanged files are not rewritten");
});

test("clean:false picks up edits and never leaves solutions in student", () => {
  const root = tmpProject();
  build({ root, mdbook: false });
  const chap = path.join(root, "chapters/ch01-intro/chapter.md");
  fs.appendFileSync(chap, "\nNEW-TEXT\n");
  // simulate a stale solution sitting in student src
  fs.writeFileSync(path.join(root, "build/student/src/ch02-loops.md"), "result += n");
  build({ root, mdbook: false, clean: false });
  const s = (e: string, f: string) => fs.readFileSync(path.join(root, "build", e, "src", f), "utf8");
  assert.match(s("student", "ch01-intro.md"), /NEW-TEXT/);
  assert.ok(!s("student", "ch02-loops.md").includes("result += n"));
  assert.ok(s("instructor", "ch02-loops.md").includes("result += n"));
});

test("validate: orphan folders, duplicate listing, shared prefixes, missing chapter.md", () => {
  const root = tmpProject();
  const w = (f: string, c: string) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), c);
  };
  w("chapters/ch03-orphan/chapter.md", "# Orphan\n");
  w("chapters/ch02-more/chapter.md", "# More\n{{exercise ch02/ex1}}\n");
  fs.writeFileSync(path.join(root, "book.yaml"), "title: T\nchapters: [ch01-intro, ch02-loops, ch02-more, ch01-intro, ch09-gone]\n");
  const issues = validate(root);
  const has = (re: RegExp, level?: string) => issues.some((i) => re.test(i.message) && (!level || i.level === level));
  assert.ok(has(/"ch03-orphan" is not listed/, "warning"));
  assert.ok(has(/"ch01-intro" is listed more than once/, "error"));
  assert.ok(has(/ch02-loops, ch02-more share the prefix "ch02"/, "warning"));
  assert.ok(has(/"ch02\/ex1" is ambiguous/, "error"));
  assert.ok(has(/"ch09-gone" listed in book.yaml has no/, "error"));
});

test("validate: orphan alone is only a warning and build still succeeds", () => {
  const root = tmpProject();
  fs.mkdirSync(path.join(root, "chapters/ch07-draft"), { recursive: true });
  const issues = validate(root);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].level, "warning");
  assert.ok(build({ root, mdbook: false }).ok);
});
