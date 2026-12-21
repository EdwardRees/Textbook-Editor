import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build, leakCheck, processChapter, validate } from "../src/compiler/index.ts";
import { git } from "./helpers/nodeGitRunner.ts";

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
  const html = (e: string) => fs.readFileSync(path.join(root, "build", e, "book/ch02-loops/index.html"), "utf8");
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
  const f = path.join(root, "build/student/book/ch01-intro/index.html");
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
  const f = path.join(stud, "src/ch01-intro/README.md");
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
  fs.writeFileSync(path.join(root, "build/student/src/ch02-loops/README.md"), "result += n");
  build({ root, mdbook: false, clean: false });
  const s = (e: string, f: string) => fs.readFileSync(path.join(root, "build", e, "src", f), "utf8");
  assert.match(s("student", "ch01-intro/README.md"), /NEW-TEXT/);
  assert.ok(!s("student", "ch02-loops/README.md").includes("result += n"));
  assert.ok(s("instructor", "ch02-loops/README.md").includes("result += n"));
});

test("validate: orphan folders, duplicate listing, shared prefixes, missing chapter.md", () => {
  const root = tmpProject();
  const w = (f: string, c: string) => {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), c);
  };
  w("chapters/ch03-orphan/chapter.md", "# Orphan\n");
  w("chapters/ch02-more/chapter.md", "# More\n{{exercise ch02/ex1}}\n");
  fs.writeFileSync(path.join(root, "book.toml"), '[book]\ntitle = "T"\n[textbook]\nchapters = ["ch01-intro", "ch02-loops", "ch02-more", "ch01-intro", "ch09-gone"]\n');
  const issues = validate(root);
  const has = (re: RegExp, level?: string) => issues.some((i) => re.test(i.message) && (!level || i.level === level));
  assert.ok(has(/"ch03-orphan" is not listed/, "warning"));
  assert.ok(has(/"ch01-intro" is listed more than once/, "error"));
  assert.ok(has(/ch02-loops, ch02-more share the prefix "ch02"/, "warning"));
  assert.ok(has(/"ch02\/ex1" is ambiguous/, "error"));
  assert.ok(has(/"ch09-gone" listed in book.toml has no/, "error"));
});

test("validate: orphan alone is only a warning and build still succeeds", () => {
  const root = tmpProject();
  fs.mkdirSync(path.join(root, "chapters/ch07-draft"), { recursive: true });
  const issues = validate(root);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].level, "warning");
  assert.ok(build({ root, mdbook: false }).ok);
});

test("code folder: copied beside and inside src, includes resolve from chapter folders, missing include warns, stale copy removed", () => {
  const root = tmpProject();
  fs.mkdirSync(path.join(root, "code/sub"), { recursive: true });
  fs.writeFileSync(path.join(root, "code/sub/a.py"), "print('A')\n");
  // chapters are built as src/<slug>/README.md, so both ../code (src/code) and ../../code (beside src) resolve
  fs.writeFileSync(path.join(root, "chapters/ch01-intro/chapter.md"), "# Intro\n\n{{#include ../code/sub/a.py}}\n{{#include ../../code/sub/a.py:2}}\n{{#include ../../code/nope.py}}\n{{#include ../../snippets/old.py}}\n{{#include https-ish/x.py}}\n");
  const issues = validate(root);
  const missing = issues.filter((i) => /does not exist/.test(i.message)).map((i) => i.message);
  assert.equal(missing.length, 2, missing.join("\n"));
  assert.match(missing[0], /code\/nope\.py/);
  assert.match(missing[1], /snippets\/old\.py/);
  assert.ok(issues.every((i) => i.level !== "error"));
  fs.writeFileSync(path.join(root, "chapters/ch01-intro/chapter.md"), "# Intro\n\n```python\n{{#include ../../code/sub/a.py}}\n```\n");
  const r = build({ root, mdbook: true });
  assert.ok(r.ok, JSON.stringify(r.issues));
  for (const ed of ["student", "instructor"]) {
    assert.ok(fs.existsSync(path.join(root, "build", ed, "code/sub/a.py")));
    assert.ok(fs.existsSync(path.join(root, "build", ed, "src/code/sub/a.py")));
    assert.match(fs.readFileSync(path.join(root, "build", ed, "book/ch01-intro/index.html"), "utf8"), /print\(.*A.*\)/);
  }
  fs.rmSync(path.join(root, "code"), { recursive: true });
  build({ root, mdbook: false, clean: false });
  assert.ok(!fs.existsSync(path.join(root, "build/student/code")));
  assert.ok(!fs.existsSync(path.join(root, "build/student/src/code")));
});

test("a chapter named like a code folder is rejected", () => {
  const root = tmpProject();
  fs.mkdirSync(path.join(root, "chapters/code"), { recursive: true });
  fs.writeFileSync(path.join(root, "chapters/code/chapter.md"), "# Code\n");
  fs.writeFileSync(path.join(root, "book.toml"), '[book]\ntitle = "T"\n[textbook]\nchapters = ["code"]\n');
  assert.ok(validate(root).some((i) => i.level === "error" && /reserved/.test(i.message)));
});

test("drafts: outline-only chapters and sections validate, build as [Title](), and become real pages once written", () => {
  const root = tmpProject();
  const toml = fs.readFileSync(path.join(root, "book.toml"), "utf8");
  fs.writeFileSync(
    path.join(root, "book.toml"),
    toml.replace(/\n*$/, "\n") + '\n[textbook.drafts]\nboolean-algebra = "Boolean Algebra"\n"ch01-intro/loops" = "Loops"\n',
  );
  // list them: a draft chapter at the end of the first part, a draft section under ch01-intro
  const cfgText = fs.readFileSync(path.join(root, "book.toml"), "utf8");
  fs.writeFileSync(path.join(root, "book.toml"), cfgText.replace(/chapters = \[/, 'chapters = ["boolean-algebra", ').replace(/^ch01-intro = \[/m, 'ch01-intro = ["loops", '));
  assert.deepEqual(validate(root).filter((i) => i.level === "error"), [], "listed drafts are not missing files");
  const r = build({ root, mdbook: true });
  assert.ok(r.ok, JSON.stringify(r.issues));
  for (const ed of ["student", "instructor"]) {
    const sum = fs.readFileSync(path.join(root, "build", ed, "src/SUMMARY.md"), "utf8");
    assert.match(sum, /^- \[Boolean Algebra\]\(\)$/m);
    assert.match(sum, /^ {2}- \[Loops\]\(\)$/m);
    assert.ok(!fs.existsSync(path.join(root, "build", ed, "src/boolean-algebra/README.md")));
    assert.ok(!fs.existsSync(path.join(root, "build", ed, "src/ch01-intro/loops.md")));
  }
  // a listed chapter with neither a file nor a draft entry is still an error
  fs.writeFileSync(path.join(root, "book.toml"), fs.readFileSync(path.join(root, "book.toml"), "utf8").replace('boolean-algebra = "Boolean Algebra"\n', ""));
  assert.ok(validate(root).some((i) => i.level === "error" && /boolean-algebra/.test(i.message)));
  // writing the file turns the draft into a normal page, even with the stale draft entry still in book.toml
  fs.writeFileSync(path.join(root, "book.toml"), fs.readFileSync(path.join(root, "book.toml"), "utf8").replace('[textbook.drafts]\n', '[textbook.drafts]\nboolean-algebra = "Boolean Algebra"\n'));
  fs.mkdirSync(path.join(root, "chapters/boolean-algebra"), { recursive: true });
  fs.writeFileSync(path.join(root, "chapters/boolean-algebra/chapter.md"), "# Boolean Algebra\n\nAND, OR, NOT.\n");
  fs.writeFileSync(path.join(root, "chapters/ch01-intro/loops.md"), "# Loops\n\nRepeat.\n");
  const r2 = build({ root, mdbook: false });
  assert.ok(r2.ok, JSON.stringify(r2.issues));
  const sum2 = fs.readFileSync(path.join(root, "build/student/src/SUMMARY.md"), "utf8");
  assert.match(sum2, /\[Boolean Algebra\]\(boolean-algebra\/README\.md\)/);
  assert.match(sum2, /\[Loops\]\(ch01-intro\/loops\.md\)/);
});

const withSections = (list: string[], files: Record<string, string> = {}) => {
  const root = tmpProject();
  fs.rmSync(path.join(root, "chapters/ch01-intro/why-python.md"));
  fs.rmSync(path.join(root, "chapters/ch01-intro/why-python"), { recursive: true, force: true });
  const toml = fs.readFileSync(path.join(root, "book.toml"), "utf8");
  fs.writeFileSync(path.join(root, "book.toml"), toml.replace(/^ch01-intro = .*$/m, `ch01-intro = ${JSON.stringify(list)}`));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, "chapters/ch01-intro", rel)), { recursive: true });
    fs.writeFileSync(path.join(root, "chapters/ch01-intro", rel), text);
  }
  return root;
};

test("nested sections: a parent-first list validates cleanly", () => {
  const root = withSections(["a", "a/x"], { "a.md": "# A\n", "a/x.md": "# X\n" });
  assert.deepEqual(validate(root), []);
});

test("nested sections: a child needs its parent listed before it", () => {
  const files = { "a.md": "# A\n", "a/x.md": "# X\n" };
  for (const list of [["a/x"], ["a/x", "a"]]) {
    const errs = validate(withSections(list, files)).filter((i) => i.level === "error");
    assert.ok(errs.some((i) => /parent "a"/.test(i.message)), JSON.stringify(errs));
  }
});

test("nested sections: a child must directly follow its parent", () => {
  const files = { "a.md": "# A\n", "b.md": "# Bee\n", "a/b.md": "# Beta\n", "a/x.md": "# X\n", "b/y.md": "# Y\n" };
  const errs = validate(withSections(["a", "b", "a/b"], files)).filter((i) => i.level === "error");
  assert.equal(errs.length, 1, JSON.stringify(errs));
  assert.match(errs[0].message, /"a\/b".*parent "a".*directly follow/);
  assert.deepEqual(validate(withSections(["a", "a/x", "b", "b/y"], files)).filter((i) => i.level === "error"), []);
});

test("nested sections: nothing may nest under a top-level exercises section", () => {
  const files = { "exercises.md": "# Exercises\n", "exercises/x.md": "# X\n" };
  const errs = validate(withSections(["exercises", "exercises/x"], files)).filter((i) => i.level === "error");
  assert.equal(errs.length, 1, JSON.stringify(errs));
  assert.match(errs[0].message, /"exercises\/x".*exercises/);
  assert.match(errs[0].message, /exercises folder/);
  assert.deepEqual(validate(withSections(["exercises"], { "exercises.md": "# Exercises\n" })), []);
});

test("nested sections: a page without a heading is titled by its leaf name", () => {
  const root = withSections(["a", "a/x"], { "a.md": "# A\n", "a/x.md": "no heading\n" });
  const res = build({ root, editions: ["student"], mdbook: false });
  assert.deepEqual(res.issues.filter((i) => i.level === "error"), []);
  const sum = fs.readFileSync(path.join(root, "build/student/src/SUMMARY.md"), "utf8");
  assert.match(sum, /^ {4}- \[x\]\(ch01-intro\/a\/x\.md\)$/m);
});

test("nested sections: reserved segments are not allowed", () => {
  const issues = validate(withSections(["a", "a/readme"], { "a.md": "# A\n" }));
  assert.ok(issues.some((i) => i.level === "error" && /not allowed/.test(i.message)));
});

test("nested sections: unlisted nested files warn, exercises/ and dot-folders are skipped", () => {
  const root = withSections(["a"], { "a.md": "# A\n", "a/zz.md": "# Z\n", "exercises/ignored.md": "x\n", ".hidden/h.md": "x\n" });
  const warns = validate(root).filter((i) => i.level === "warning");
  assert.equal(warns.length, 1, JSON.stringify(warns));
  assert.match(warns[0].message, /a\/zz\.md.* is not listed/);
});

test("nested sections: build writes nested pages, SUMMARY indents, prunes stale nested files", () => {
  const files = { "a.md": "# A\n", "a/x.md": "# X\n\n{{#include ../../code/hello.py}}\n" };
  const root = withSections(["a", "a/x", "a/y"], files);
  fs.appendFileSync(path.join(root, "book.toml"), '\n[textbook.drafts]\n"ch01-intro/a/y" = "Y"\n');
  const res = build({ root, editions: ["student"], mdbook: false });
  assert.deepEqual(res.issues, []);
  const out = path.join(root, "build/student/src");
  assert.ok(fs.existsSync(path.join(out, "ch01-intro/a.md")));
  assert.ok(fs.existsSync(path.join(out, "ch01-intro/a/x.md")));
  const sum = fs.readFileSync(path.join(out, "SUMMARY.md"), "utf8");
  assert.match(sum, /^ {2}- \[A\]\(ch01-intro\/a\.md\)$/m);
  assert.match(sum, /^ {4}- \[X\]\(ch01-intro\/a\/x\.md\)$/m);
  assert.match(sum, /^ {4}- \[Y\]\(\)$/m);

  // rename x away: remove from list and files
  const toml = fs.readFileSync(path.join(root, "book.toml"), "utf8");
  fs.writeFileSync(path.join(root, "book.toml"), toml.replace(JSON.stringify(["a", "a/x", "a/y"]), JSON.stringify(["a", "a/y"])));
  fs.rmSync(path.join(root, "chapters/ch01-intro/a/x.md"));
  const res2 = build({ root, editions: ["student"], mdbook: false, clean: false });
  assert.deepEqual(res2.issues.filter((i) => i.level === "error"), []);
  assert.ok(!fs.existsSync(path.join(out, "ch01-intro/a/x.md")));
  assert.ok(!fs.existsSync(path.join(out, "ch01-intro/a")));
  assert.ok(fs.existsSync(path.join(out, "ch01-intro/a.md")));
});

test("clean build keeps a nested build/<edition> .git directory (and its commits) but removes stale files", () => {
  const root = tmpProject();
  build({ root, mdbook: false });
  const stud = path.join(root, "build/student");
  git(stud, "init", "-q", "-b", "main");
  git(stud, "add", "-A");
  git(stud, "commit", "-q", "-m", "published");
  const head = git(stud, "rev-parse", "HEAD").trim();
  fs.writeFileSync(path.join(stud, "src/stale.md"), "result += n");
  fs.writeFileSync(path.join(stud, "stale.txt"), "x");
  const r = build({ root, mdbook: false });
  assert.ok(r.ok, JSON.stringify(r.issues));
  assert.ok(fs.statSync(path.join(stud, ".git")).isDirectory());
  assert.equal(git(stud, "rev-parse", "HEAD").trim(), head);
  assert.ok(!fs.existsSync(path.join(stud, "src/stale.md")));
  assert.ok(!fs.existsSync(path.join(stud, "stale.txt")));
  assert.ok(fs.existsSync(path.join(stud, "src/SUMMARY.md")));
  assert.ok(fs.existsSync(path.join(stud, "book.toml")));
});

test("clean build keeps a .git file (worktree/submodule style); works when build/<edition> is missing or plain", () => {
  const root = tmpProject();
  const stud = path.join(root, "build/student");
  const inst = path.join(root, "build/instructor");
  assert.ok(build({ root, mdbook: false }).ok); // build/ does not exist yet
  fs.writeFileSync(path.join(stud, ".git"), "gitdir: /elsewhere/.git/worktrees/student\n");
  fs.writeFileSync(path.join(stud, "stale.txt"), "x");
  fs.writeFileSync(path.join(inst, "stale.txt"), "x"); // plain dir, no .git
  assert.ok(build({ root, mdbook: false }).ok);
  assert.equal(fs.readFileSync(path.join(stud, ".git"), "utf8"), "gitdir: /elsewhere/.git/worktrees/student\n");
  assert.ok(!fs.existsSync(path.join(stud, "stale.txt")));
  assert.ok(!fs.existsSync(path.join(inst, "stale.txt")));
  assert.ok(!fs.existsSync(path.join(inst, ".git")));
  assert.ok(fs.existsSync(path.join(inst, "src/SUMMARY.md")));
});
