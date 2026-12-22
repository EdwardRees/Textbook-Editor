import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// @ts-expect-error plain .mjs script, no types
import { applyVersion, nextVersion, readVersions } from "../scripts/set-version.mjs";

test("nextVersion: bumps and exact versions", () => {
  assert.equal(nextVersion("0.1.0", "patch"), "0.1.1");
  assert.equal(nextVersion("0.1.9", "minor"), "0.2.0");
  assert.equal(nextVersion("1.4.2", "major"), "2.0.0");
  assert.equal(nextVersion("0.1.0", "2.0.0-beta.1"), "2.0.0-beta.1");
  assert.throws(() => nextVersion("0.1.0", "1.2"), /not a version/);
  assert.throws(() => nextVersion("0.1.0", "v1.2.3"), /not a version/);
  assert.throws(() => nextVersion("weird", "patch"), /Cannot bump/);
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "setver-"));
  fs.mkdirSync(path.join(root, "src-tauri"));
  const w = (rel: string, text: string) => fs.writeFileSync(path.join(root, rel), text);
  w("package.json", `{\n  "name": "textbook-editor",\n  "version": "0.1.0",\n  "dependencies": {\n    "version": "^1.0.0"\n  }\n}\n`);
  w("package-lock.json", `{\n  "name": "textbook-editor",\n  "version": "0.1.0",\n  "lockfileVersion": 3,\n  "packages": {\n    "": {\n      "name": "textbook-editor",\n      "version": "0.1.0"\n    },\n    "node_modules/x": {\n      "version": "9.9.9"\n    }\n  }\n}\n`);
  w("src-tauri/tauri.conf.json", `{\n  "productName": "Textbook Editor",\n  "version": "0.1.0"\n}\n`);
  w("src-tauri/Cargo.toml", `[package]\nname = "textbook-editor"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nserde = { version = "1.0" }\n`);
  w("src-tauri/Cargo.lock", `[[package]]\nname = "other"\nversion = "0.1.0"\n\n[[package]]\nname = "textbook-editor"\nversion = "0.1.0"\ndependencies = [\n "other",\n]\n`);
  return root;
}

test("applyVersion updates every file and nothing else", () => {
  const root = fixture();
  applyVersion(root, "0.2.0");
  const v = readVersions(root);
  assert.deepEqual([...new Set(Object.values(v))], ["0.2.0"]);
  const rd = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
  assert.match(rd("package.json"), /"version": "\^1\.0\.0"/); // dependency named "version" untouched
  assert.match(rd("package-lock.json"), /"node_modules\/x": \{\n\s+"version": "9\.9\.9"/); // other packages untouched
  assert.match(rd("src-tauri/Cargo.toml"), /serde = \{ version = "1\.0" \}/);
  assert.match(rd("src-tauri/Cargo.lock"), /name = "other"\nversion = "0\.1\.0"/); // other crates untouched
  assert.match(rd("package.json"), /\n$/); // formatting kept
  fs.rmSync(root, { recursive: true });
});

test("applyVersion rejects a bad version before touching files", () => {
  const root = fixture();
  assert.throws(() => applyVersion(root, "nope"), /not a valid version/);
  assert.deepEqual([...new Set(Object.values(readVersions(root)))], ["0.1.0"]);
  fs.rmSync(root, { recursive: true });
});
