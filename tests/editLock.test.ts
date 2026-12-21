import { test } from "node:test";
import assert from "node:assert/strict";
import { EditLock } from "../app/src/lib/editLock.ts";

function lock() {
  const events: boolean[] = [];
  return { events, l: new EditLock((v) => events.push(v)) };
}

test("editLock: locked for the whole run, unlocked after it resolves", async () => {
  const { events, l } = lock();
  let inside = false;
  const r = await l.run(async () => { await new Promise((res) => setTimeout(res, 5)); inside = l.locked; return 7; });
  assert.equal(r, 7);
  assert.equal(inside, true);
  assert.equal(l.locked, false);
  assert.deepEqual(events, [true, false]);
});

test("editLock: unlocks when fn rejects or throws synchronously", async () => {
  const { events, l } = lock();
  await assert.rejects(l.run(async () => { throw new Error("pull failed"); }), /pull failed/);
  assert.equal(l.locked, false);
  await assert.rejects(l.run(() => { throw new Error("sync"); }), /sync/);
  assert.equal(l.locked, false);
  assert.deepEqual(events, [true, false, true, false]);
});

test("editLock: an early return (e.g. flush failed) unlocks", async () => {
  const { l } = lock();
  await l.run(async () => { if (!(await Promise.resolve(false))) return; });
  assert.equal(l.locked, false);
});

test("editLock: overlapping runs keep it locked until the last one ends", async () => {
  const { events, l } = lock();
  let releaseA!: () => void;
  const a = l.run(() => new Promise<void>((res) => (releaseA = res)));
  const b = l.run(async () => {});
  await b;
  assert.equal(l.locked, true);
  releaseA();
  await a;
  assert.equal(l.locked, false);
  assert.deepEqual(events, [true, false]);
});
