import { test } from "node:test";
import assert from "node:assert/strict";
import { parse as parseToml } from "smol-toml";

// smol-toml returns null-prototype objects; normalise so deepEqual compares by value.
const parse = (t: string): any => JSON.parse(JSON.stringify(parseToml(t)));
import {
  setLeakMarkers,
  parseParts, parseSections, parseTitle, serializeParts, addSection, moveSection, newSectionName, isValidSectionName, moveChapter, movePart, slugify, uniqueSlug,
  addChapter, extractTitle, newChapterMarkdown, parseDrafts, renderSummary, removeSection, removeChapter, isStubPage,
  sectionDepth, sectionParent, isValidSectionPath, missingParents, separatedChildren, addChildSection, canMoveSection,
} from "../app/src/lib/bookModel.ts";

const SRC = `# keep me
[book]
title = "My Book"

[output.html]
default-theme = "navy"

[textbook]
leak_markers = ["X-ONLY"]

[[textbook.parts]]
title = "A"
chapters = ["a1", "a2", "a3"]

[[textbook.parts]]
title = "B"
chapters = ["b1"]
`;

test("parse parts and flat list", () => {
  assert.equal(parseParts(SRC).length, 2);
  assert.deepEqual(parseParts('[textbook]\nchapters = ["x", "y"]\n'), [{ chapters: ["x", "y"] }]);
});

test("moveChapter within a part (forward and back)", () => {
  const p = parseParts(SRC);
  assert.deepEqual(moveChapter(p, { part: 0, index: 0 }, { part: 0, index: 3 })[0].chapters, ["a2", "a3", "a1"]);
  assert.deepEqual(moveChapter(p, { part: 0, index: 2 }, { part: 0, index: 0 })[0].chapters, ["a3", "a1", "a2"]);
  assert.deepEqual(moveChapter(p, { part: 0, index: 1 }, { part: 0, index: 2 })[0].chapters, ["a1", "a2", "a3"]);
});

test("moveChapter across parts, into empty part, does not mutate input", () => {
  const p = parseParts(SRC);
  const q = moveChapter(p, { part: 0, index: 1 }, { part: 1, index: 0 });
  assert.deepEqual(q.map((x) => x.chapters), [["a1", "a3"], ["a2", "b1"]]);
  assert.deepEqual(p[0].chapters, ["a1", "a2", "a3"]);
  const r = moveChapter([{ chapters: ["a"] }, { chapters: [] }], { part: 0, index: 0 }, { part: 1, index: 0 });
  assert.deepEqual(r.map((x) => x.chapters), [[], ["a"]]);
});

test("movePart", () => {
  const p = parseParts(SRC);
  assert.deepEqual(movePart(p, 0, 2).map((x) => x.title), ["B", "A"]);
  assert.deepEqual(movePart(p, 1, 0).map((x) => x.title), ["B", "A"]);
  assert.deepEqual(movePart(p, 0, 1).map((x) => x.title), ["A", "B"]);
});

test("serialize preserves title, leak_markers, mdBook tables, comments", () => {
  const p = movePart(moveChapter(parseParts(SRC), { part: 0, index: 0 }, { part: 1, index: 1 }), 0, 2);
  const out = serializeParts(SRC, p);
  const y: any = parse(out);
  assert.equal(y.book.title, "My Book");
  assert.equal(y.output.html["default-theme"], "navy");
  assert.deepEqual(y.textbook.leak_markers, ["X-ONLY"]);
  assert.match(out, /# keep me/);
  assert.deepEqual(y.textbook.parts, [
    { title: "B", chapters: ["b1", "a1"] },
    { title: "A", chapters: ["a2", "a3"] },
  ]);
  assert.deepEqual(parseParts(out), p);
  assert.equal(parseTitle(out), "My Book");
});

test("serialize keeps flat form, and converts when parts appear", () => {
  const flat = '[book]\ntitle = "T"\n\n[textbook]\nchapters = ["x", "y"]\n';
  const out = serializeParts(flat, addChapter(parseParts(flat), "z"));
  assert.deepEqual(parse(out), { book: { title: "T" }, textbook: { chapters: ["x", "y", "z"] } });
  const out2 = serializeParts(flat, [{ title: "P", chapters: ["x"] }, { chapters: ["y"] }]);
  const y: any = parse(out2);
  assert.equal(y.textbook.chapters, undefined);
  assert.deepEqual(y.textbook.parts, [{ title: "P", chapters: ["x"] }, { chapters: ["y"] }]);
});

test("serialize works on a book.toml with no [textbook] table yet", () => {
  const out = serializeParts('[book]\ntitle = "T"\n', [{ chapters: ["a"] }]);
  assert.deepEqual(parse(out), { book: { title: "T" }, textbook: { chapters: ["a"] } });
});

const WITH_SECTIONS = `[book]
title = "T"

[textbook]
leak_markers = ["X"]

[[textbook.parts]]
chapters = ["01", "02"]

[textbook.sections]
"01" = ["programming_languages", "data_types", "casting"]
`;

test("sections: parse, and they survive a chapter reorder and a leak-marker save", () => {
  assert.deepEqual(parseSections(WITH_SECTIONS), { "01": ["programming_languages", "data_types", "casting"] });
  assert.deepEqual(parseSections('[book]\ntitle = "T"\n'), {});
  const reordered = serializeParts(WITH_SECTIONS, [{ chapters: ["02", "01"] }]);
  assert.deepEqual(parseSections(reordered), parseSections(WITH_SECTIONS));
  assert.deepEqual(parseParts(reordered), [{ chapters: ["02", "01"] }]);
  const marked = setLeakMarkers(WITH_SECTIONS, ["A", "B"]);
  assert.deepEqual(parseSections(marked), parseSections(WITH_SECTIONS));
  assert.deepEqual(parse(marked).textbook.leak_markers, ["A", "B"]);
});

test("sections: add, move, and write back (empty lists are dropped)", () => {
  let sec = parseSections(WITH_SECTIONS);
  sec = moveSection(sec, "01", 2, -1);
  assert.deepEqual(sec["01"], ["programming_languages", "casting", "data_types"]);
  assert.equal(moveSection(sec, "01", 0, -1), sec); // at the top: unchanged
  assert.equal(moveSection(sec, "01", 2, 1), sec); // at the bottom: unchanged
  sec = addSection(sec, "02", "loops");
  const out = serializeParts(WITH_SECTIONS, parseParts(WITH_SECTIONS), sec);
  assert.deepEqual(parseSections(out), sec);
  assert.deepEqual(parseSections(serializeParts(out, parseParts(out), { "01": [], "02": ["loops"] })), { "02": ["loops"] });
  assert.ok(!/sections/.test(serializeParts(out, parseParts(out), {})));
});

test("section names: slugified, de-duplicated, never reserved", () => {
  assert.equal(newSectionName("Data Types", []), "data-types");
  assert.equal(newSectionName("Data Types", ["data-types"]), "data-types-2");
  assert.equal(newSectionName("README", []), "readme-page");
  assert.equal(newSectionName("Chapter", []), "chapter-page");
  assert.equal(newSectionName("Index", []), "index-page"); // mdBook renders README.md as index, so index.md would collide
  assert.ok(isValidSectionName("data_types") && isValidSectionName("ex-01.v2"));
  assert.ok(!isValidSectionName("chapter") && !isValidSectionName("README") && !isValidSectionName("index") && !isValidSectionName("a/b") && !isValidSectionName("x.md") && !isValidSectionName(".hid"));
});

// ---- drafts (outline-only entries) and SUMMARY.md ----------------------------------------------------------
const TOML = `[book]
title = "T"

[textbook]
leak_markers = ["X"]

[[textbook.parts]]
title = "Part I"
chapters = ["01", "boolean-algebra"]

[textbook.sections]
"01" = ["casting", "loops"]

[textbook.drafts]
boolean-algebra = "Boolean Algebra"
"01/loops" = "Loops"
`;

test("drafts: parsed, written back, and cleared when empty; other tables untouched", () => {
  assert.deepEqual(parseDrafts(TOML), { "boolean-algebra": "Boolean Algebra", "01/loops": "Loops" });
  assert.deepEqual(parseDrafts("[book]\ntitle = 'x'\n"), {});
  const out = serializeParts(TOML, parseParts(TOML), parseSections(TOML), { "01/loops": "Loops" });
  assert.deepEqual(parseDrafts(out), { "01/loops": "Loops" });
  assert.deepEqual(parseSections(out), parseSections(TOML));
  assert.deepEqual(parseLeakMarkersOf(out), ["X"]);
  const none = serializeParts(TOML, parseParts(TOML), parseSections(TOML), {});
  assert.equal(parse(none).textbook.drafts, undefined);
  // omitted = kept as is (reordering chapters must not drop the outline)
  assert.deepEqual(parseDrafts(serializeParts(TOML, parseParts(TOML))), parseDrafts(TOML));
});

function parseLeakMarkersOf(text: string): string[] {
  return parse(text).textbook.leak_markers;
}

test("renderSummary: parts, nested sections, drafts as [Title]()", () => {
  const titles: Record<string, string> = { "01": "Variables", "01/casting": "Casting", "01/loops": "Loops", "boolean-algebra": "Boolean Algebra" };
  const text = renderSummary(parseParts(TOML), parseSections(TOML), {
    title: (k) => titles[k] ?? k,
    isDraft: (k) => k in parseDrafts(TOML),
  });
  assert.equal(
    text,
    "# Summary\n\n# Part I\n\n- [Variables](01/README.md)\n  - [Casting](01/casting.md)\n  - [Loops]()\n- [Boolean Algebra]()\n",
  );
});

test("removeSection / removeChapter drop list entries and drafts, not other chapters", () => {
  const sections = { "01": ["casting", "loops"], "02": ["x"] };
  const drafts = { "01/loops": "Loops", "boolean-algebra": "Boolean Algebra", "02/x": "X" };
  const a = removeSection(sections, drafts, "01", "loops");
  assert.deepEqual(a.sections, { "01": ["casting"], "02": ["x"] });
  assert.deepEqual(a.drafts, { "boolean-algebra": "Boolean Algebra", "02/x": "X" });
  const b = removeSection({ "02": ["x"] }, drafts, "02", "x");
  assert.deepEqual(b.sections, {}); // an emptied list is dropped
  const parts = [{ chapters: ["01", "boolean-algebra"] }, { title: "B", chapters: ["02"] }];
  const c = removeChapter(parts, sections, drafts, "01");
  assert.deepEqual(c.parts, [{ chapters: ["boolean-algebra"] }, { title: "B", chapters: ["02"] }]);
  assert.deepEqual(c.sections, { "02": ["x"] });
  assert.deepEqual(c.drafts, { "boolean-algebra": "Boolean Algebra", "02/x": "X" });
  assert.deepEqual(removeChapter(parts, sections, drafts, "boolean-algebra").drafts, { "01/loops": "Loops", "02/x": "X" });
});

test("isStubPage: only an untouched heading counts as empty", () => {
  assert.ok(isStubPage("# Boolean Algebra\n\n", "Boolean Algebra"));
  assert.ok(isStubPage("", "X"));
  assert.ok(!isStubPage("# Boolean Algebra\n\nAND, OR\n", "Boolean Algebra"));
  assert.ok(!isStubPage("# Other\n", "Boolean Algebra"));
});

test("sectionDepth / sectionParent / isValidSectionPath", () => {
  assert.equal(sectionDepth("a"), 0);
  assert.equal(sectionDepth("a/b/c"), 2);
  assert.equal(sectionParent("a/b"), "a");
  assert.equal(sectionParent("a"), null);
  assert.equal(isValidSectionPath("a/b"), true);
  for (const bad of ["a//b", "a/readme", "/a", "a/b.md"]) assert.equal(isValidSectionPath(bad), false, bad);
  // chapters/<slug>/exercises/ holds the chapter's exercises: a top-level "exercises" page is fine, nothing may nest under it
  for (const ok of ["exercises", "Exercises", "a/exercises", "a/exercises/x"]) assert.equal(isValidSectionPath(ok), true, ok);
  for (const bad of ["exercises/x", "Exercises/x", "EXERCISES/x/y"]) assert.equal(isValidSectionPath(bad), false, bad);
});

test("moveSection moves whole subtrees among siblings", () => {
  const list = ["a", "a/x", "a/y", "b", "b/z"];
  const sec = { ch: list };
  assert.deepEqual(moveSection(sec, "ch", 0, 1).ch, ["b", "b/z", "a", "a/x", "a/y"]);
  assert.equal(moveSection(sec, "ch", 1, -1), sec);
  assert.deepEqual(moveSection(sec, "ch", 1, 1).ch, ["a", "a/y", "a/x", "b", "b/z"]);
  assert.deepEqual(moveSection(sec, "ch", 3, -1).ch, ["b", "b/z", "a", "a/x", "a/y"]);
  assert.equal(moveSection(sec, "ch", 2, 1), sec);
  assert.equal(canMoveSection(list, 0, 1), true);
  assert.equal(canMoveSection(list, 1, -1), false);
  assert.equal(canMoveSection(list, 2, 1), false);
});

test("addChildSection inserts after the last descendant of the parent", () => {
  assert.deepEqual(addChildSection({ ch: ["a", "a/x", "b"] }, "ch", "a", "a/y").ch, ["a", "a/x", "a/y", "b"]);
  assert.deepEqual(addChildSection({ ch: ["a"] }, "ch", null, "b").ch, ["a", "b"]);
});

test("removeSection removes descendants and their drafts", () => {
  const drafts = { "ch/a": "A", "ch/a/x": "X", "ch/a/x/q": "Q", "ch/b": "B" };
  const r = removeSection({ ch: ["a", "a/x", "a/x/q", "b"] }, drafts, "ch", "a");
  assert.deepEqual(r.sections.ch, ["b"]);
  assert.deepEqual(r.drafts, { "ch/b": "B" });
  assert.deepEqual(removeSection({ ch: ["a", "a/x", "a/x/q", "b"] }, {}, "ch", "a/x").sections.ch, ["a", "b"]);
});

test("newSectionName nests under a parent", () => {
  assert.equal(newSectionName("Not", ["chaining/not"], "chaining"), "chaining/not-2");
  assert.equal(newSectionName("Not", [], "chaining"), "chaining/not");
  assert.equal(newSectionName("README", [], "chaining"), "chaining/readme-page");
});

test("missingParents", () => {
  assert.equal(missingParents(["a/b", "a"]).length, 1);
  assert.deepEqual(missingParents(["x/y"]), [{ name: "x/y", parent: "x" }]);
  assert.deepEqual(missingParents(["a", "a/b"]), []);
});

test("separatedChildren: descendants must directly follow their parent", () => {
  assert.deepEqual(separatedChildren(["a", "b", "a/b"]), [{ name: "a/b", parent: "a" }]);
  assert.deepEqual(separatedChildren(["a", "b", "a/b", "a/c"]), [{ name: "a/b", parent: "a" }]);
  assert.deepEqual(separatedChildren(["a", "a/x", "b", "a/x/q"]), [{ name: "a/x/q", parent: "a/x" }]);
  assert.deepEqual(separatedChildren(["a", "a/x", "b", "b/y"]), []);
  assert.deepEqual(separatedChildren(["a", "a/x", "a/x/q", "a/y"]), []);
  assert.deepEqual(separatedChildren(["x/y"]), []); // a missing parent is reported by missingParents only
  assert.deepEqual(separatedChildren(["a/b", "a"]), []);
});

test("renderSummary nests sections by depth", () => {
  const out = renderSummary([{ chapters: ["ch"] }], { ch: ["a", "a/x", "a/x/q"] }, {
    title: (k) => ({ "ch/a": "A", "ch/a/x": "X", "ch/a/x/q": "Q" } as any)[k] ?? k,
    isDraft: (k) => k === "ch/a/x/q",
  });
  assert.ok(out.includes("  - [A](ch/a.md)\n    - [X](ch/a/x.md)\n      - [Q]()"));
});
