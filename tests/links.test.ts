import { test } from "node:test";
import assert from "node:assert/strict";
import { fixReadmeLinks } from "../src/compiler/links.ts";

test("README.md link targets become index.md; everything else is untouched", () => {
  const src = [
    "See [a](./README.md), [b](../01/README.md#intro) and [c](<../my dir/README.md>).",
    "Keep [web](https://github.com/x/y/blob/main/README.md) and [mail](mailto:a@b.c) and [other](./readme-notes.md) and [x](./MYREADME.md).",
    "[ref]: ../02/README.md",
    "```md",
    "[in fence](./README.md)",
    "```",
    "~~~",
    "[also fenced](./README.md)",
    "~~~",
    "After fence [d](README.md).",
  ].join("\n");
  const out = fixReadmeLinks(src).split("\n");
  assert.equal(out[0], "See [a](./index.md), [b](../01/index.md#intro) and [c](<../my dir/index.md>).");
  assert.equal(out[1], src.split("\n")[1]);
  assert.equal(out[2], "[ref]: ../02/index.md");
  assert.equal(out[4], "[in fence](./README.md)");
  assert.equal(out[7], "[also fenced](./README.md)");
  assert.equal(out[9], "After fence [d](index.md).");
});
