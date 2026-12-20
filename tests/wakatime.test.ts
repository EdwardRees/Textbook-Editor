import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HEARTBEAT_INTERVAL_MS, HeartbeatThrottle, WakaTimeTracker, categoryFor, languageFor, wakatimeCandidates,
  type HeartbeatPayload,
} from "../app/src/lib/wakatime.ts";

test("category and language by file type", () => {
  assert.equal(categoryFor("/p/chapters/a/chapter.md"), "writing docs");
  assert.equal(categoryFor("/p/chapters/a/exercises/ex1/solution.py"), "coding");
  assert.equal(languageFor("/x/chapter.md"), "Markdown");
  assert.equal(languageFor("/x/starter.py"), "Python");
  assert.equal(languageFor("/x/other.txt"), "");
});

test("throttle: first beat, repeat within interval, interval elapsed, other file, write", () => {
  const t = new HeartbeatThrottle();
  assert.equal(t.due("a", false, 1000), true);
  assert.equal(t.due("a", false, 1000 + 5000), false);
  assert.equal(t.due("a", false, 1000 + HEARTBEAT_INTERVAL_MS), true);
  assert.equal(t.due("b", false, 1000 + HEARTBEAT_INTERVAL_MS + 1), true); // file changed
  assert.equal(t.due("b", false, 1000 + HEARTBEAT_INTERVAL_MS + 2), false);
  assert.equal(t.due("b", true, 1000 + HEARTBEAT_INTERVAL_MS + 3), true); // save always goes out
});

function tracker() {
  const sent: { cli: string; hb: HeartbeatPayload }[] = [];
  let now = 0;
  const w = new WakaTimeTracker(async (cli, hb) => { sent.push({ cli, hb }); }, () => now);
  return { w, sent, tick: (ms: number) => (now += ms) };
}

test("tracker: inactive when disabled or without a CLI", () => {
  const { w, sent } = tracker();
  w.beat("/a.md");
  w.configure({ enabled: true, cli: null, project: "B", hideFileNames: false });
  w.beat("/a.md");
  w.configure({ enabled: false, cli: "/bin/wk", project: "B", hideFileNames: false });
  w.beat("/a.md");
  assert.equal(sent.length, 0);
});

test("tracker: sends the right payload, throttled", () => {
  const { w, sent, tick } = tracker();
  w.configure({ enabled: true, cli: "/bin/wk", project: "My Book", hideFileNames: true });
  w.beat("/p/chapters/a/chapter.md");
  w.beat("/p/chapters/a/chapter.md");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    cli: "/bin/wk",
    hb: { entity: "/p/chapters/a/chapter.md", project: "My Book", category: "writing docs", language: "Markdown", write: false, hide_file_names: true },
  });
  w.beat("/p/chapters/a/chapter.md", true);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].hb.write, true);
  tick(HEARTBEAT_INTERVAL_MS);
  w.beat("/p/chapters/a/exercises/e/starter.py");
  assert.equal(sent[2].hb.category, "coding");
});

test("tracker: a failing sender never throws", async () => {
  const w = new WakaTimeTracker(() => Promise.reject(new Error("boom")));
  w.configure({ enabled: true, cli: "/bin/wk", project: "B", hideFileNames: false });
  assert.doesNotThrow(() => w.beat("/a.md"));
  const w2 = new WakaTimeTracker(() => { throw new Error("sync boom"); });
  w2.configure({ enabled: true, cli: "/bin/wk", project: "B", hideFileNames: false });
  assert.doesNotThrow(() => w2.beat("/a.md"));
  await new Promise((r) => setTimeout(r, 5));
});

test("wakatime candidates put the override first", () => {
  assert.equal(wakatimeCandidates("/h", " /o/wk ")[0], "/o/wk");
  assert.equal(wakatimeCandidates("/h")[0], "/h/.wakatime/wakatime-cli");
});
