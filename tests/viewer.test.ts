import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chapterUrl, reduceStatus, neededEditions, reconcile, RebuildScheduler, toolCandidates, mergeSettings, lineLevel,
  type ServerStatus, type Timers,
} from "../app/src/lib/viewer.ts";
import { jumpTarget } from "../app/src/lib/validation.ts";

test("chapterUrl: chapters are folders (index.html), sections are files beside it", () => {
  assert.equal(chapterUrl(4000, "ch02-loops"), "http://127.0.0.1:4000/ch02-loops/index.html");
  assert.equal(chapterUrl(4000, "01", "data_types"), "http://127.0.0.1:4000/01/data_types.html");
  assert.equal(chapterUrl(4000, null), "http://127.0.0.1:4000/");
});

test("status state machine follows mdbook serve output", () => {
  let s: ServerStatus = "stopped";
  const step = (ev: Parameters<typeof reduceStatus>[1]) => (s = reduceStatus(s, ev));
  assert.equal(step({ type: "start" }), "starting");
  assert.equal(step({ type: "log", line: " INFO Book building has started" }), "starting");
  assert.equal(step({ type: "log", line: " INFO HTML book written to `x`" }), "starting");
  assert.equal(step({ type: "log", line: " INFO Serving on: http://127.0.0.1:1" }), "ready");
  assert.equal(step({ type: "log", line: " INFO Files changed: [..]" }), "building");
  assert.equal(step({ type: "log", line: " INFO HTML book written to `x`" }), "ready");
  assert.equal(step({ type: "log", line: " ERROR Rendering failed" }), "error");
  assert.equal(step({ type: "log", line: " INFO Serving on: http://127.0.0.1:1" }), "ready");
  assert.equal(step({ type: "exit", code: 1 }), "error");
  assert.equal(step({ type: "stop" }), "stopped");
  assert.equal(step({ type: "exit", code: null }), "stopped");
  assert.equal(step({ type: "log", line: "ERROR late" }), "stopped");
});

test("needed editions and reconcile", () => {
  assert.deepEqual(neededEditions("single", "instructor", false), ["instructor"]);
  assert.deepEqual(neededEditions("split", "student", false), ["student", "instructor"]);
  assert.deepEqual(neededEditions("single", "student", true), ["student", "instructor"]);
  assert.deepEqual(reconcile(["student", "instructor"], ["student"]), { start: ["instructor"], stop: [] });
  assert.deepEqual(reconcile(["student"], ["student", "instructor"]), { start: [], stop: ["instructor"] });
});

function fakeTimers() {
  const q: { id: number; fn: () => void }[] = [];
  let n = 0;
  const t: Timers = {
    set: (fn) => (q.push({ id: ++n, fn }), n),
    clear: (h) => { const i = q.findIndex((x) => x.id === h); if (i >= 0) q.splice(i, 1); },
  };
  return { t, fire: () => q.splice(0).forEach((x) => x.fn()), pending: () => q.length };
}
const tick = () => new Promise((r) => setImmediate(r));

test("RebuildScheduler debounces bursts into one run", async () => {
  const ft = fakeTimers();
  let runs = 0;
  const s = new RebuildScheduler(async () => { runs++; }, 500, ft.t);
  s.request(); s.request(); s.request();
  assert.equal(ft.pending(), 1);
  ft.fire(); await tick();
  assert.equal(runs, 1);
});

test("RebuildScheduler never overlaps runs and coalesces requests made during a run", async () => {
  const ft = fakeTimers();
  let runs = 0, active = 0, maxActive = 0;
  let release!: () => void;
  const s = new RebuildScheduler(async () => {
    runs++; active++; maxActive = Math.max(maxActive, active);
    await new Promise<void>((r) => (release = r));
    active--;
  }, 10, ft.t);
  s.request(); ft.fire(); await tick();
  s.request(); ft.fire(); s.request(); ft.fire(); await tick();
  assert.equal(runs, 1);
  release(); await tick(); await tick();
  assert.equal(runs, 2, "one follow-up run");
  release(); await tick();
  assert.equal(maxActive, 1);
});

test("RebuildScheduler survives a failing job and cancel drops the pending run", async () => {
  const ft = fakeTimers();
  let runs = 0;
  const s = new RebuildScheduler(async () => { runs++; throw new Error("x"); }, 10, ft.t);
  s.request(); ft.fire(); await tick();
  s.request(); ft.fire(); await tick();
  assert.equal(runs, 2);
  s.request(); s.cancel();
  assert.equal(ft.pending(), 0);
});

test("toolCandidates puts override first and includes homebrew/cargo", () => {
  const c = toolCandidates("mdbook", "/Users/me", " /opt/x/mdbook ");
  assert.equal(c[0], "/opt/x/mdbook");
  assert.ok(c.includes("/opt/homebrew/bin/mdbook") && c.includes("/Users/me/.cargo/bin/mdbook"));
});

test("mergeSettings defaults and sanitises", () => {
  assert.deepEqual(mergeSettings(null), { viewerMode: "single", activeEdition: "student", previewOnSave: true, keepWarm: false, fullWidthViewer: false });
  const m = mergeSettings({ viewerMode: "split", previewOnSave: false, keepWarm: "yes", activeEdition: "x" });
  assert.equal(m.viewerMode, "split"); assert.equal(m.previewOnSave, false); assert.equal(m.keepWarm, false); assert.equal(m.activeEdition, "student");
});

test("lineLevel", () => {
  assert.equal(lineLevel("ERROR chapters/x: bad"), "error");
  assert.equal(lineLevel("WARNING chapters/x: hmm"), "warning");
  assert.equal(lineLevel("[student] done"), "info");
});

test("chapterUrl: nested section paths keep their slashes, segments are encoded", () => {
  assert.equal(chapterUrl(8000, "ch", "a/x"), "http://127.0.0.1:8000/ch/a/x.html");
  assert.equal(chapterUrl(8000, "ch", "a b/x"), "http://127.0.0.1:8000/ch/a%20b/x.html");
});

test("jumpTarget: nested section paths and exercises", () => {
  assert.deepEqual(jumpTarget({ file: "chapters/ch/a/x.md" } as any, ["ch"]), { slug: "ch", section: "a/x" });
  assert.deepEqual(jumpTarget({ file: "chapters/ch/exercises/ex1" } as any, ["ch"]), { slug: "ch", exercise: "ex1" });
  assert.deepEqual(jumpTarget({ file: "chapters/ch/chapter.md" } as any, ["ch"]), { slug: "ch" });
});
