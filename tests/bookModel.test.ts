import { test } from "node:test";
import assert from "node:assert/strict";
import YAML from "yaml";
import {
  parseParts, serializeParts, moveChapter, movePart, slugify, uniqueSlug,
  addChapter, extractTitle, newChapterMarkdown,
} from "../app/src/lib/bookModel.ts";

const SRC = `title: My Book
leak_markers: ["X-ONLY"]
# keep me
parts:
  - title: A
    chapters: [a1, a2, a3]
  - title: B
    chapters: [b1]
`;

test("parse parts and flat list", () => {
  assert.equal(parseParts(SRC).length, 2);
  assert.deepEqual(parseParts("chapters: [x, y]\n"), [{ chapters: ["x", "y"] }]);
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

test("serialize preserves title, leak_markers, comments", () => {
  const p = movePart(moveChapter(parseParts(SRC), { part: 0, index: 0 }, { part: 1, index: 1 }), 0, 2);
  const out = serializeParts(SRC, p);
  const y = YAML.parse(out);
  assert.equal(y.title, "My Book");
  assert.deepEqual(y.leak_markers, ["X-ONLY"]);
  assert.match(out, /# keep me/);
  assert.deepEqual(y.parts, [
    { title: "B", chapters: ["b1", "a1"] },
    { title: "A", chapters: ["a2", "a3"] },
  ]);
  assert.deepEqual(parseParts(out), p);
});

test("serialize keeps flat form, and converts when parts appear", () => {
  const flat = "title: T\nchapters: [x, y]\n";
  const out = serializeParts(flat, addChapter(parseParts(flat), "z"));
  assert.deepEqual(YAML.parse(out), { title: "T", chapters: ["x", "y", "z"] });
  const out2 = serializeParts(flat, [{ title: "P", chapters: ["x"] }, { chapters: ["y"] }]);
  const y = YAML.parse(out2);
  assert.equal(y.chapters, undefined);
  assert.deepEqual(y.parts, [{ title: "P", chapters: ["x"] }, { chapters: ["y"] }]);
});

test("slug helpers and titles", () => {
  assert.equal(slugify("Loops & Lists!"), "loops-lists");
  assert.equal(slugify("???"), "chapter");
  assert.equal(uniqueSlug("a", ["a", "a-2"]), "a-3");
  assert.equal(extractTitle("intro\n# Hello  \ntext", "s"), "Hello");
  assert.equal(extractTitle("## nope", "s"), "s");
  assert.equal(newChapterMarkdown("X"), "# X\n\n");
});

import { preprocessCustomBlocks } from "../app/src/lib/customBlocks.ts";

test("preview preprocessing of custom blocks", () => {
  const out = preprocessCustomBlocks(":::instructor\nNote **x**\n:::\n\n{{exercise ch02/ex1}}\n\n```\n{{exercise no}}\n:::instructor\n```\n");
  assert.match(out, /instructor-block/);
  assert.match(out, /Instructor only/);
  assert.match(out, /<span class="exercise-chip">Exercise: ch02\/ex1<\/span>/);
  assert.match(out, /```\n\{\{exercise no\}\}\n:::instructor\n```/);
  assert.equal((out.match(/<\/div>/g) ?? []).length, 2);
  assert.match(preprocessCustomBlocks("{{exercise <b>}}"), /&lt;b&gt;/);
});
