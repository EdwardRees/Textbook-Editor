import { test } from "node:test";
import assert from "node:assert/strict";
import { checkNewName, includeLine, languageOf, newFileTemplate, sortFiles } from "../app/src/lib/codeModel.ts";

test("include line and language", () => {
  assert.equal(includeLine("loops/range.py"), "{{#include ../../code/loops/range.py}}");
  assert.equal(languageOf("a.py"), "python");
  assert.equal(languageOf("README.MD"), "markdown");
  assert.equal(languageOf("data.csv"), "text");
  assert.equal(newFileTemplate("x.csv"), "");
});

test("new file names: normalised, validated, no duplicates (case-insensitive)", () => {
  const ok = (s: string, ex: string[] = []) => { const r = checkNewName(s, ex); assert.ok(r.ok, s); return (r as { name: string }).name; };
  const bad = (s: string, ex: string[] = []) => { const r = checkNewName(s, ex); assert.ok(!r.ok, s); return (r as { error: string }).error; };
  assert.equal(ok("  loops.py "), "loops.py");
  assert.equal(ok("./a/b c.py"), "a/b c.py");
  assert.equal(ok("a\\b.py"), "a/b.py");
  bad("");
  bad("../x.py");
  bad("a/../x.py");
  bad(".hidden.py");
  bad("/etc/passwd.py");
  bad("noext");
  bad("we!rd.py");
  assert.match(bad("Loops.py", ["loops.py"]), /already exists/);
});

test("sortFiles is case-insensitive and numeric-aware", () => {
  assert.deepEqual(sortFiles(["b.py", "A.py", "ex10.py", "ex2.py"]), ["A.py", "b.py", "ex2.py", "ex10.py"]);
});
