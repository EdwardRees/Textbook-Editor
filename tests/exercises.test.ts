import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  chapterPrefix, exerciseMarker, nextExerciseName, markerInsertion, formatRunResult, pythonCandidates, parseTimeout,
  prefixIsAmbiguous, sortExercises, missingRequired,
} from "../app/src/lib/exerciseModel.ts";
import { resolveExerciseDir } from "../src/compiler/exercises.ts";

test("chapterPrefix and marker", () => {
  assert.equal(chapterPrefix("ch02-loops"), "ch02");
  assert.equal(chapterPrefix("ch02-loops-more"), "ch02");
  assert.equal(chapterPrefix("intro"), "intro");
  assert.equal(exerciseMarker("ch02-loops", "ex1"), "{{exercise ch02/ex1}}");
});

test("marker resolves with the compiler's resolveExerciseDir", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-ex-"));
  for (const slug of ["ch02-loops", "intro"]) fs.mkdirSync(path.join(root, "chapters", slug, "exercises", "ex3"), { recursive: true });
  for (const slug of ["ch02-loops", "intro"]) {
    const ref = /\{\{exercise (.+)\}\}/.exec(exerciseMarker(slug, "ex3"))![1];
    assert.equal(resolveExerciseDir(root, ref), path.join(root, "chapters", slug, "exercises", "ex3"));
  }
  fs.rmSync(root, { recursive: true });
});

test("ambiguous prefixes are detected", () => {
  assert.equal(prefixIsAmbiguous("ch02-a", ["ch02-a", "ch02-b", "ch03-c"]), true);
  assert.equal(prefixIsAmbiguous("ch03-c", ["ch02-a", "ch02-b", "ch03-c"]), false);
});

test("nextExerciseName", () => {
  assert.equal(nextExerciseName([]), "ex1");
  assert.equal(nextExerciseName(["ex1", "ex2"]), "ex3");
  assert.equal(nextExerciseName(["ex1", "ex5", "notes", "ex10x"]), "ex6");
  assert.deepEqual(sortExercises(["ex10", "ex2", "ex1"]), ["ex1", "ex2", "ex10"]);
});

test("markerInsertion pads with blank lines", () => {
  const m = "{{exercise a/ex1}}";
  assert.equal(markerInsertion("", 0, m), m + "\n");
  assert.equal(markerInsertion("abc", 3, m), "\n\n" + m + "\n");
  assert.equal(markerInsertion("abc\n", 4, m), "\n" + m + "\n");
  assert.equal(markerInsertion("abc\n\n", 5, m), m + "\n");
  assert.equal(markerInsertion("ab cd", 2, m), "\n\n" + m + "\n\n");
  assert.equal(markerInsertion("ab\n\ncd", 4, m), m + "\n\n");
});

test("missingRequired", () => {
  assert.deepEqual(missingRequired({ "prompt.md": true, "starter.py": false }), ["starter.py", "solution.py"]);
});

test("formatRunResult", () => {
  const ok = formatRunResult("python starter.py", { stdout: "a\nb\n", stderr: "", exit_code: 0, timed_out: false }, 10);
  assert.deepEqual(ok.map((l) => l.text), ["$ python starter.py", "a", "b", "Exited with code 0"]);
  const bad = formatRunResult("x", { stdout: "", stderr: "Traceback\nboom\n", exit_code: 1, timed_out: false }, 10);
  assert.equal(bad.filter((l) => l.level === "error").length, 3);
  assert.equal(bad.at(-1)!.text, "Exited with code 1");
  const to = formatRunResult("x", { stdout: "", stderr: "", exit_code: null, timed_out: true }, 5);
  assert.equal(to.at(-1)!.text, "Timed out after 5s and was killed.");
});

test("parseTimeout and pythonCandidates", () => {
  assert.equal(parseTimeout("abc"), 10);
  assert.equal(parseTimeout("0"), 10);
  assert.equal(parseTimeout("30"), 30);
  assert.equal(parseTimeout(9999), 600);
  const c = pythonCandidates("/h", " /my/py ");
  assert.equal(c[0], "/my/py");
  assert.ok(c.includes("/h/.pyenv/shims/python3") && c.includes("/opt/homebrew/bin/python"));
  assert.ok(c.indexOf("/usr/bin/python3") > c.indexOf("/opt/homebrew/bin/python3"));
  assert.equal(pythonCandidates("/h")[0], "/opt/homebrew/bin/python3");
});
