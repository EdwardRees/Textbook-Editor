import { test } from "node:test";
import assert from "node:assert/strict";
import { parse as parseToml } from "smol-toml";

// smol-toml returns null-prototype objects; normalise so deepEqual compares by value.
const parse = (t: string): any => JSON.parse(JSON.stringify(parseToml(t)));
import {
  parseParts, parseTitle, serializeParts, moveChapter, movePart, slugify, uniqueSlug,
  addChapter, extractTitle, newChapterMarkdown,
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
