import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyImport, needsImport, parseSummary, planImport, loadConfig } from "../src/compiler/index.ts";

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

test("planImport: slugs, warnings, flattening, duplicates", () => {
  const plan = planImport(project());
  assert.deepEqual(plan.parts, [
    { chapters: ["intro"] },
    { title: "User Guide", chapters: ["guide-install", "guide-nested"] },
    { title: "Reference", chapters: ["api"] },
    { chapters: ["contrib"] },
  ]);
  const w = plan.warnings.join("\n");
  assert.match(w, /draft chapter "Draft"/);
  assert.match(w, /external link "Web"/);
  assert.match(w, /src\/nope\.md does not exist/);
  assert.match(w, /duplicate entry for src\/api\.md/);
  assert.match(w, /1 nested sub-chapter/);
});

test("applyImport: copies chapters, keeps src and book.toml content, config loads", () => {
  const root = project();
  assert.equal(needsImport(root), true);
  applyImport(root);
  assert.equal(fs.readFileSync(path.join(root, "chapters/intro/chapter.md"), "utf8"), "# Welcome\n\nHi\n");
  assert.equal(fs.readFileSync(path.join(root, "chapters/guide-install/chapter.md"), "utf8"), "# Installation\n\nNo heading here\n");
  assert.ok(fs.existsSync(path.join(root, "src/intro.md")));
  const toml = fs.readFileSync(path.join(root, "book.toml"), "utf8");
  assert.match(toml, /title = "Guide" # keep/);
  assert.match(toml, /default-theme = "navy"/);
  const cfg = loadConfig(root);
  assert.equal(cfg.title, "Guide");
  assert.deepEqual(cfg.parts.map((p) => p.chapters), [["intro"], ["guide-install", "guide-nested"], ["api"], ["contrib"]]);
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
