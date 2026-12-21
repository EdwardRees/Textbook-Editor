import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GLOBAL_KEY, TOOLS_KEY, SETTINGS_VERSION, cleanVersion, clampTimeout, isFirstRun, loadGlobalSettings, loadToolPaths,
  missingTools, parseGlobalSettings, parseJsonObject, parseToolPaths, projectKey, readObject, saveGlobalSettings,
  saveToolPaths, serializeToolPaths, type KV,
} from "../app/src/lib/settings.ts";
import { mergeSettings, serializeProjectSettings, DEFAULT_SETTINGS } from "../app/src/lib/viewer.ts";
import { parseLeakMarkers, setLeakMarkers } from "../app/src/lib/bookModel.ts";
import { badgeText, countIssues, jumpTarget, parseIssues, sortIssues } from "../app/src/lib/validation.ts";

const fakeKV = (init: Record<string, string> = {}): KV & { data: Record<string, string> } => ({
  data: { ...init },
  getItem(k) { return k in this.data ? this.data[k] : null; },
  setItem(k, v) { this.data[k] = v; },
});

test("parseJsonObject: corrupt, wrong type, missing", () => {
  assert.equal(parseJsonObject("{oops"), null);
  assert.equal(parseJsonObject("[1]"), null);
  assert.equal(parseJsonObject("42"), null);
  assert.equal(parseJsonObject(null), null);
  assert.deepEqual(parseJsonObject('{"a":1}'), { a: 1 });
});

test("tool paths: legacy flat object, unknown keys, bad types, newer version", () => {
  assert.deepEqual(parseToolPaths({ mdbook: " /x/mdbook ", node: 5, python: "", extra: "y" }), { mdbook: "/x/mdbook" });
  assert.deepEqual(parseToolPaths(null), {});
  assert.deepEqual(parseToolPaths({ version: SETTINGS_VERSION + 1, mdbook: "/x" }), {});
  const out = serializeToolPaths({ node: "/n", python: "  " });
  assert.deepEqual(out, { version: SETTINGS_VERSION, node: "/n" });
});

test("tool paths round trip through storage; corrupt storage falls back", () => {
  const kv = fakeKV();
  assert.ok(saveToolPaths({ mdbook: "/m" }, kv));
  assert.deepEqual(loadToolPaths(kv), { mdbook: "/m" });
  kv.data[TOOLS_KEY] = "{broken";
  assert.deepEqual(loadToolPaths(kv), {});
  assert.deepEqual(loadToolPaths(undefined), {});
});

test("global settings: defaults, clamping, unknown keys, newer version", () => {
  assert.deepEqual(parseGlobalSettings(null), { previewOnSave: true, keepWarm: false, timeoutSecs: 10, wakatime: false, wakatimeHideNames: false, wakatimePath: "", gitPath: "", theme: "system" });
  assert.deepEqual(parseGlobalSettings({ previewOnSave: false, keepWarm: "x", timeoutSecs: 9999, zzz: 1 }), { previewOnSave: false, keepWarm: false, timeoutSecs: 600, wakatime: false, wakatimeHideNames: false, wakatimePath: "", gitPath: "", theme: "system" });
  assert.deepEqual(parseGlobalSettings({ timeoutSecs: -3 }).timeoutSecs, 10);
  assert.equal(parseGlobalSettings({ version: 99, previewOnSave: false }).previewOnSave, true);
  assert.equal(clampTimeout("5"), 10);
  const kv = fakeKV();
  const full = { previewOnSave: false, keepWarm: true, timeoutSecs: 20, wakatime: true, wakatimeHideNames: true, wakatimePath: "/x", gitPath: "/x/git", theme: "darcula" };
  saveGlobalSettings(full, kv);
  assert.deepEqual(loadGlobalSettings(kv), full);
  // settings stored before the WakaTime options existed still load, with those options off
  kv.data[GLOBAL_KEY] = JSON.stringify({ version: 1, previewOnSave: false, keepWarm: true, timeoutSecs: 20 });
  assert.deepEqual(loadGlobalSettings(kv), { ...full, wakatime: false, wakatimeHideNames: false, wakatimePath: "", gitPath: "", theme: "system" });
  saveGlobalSettings(full, kv);
  assert.equal(JSON.parse(kv.data[GLOBAL_KEY]).version, SETTINGS_VERSION);
  kv.data[GLOBAL_KEY] = "garbage";
  assert.equal(loadGlobalSettings(kv).timeoutSecs, 10);
});

test("first run: nothing stored", () => {
  assert.equal(isFirstRun(fakeKV()), true);
  assert.equal(isFirstRun(fakeKV({ [GLOBAL_KEY]: "{}" })), false);
  assert.equal(isFirstRun(fakeKV({ [TOOLS_KEY]: "{}" })), false);
  assert.equal(isFirstRun(undefined), false);
});

test("project settings: legacy, versioned, global defaults, unknown keys, newer schema", () => {
  assert.deepEqual(mergeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(mergeSettings("junk"), DEFAULT_SETTINGS);
  assert.deepEqual(mergeSettings([1, 2]), DEFAULT_SETTINGS);
  // missing keys come from the global defaults, present keys win
  const m = mergeSettings({ viewerMode: "split", previewOnSave: true }, { previewOnSave: false, keepWarm: true });
  assert.equal(m.viewerMode, "split");
  assert.equal(m.previewOnSave, true);
  assert.equal(m.keepWarm, true);
  // unknown keys are dropped, round trip keeps the version
  const ser = serializeProjectSettings(mergeSettings({ viewerMode: "split", bogus: 1 }));
  assert.equal(ser.version, 1);
  assert.ok(!("bogus" in ser));
  assert.equal(mergeSettings(ser).viewerMode, "split");
  // newer schema is ignored
  assert.equal(mergeSettings({ version: 2, viewerMode: "split" }).viewerMode, "single");
  assert.equal(projectKey("/a"), "textbook-editor:settings:/a");
  assert.equal(readObject(fakeKV({ k: "{x" }), "k"), null);
});

test("global and project blobs live under different keys", () => {
  assert.notEqual(GLOBAL_KEY, projectKey("/p"));
  assert.notEqual(TOOLS_KEY, GLOBAL_KEY);
});

test("cleanVersion and missingTools", () => {
  assert.equal(cleanVersion("\n  mdbook v0.5.1 \nmore"), "mdbook v0.5.1");
  assert.equal(cleanVersion(""), null);
  assert.deepEqual(
    missingTools([
      { name: "node", path: "/n", version: "v22", found: true },
      { name: "mdbook", path: null, version: null, found: false },
    ]),
    ["mdbook"],
  );
});

test("leak markers in book.toml: parse and set, preserving other keys", () => {
  const toml = '# my book\n[book]\ntitle = "T" # keep\n\n[output.html]\ndefault-theme = "navy"\n\n[textbook]\nleak_markers = ["A"]\n\n[[textbook.parts]]\nchapters = ["c1"]\n';
  assert.deepEqual(parseLeakMarkers(toml), ["A"]);
  const out = setLeakMarkers(toml, ["A", " B ", ""]);
  assert.deepEqual(parseLeakMarkers(out), ["A", "B"]);
  assert.match(out, /# my book/);
  assert.match(out, /title = "T" # keep/);
  assert.match(out, /default-theme = "navy"/);
  assert.match(out, /chapters = \[ ?"c1" ?\]/);
  const none = setLeakMarkers(toml, []);
  assert.ok(!/leak_markers/.test(none));
  assert.match(none, /chapters = \[ ?"c1" ?\]/);
  assert.deepEqual(parseLeakMarkers('[book]\ntitle = "x"'), []);
  assert.deepEqual(parseLeakMarkers("= = bad"), []);
});

test("validation: parseIssues is defensive", () => {
  const ok = parseIssues('noise\n{"issues":[{"level":"warning","message":"w","file":"chapters/a"},{"level":"zzz","message":"e"},{"nope":1}]}');
  assert.deepEqual(ok, [{ level: "warning", message: "w", file: "chapters/a" }, { level: "error", message: "e" }]);
  for (const bad of ["", "not json", "{}", '{"issues":5}', "{broken}"]) {
    const r = parseIssues(bad);
    assert.equal(r.length, 1);
    assert.equal(r[0].level, "error");
  }
});

test("validation: counting, sorting, badge text", () => {
  const issues = [
    { level: "warning" as const, message: "w1" },
    { level: "error" as const, message: "e1" },
    { level: "warning" as const, message: "w2" },
  ];
  assert.deepEqual(countIssues(issues), { errors: 1, warnings: 2 });
  assert.deepEqual(sortIssues(issues).map((i) => i.message), ["e1", "w1", "w2"]);
  assert.equal(badgeText(issues), "1 error, 2 warnings");
  assert.equal(badgeText([]), "No issues");
});

test("validation: jump targets", () => {
  const slugs = ["ch01-intro", "ch02-loops"];
  assert.deepEqual(jumpTarget({ level: "error", message: "", file: "chapters/ch02-loops/chapter.md" }, slugs), { slug: "ch02-loops" });
  assert.deepEqual(jumpTarget({ level: "error", message: "", file: "chapters/ch02-loops/exercises/ex3" }, slugs), { slug: "ch02-loops", exercise: "ex3" });
  assert.deepEqual(jumpTarget({ level: "error", message: "", file: "chapters/ch02-loops/exercises.md" }, slugs), { slug: "ch02-loops", section: "exercises" });
  assert.equal(jumpTarget({ level: "warning", message: "", file: "chapters/orphan" }, slugs), null);
  assert.equal(jumpTarget({ level: "error", message: "" }, slugs), null);
  assert.equal(jumpTarget({ level: "error", message: "", file: "book.toml" }, slugs), null);
});

test("global settings: wakatime fields are validated", () => {
  const g = parseGlobalSettings({ wakatime: true, wakatimeHideNames: "yes", wakatimePath: "  /x/wakatime-cli " });
  assert.equal(g.wakatime, true);
  assert.equal(g.wakatimeHideNames, false);
  assert.equal(g.wakatimePath, "/x/wakatime-cli");
  assert.equal(parseGlobalSettings(null).wakatime, false);
});

test("global settings: theme must be a known id", () => {
  assert.equal(parseGlobalSettings({ theme: "catppuccin-mocha" }).theme, "catppuccin-mocha");
  assert.equal(parseGlobalSettings({ theme: "not-a-theme" }).theme, "system");
  assert.equal(parseGlobalSettings({ theme: 5 }).theme, "system");
});

test("jumpTarget: chapter, section, exercise, unknown", () => {
  const slugs = ["01", "ch02"];
  assert.deepEqual(jumpTarget({ level: "error", message: "", file: "chapters/01/chapter.md" }, slugs), { slug: "01" });
  assert.deepEqual(jumpTarget({ level: "error", message: "", file: "chapters/01/casting.md" }, slugs), { slug: "01", section: "casting" });
  assert.deepEqual(jumpTarget({ level: "error", message: "", file: "chapters/01" }, slugs), { slug: "01" });
  assert.deepEqual(jumpTarget({ level: "error", message: "", file: "chapters/ch02/exercises/ex1" }, slugs), { slug: "ch02", exercise: "ex1" });
  assert.equal(jumpTarget({ level: "error", message: "", file: "chapters/zzz/a.md" }, slugs), null);
});

test("global settings: gitPath is trimmed and defaults to empty", () => {
  assert.equal(parseGlobalSettings({ gitPath: "  /usr/bin/git " }).gitPath, "/usr/bin/git");
  assert.equal(parseGlobalSettings({ gitPath: 5 }).gitPath, "");
  assert.equal(parseGlobalSettings(null).gitPath, "");
});
