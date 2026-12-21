import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyImport, build, needsImport, parseSummary, planImport, loadConfig, validate } from "../src/compiler/index.ts";

const SUMMARY = `# Summary

[Introduction](intro.md)

# User Guide

- [Installation](guide/install.md)
  - [Nested](guide/nested.md)
- [Draft]()
- [Web](https://example.com/x.md)
- [Missing](nope.md)

---

# Reference

1. [API](api.md#top)
- [Again](api.md)

---

[Contributors](contrib.md)
`;

function project(withToml = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-imp-"));
  const w = (f: string, c: string) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); };
  if (withToml) w("book.toml", '[book]\ntitle = "Guide" # keep\n\n[output.html]\ndefault-theme = "navy"\n');
  w("src/SUMMARY.md", SUMMARY);
  w("src/intro.md", "# Welcome\n\nHi\n");
  w("src/guide/install.md", "No heading here\n");
  w("src/guide/nested.md", "# Nested\n");
  w("src/api.md", "# API\n");
  w("src/contrib.md", "# Contributors\n");
  return root;
}

test("parseSummary: parts, prefix/suffix, drafts, separators", () => {
  const p = parseSummary(SUMMARY);
  assert.deepEqual(p.parts.map((x) => x.title), [undefined, "User Guide", "Reference", undefined]);
  assert.equal(p.entries.find((e) => e.title === "Draft")!.href, undefined);
  assert.equal(p.entries.find((e) => e.title === "Nested")!.depth, 1);
  assert.equal(p.entries.find((e) => e.title === "Contributors")!.partIndex, 3);
});

test("planImport: slugs, sections, warnings, duplicates", () => {
  const plan = planImport(project());
  assert.deepEqual(plan.parts, [
    { chapters: ["intro"] },
    { title: "User Guide", chapters: ["guide-install", "draft"] },
    { title: "Reference", chapters: ["api"] },
    { chapters: ["contrib"] },
  ]);
  assert.deepEqual(plan.sections, { "guide-install": ["nested"] });
  assert.deepEqual(plan.drafts, { draft: "Draft" });
  assert.ok(!plan.files.some((f) => f.slug === "draft"), "a draft gets no file");
  const w = plan.warnings.join("\n");
  assert.match(w, /Kept 1 draft entry with no file yet as outline-only \("Draft"\)/);
  assert.match(w, /external link "Web"/);
  assert.match(w, /src\/nope\.md does not exist/);
  assert.match(w, /duplicate entry for src\/api\.md/);
});

test("applyImport: copies chapters and sections, keeps src and book.toml content, config loads", () => {
  const root = project();
  assert.equal(needsImport(root), true);
  applyImport(root);
  assert.equal(fs.readFileSync(path.join(root, "chapters/intro/chapter.md"), "utf8"), "# Welcome\n\nHi\n");
  assert.equal(fs.readFileSync(path.join(root, "chapters/guide-install/chapter.md"), "utf8"), "# Installation\n\nNo heading here\n");
  assert.equal(fs.readFileSync(path.join(root, "chapters/guide-install/nested.md"), "utf8"), "# Nested\n");
  assert.ok(fs.existsSync(path.join(root, "src/intro.md")));
  const toml = fs.readFileSync(path.join(root, "book.toml"), "utf8");
  assert.match(toml, /title = "Guide" # keep/);
  assert.match(toml, /default-theme = "navy"/);
  const cfg = loadConfig(root);
  assert.equal(cfg.title, "Guide");
  assert.deepEqual(cfg.parts.map((p) => p.chapters), [["intro"], ["guide-install", "draft"], ["api"], ["contrib"]]);
  assert.deepEqual(cfg.sections, { "guide-install": ["nested"] });
  assert.equal(needsImport(root), false); // second run does nothing
});

test("applyImport: creates book.toml when missing; flat result stays flat", () => {
  const root = project(false);
  fs.writeFileSync(path.join(root, "src/SUMMARY.md"), "# Summary\n\n- [One](intro.md)\n- [Two](api.md)\n");
  applyImport(root);
  const cfg = loadConfig(root);
  assert.deepEqual(cfg.parts, [{ chapters: ["intro", "api"] }]);
  assert.match(fs.readFileSync(path.join(root, "book.toml"), "utf8"), /\[book\]/);
});

test("planImport never overwrites an existing chapter folder and stays inside src/", () => {
  const root = project();
  fs.mkdirSync(path.join(root, "chapters/api"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/SUMMARY.md"), "- [API](api.md)\n- [Escape](../book.toml)\n");
  const plan = planImport(root);
  assert.deepEqual(plan.parts, [{ chapters: ["api-2"] }]);
  assert.match(plan.warnings.join("\n"), /not a Markdown file inside src/);
});

// A book laid out like a typical mdBook: src/01/README.md is the chapter, its sections sit beside it, deeper pages nest below.
function sectionedBook() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-sec-"));
  const w = (f: string, c: string) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); };
  w("book.toml", '[book]\ntitle = "Py"\n\n[textbook]\nleak_markers = ["SECRET-MARK"]\n');
  w("code/projects/madlibs.py", "# ANCHOR: story\nprint('hi')\n# ANCHOR_END: story\n");
  w("src/SUMMARY.md", `# Summary

[Preface](./preface/README.md)

# Foundation

- [Basics](./01/README.md)
    - [Programming Languages](./01/programming_languages.md)
    - [Data Types](./01/data_types.md)
    - [Variables](./01/variables.md)
        - [Exercise: Print Values](./01/exercises/01/README.md)
    - [Casting](./01/casting.md)
    - [Project 1](./01/project/README.md)
- [Conditionals](./02/README.md)
    - [Operators](./02/conditional_operators.md)
    - [Boolean Algebra]()
        - [Truth Tables]()
- [Loops]()
    - [Break](./loops/break.md)

# Appendix

- [Solutions](./exercise_solutions/README.md)
`);
  w("src/preface/README.md", "# Preface\n\nSee [basics](../01/README.md).\n");
  w("src/01/README.md", "# Basics\n\nSee [casting](./casting.md) and [data](./data_types.md).\n");
  w("src/01/programming_languages.md", "# Programming Languages\n");
  w("src/01/data_types.md", "# Data Types\n");
  w("src/01/variables.md", "# Variables\n");
  w("src/01/exercises/01/README.md", "# Exercise: Print Values\n");
  w("src/01/casting.md", "# Casting\n\n:::instructor\nSECRET-MARK teacher note\n:::\n\n```python\n{{#include ../../code/projects/madlibs.py:story}}\n```\n\nBack to [chapter](./README.md).\n");
  w("src/01/project/README.md", "# Project 1: Madlibs\n\nSee [ops](../../02/README.md), [vars](../variables.md), [dir](../../02/), [cast](../casting.md#x), [kept](./index.md), [web](https://a.b/README.md), [pre](../preface-nope.md).\n\n```md\n[fenced](../../02/README.md)\n```\n");
  w("src/02/README.md", "# Conditionals\n");
  w("src/02/conditional_operators.md", "# Operators\n");
  w("src/loops/break.md", "# Break\n");
  w("src/exercise_solutions/README.md", "# Solutions\n");
  return root;
}

test("import: README in a folder names the chapter; nested pages become sections in SUMMARY order", () => {
  const root = sectionedBook();
  const plan = planImport(root);
  assert.deepEqual(plan.parts, [
    { chapters: ["preface"] },
    { title: "Foundation", chapters: ["01", "02", "loops"] },
    { title: "Appendix", chapters: ["exercise_solutions"] },
  ]);
  assert.deepEqual(plan.sections, {
    "01": ["programming_languages", "data_types", "variables", "variables/01", "casting", "project"],
    "02": ["conditional_operators", "boolean-algebra", "boolean-algebra/truth-tables"],
    loops: ["break"],
  });
  assert.deepEqual(plan.drafts, { "02/boolean-algebra": "Boolean Algebra", "02/boolean-algebra/truth-tables": "Truth Tables" });
  const w = plan.warnings.join("\n");
  assert.doesNotMatch(w, /flattened/);
  assert.match(w, /"Loops" has no file in SUMMARY\.md; created a title-only chapter/);
  assert.match(w, /Kept 2 draft entries/);
  applyImport(root);
  assert.equal(fs.readFileSync(path.join(root, "chapters/loops/chapter.md"), "utf8"), "# Loops\n\n");
  assert.ok(fs.existsSync(path.join(root, "chapters/01/variables/01.md")));
  assert.ok(fs.existsSync(path.join(root, "chapters/01/project.md")));
  // order is the SUMMARY's, not alphabetical (data_types is listed after programming_languages, casting after variables)
  assert.deepEqual(loadConfig(root).sections["01"].slice(0, 3), ["programming_languages", "data_types", "variables"]);
  assert.equal(validate(root).filter((i) => i.level === "error").length, 0);
  // drafts are recorded in book.toml and survive a reload; no file exists for them
  assert.deepEqual(loadConfig(root).drafts, { "02/boolean-algebra": "Boolean Algebra", "02/boolean-algebra/truth-tables": "Truth Tables" });
  assert.ok(!fs.existsSync(path.join(root, "chapters/02/boolean-algebra.md")));
});

function nestedBook(summary: string, pages: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-nest-"));
  const w = (f: string, c: string) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c); };
  w("book.toml", '[book]\ntitle = "Nest"\n');
  w("src/SUMMARY.md", summary);
  for (const [f, c] of Object.entries(pages)) w(`src/${f}`, c);
  return root;
}

test("import keeps SUMMARY nesting as slash-path sections", () => {
  const root = nestedBook(`# Summary

- [Boolean Algebra](ba/README.md)
  - [Truth Tables](ba/truth.md)
  - [Chaining](ba/chain.md)
    - [Not](ba/chain/not.md)
    - [And](ba/chain/and.md)
  - [Laws]()
    - [De Morgan](ba/laws/dm.md)
`, {
    "ba/README.md": "# Boolean Algebra\n",
    "ba/truth.md": "# Truth Tables\n",
    "ba/chain.md": "# Chaining\n\nSee [not](./chain/not.md).\n",
    "ba/chain/not.md": "# Not\n\nSee [and](./and.md) and [truth](../truth.md).\n",
    "ba/chain/and.md": "# And\n",
    "ba/laws/dm.md": "# De Morgan\n",
  });
  const plan = planImport(root);
  assert.deepEqual(plan.sections, { ba: ["truth", "chain", "chain/not", "chain/and", "laws", "laws/dm"] });
  assert.deepEqual(plan.drafts, { "ba/laws": "Laws" });
  assert.doesNotMatch(plan.warnings.join("\n"), /flattened/);
  assert.equal(plan.files.find((f) => f.title === "Not")!.section, "chain/not");
  applyImport(root);
  assert.equal(fs.readFileSync(path.join(root, "chapters/ba/chain/not.md"), "utf8"), "# Not\n\nSee [and](./and.md) and [truth](../truth.md).\n");
  assert.ok(fs.existsSync(path.join(root, "chapters/ba/chain/and.md")));
  assert.ok(fs.existsSync(path.join(root, "chapters/ba/laws/dm.md")));
  assert.ok(!fs.existsSync(path.join(root, "chapters/ba/laws.md")));
  assert.deepEqual(loadConfig(root).sections, { ba: ["truth", "chain", "chain/not", "chain/and", "laws", "laws/dm"] });
  assert.deepEqual(validate(root).filter((i) => i.level === "error"), []);
});

test("import: a top-level exercises page with children is renamed so it cannot clash with the exercises folder", () => {
  const root = nestedBook(`# Summary

- [Chapter 1](01/README.md)
  - [Exercises](01/exercises/README.md)
    - [Exercise 1](01/exercises/01/README.md)
      - [Hint](01/exercises/01/hint.md)
`, {
    "01/README.md": "# Chapter 1\n\nSee [the exercises](./exercises/README.md).\n",
    "01/exercises/README.md": "# Exercises\n\n[One](./01/README.md)\n",
    "01/exercises/01/README.md": "# Exercise 1\n\n[Hint](./hint.md)\n",
    "01/exercises/01/hint.md": "# Hint\n",
  });
  const plan = planImport(root);
  assert.deepEqual(plan.sections, { "01": ["exercises-page", "exercises-page/01", "exercises-page/01/hint"] });
  applyImport(root);
  assert.ok(fs.existsSync(path.join(root, "chapters/01/exercises-page/01/hint.md")));
  assert.ok(!fs.existsSync(path.join(root, "chapters/01/exercises")));
  assert.match(fs.readFileSync(path.join(root, "chapters/01/chapter.md"), "utf8"), /\(\.\/exercises-page\.md\)/);
  assert.deepEqual(validate(root).filter((i) => i.level === "error"), []);
  // a flat exercises page (no children) keeps its name
  const flat = nestedBook("# Summary\n\n- [Chapter 1](01/README.md)\n  - [Exercises](01/exercises.md)\n", { "01/README.md": "# One\n", "01/exercises.md": "# Ex\n" });
  assert.deepEqual(planImport(flat).sections, { "01": ["exercises"] });
});

test("import rewrites links of nested pages that moved; skipped parents hand children to the next ancestor", () => {
  const root = nestedBook(`# Summary

- [Logic](logic/README.md)
  - [Gates](logic/gates.md)
    - [Or](logic/or-gate.md)
    - [Gone](logic/missing.md)
      - [Xor](logic/xor.md)
`, {
    "logic/README.md": "# Logic\n\nSee [or](./or-gate.md).\n",
    "logic/gates.md": "# Gates\n\nSee [or](./or-gate.md).\n",
    "logic/or-gate.md": "# Or\n\nBack to [gates](./gates.md) and [xor](./xor.md).\n",
    "logic/xor.md": "# Xor\n",
  });
  const plan = planImport(root);
  assert.deepEqual(plan.sections, { logic: ["gates", "gates/or-gate", "gates/xor"] });
  applyImport(root);
  assert.match(fs.readFileSync(path.join(root, "chapters/logic/chapter.md"), "utf8"), /\[or\]\(\.\/gates\/or-gate\.md\)/);
  assert.match(fs.readFileSync(path.join(root, "chapters/logic/gates.md"), "utf8"), /\[or\]\(\.\/gates\/or-gate\.md\)/);
  const or = fs.readFileSync(path.join(root, "chapters/logic/gates/or-gate.md"), "utf8");
  assert.match(or, /\[gates\]\(\.\.\/gates\.md\)/);
  assert.match(or, /\[xor\]\(\.\/xor\.md\)/);
  assert.deepEqual(validate(root).filter((i) => i.level === "error"), []);
  const r = build({ root, mdbook: true });
  assert.ok(r.ok, JSON.stringify(r.issues));
});

test("import --replace: moves the old chapters/ aside and redoes the import", () => {
  const root = project();
  applyImport(root);
  fs.writeFileSync(path.join(root, "chapters/intro/chapter.md"), "# Edited\n");
  assert.equal(needsImport(root), false);
  assert.equal(needsImport(root, { replace: true }), true);
  applyImport(root, { replace: true });
  assert.equal(fs.readFileSync(path.join(root, "chapters/intro/chapter.md"), "utf8"), "# Welcome\n\nHi\n");
  const bak = fs.readdirSync(root).find((n) => n.startsWith("chapters.bak-"))!;
  assert.equal(fs.readFileSync(path.join(root, bak, "intro/chapter.md"), "utf8"), "# Edited\n");
});

test("sections build: layout keeps ./sibling and ../../code paths valid; instructor text never reaches students", () => {
  const root = sectionedBook();
  applyImport(root);
  const r = build({ root, mdbook: true });
  assert.ok(r.ok, JSON.stringify(r.issues));
  const html = (ed: string, f: string) => fs.readFileSync(path.join(root, "build", ed, "book", f), "utf8");
  for (const ed of ["student", "instructor"]) {
    assert.ok(fs.existsSync(path.join(root, "build", ed, "src/01/README.md")));
    assert.ok(fs.existsSync(path.join(root, "build", ed, "src/01/casting.md")));
    assert.ok(fs.existsSync(path.join(root, "build", ed, "src/preface/README.md")));
    assert.ok(!fs.existsSync(path.join(root, "build", ed, "src/preface.md")));
    assert.match(html(ed, "01/casting.html"), /print\(.*hi.*\)/); // ../../code include resolved
    assert.match(html(ed, "01/index.html"), /href="\.\/casting\.html"/); // ./casting.md link between a chapter and its section
    assert.match(html(ed, "01/casting.html"), /href="\.\/index\.html"/);
    assert.match(html(ed, "preface/index.html"), /href="\.\.\/01\/index\.html"/);
  }
  assert.ok(!html("student", "01/casting.html").includes("SECRET-MARK"));
  assert.match(html("instructor", "01/casting.html"), /SECRET-MARK/);
  assert.ok(!fs.readFileSync(path.join(root, "build/student/book.toml"), "utf8").includes("SECRET-MARK"));
  const summary = fs.readFileSync(path.join(root, "build/student/src/SUMMARY.md"), "utf8");
  assert.match(summary, /- \[Basics\]\(01\/README\.md\)\n  - \[Programming Languages\]\(01\/programming_languages\.md\)/);
});

test("import rewrites relative links of pages that moved; the built links all resolve", () => {
  const root = sectionedBook();
  applyImport(root);
  const moved = fs.readFileSync(path.join(root, "chapters/01/project.md"), "utf8");
  assert.match(moved, /\[ops\]\(\.\.\/02\/README\.md\)/);
  assert.match(moved, /\[vars\]\(variables\.md\)/);
  assert.match(moved, /\[dir\]\(\.\.\/02\/README\.md\)/);
  assert.match(moved, /\[cast\]\(casting\.md#x\)/);
  assert.match(moved, /\[web\]\(https:\/\/a\.b\/README\.md\)/); // external: untouched
  assert.match(moved, /\[pre\]\(\.\.\/preface-nope\.md\)/); // not an imported page: untouched
  assert.match(moved, /\[fenced\]\(\.\.\/\.\.\/02\/README\.md\)/); // inside a code fence: untouched
  // pages that did not move keep their links as written
  assert.match(fs.readFileSync(path.join(root, "chapters/01/chapter.md"), "utf8"), /\[casting\]\(\.\/casting\.md\) and \[data\]\(\.\/data_types\.md\)/);
  assert.match(fs.readFileSync(path.join(root, "chapters/preface/chapter.md"), "utf8"), /\[basics\]\(\.\.\/01\/README\.md\)/);
  const r = build({ root, mdbook: true });
  assert.ok(r.ok, JSON.stringify(r.issues));
  const dir = path.join(root, "build/student/book/01");
  const page = fs.readFileSync(path.join(dir, "project.html"), "utf8");
  for (const href of ["../02/index.html", "variables.html", "casting.html#x"]) {
    assert.ok(page.includes(`href="${href}`) , href);
    assert.ok(fs.existsSync(path.join(dir, href.split("#")[0])), `${href} exists`);
  }
});
