#!/usr/bin/env node
// Keeps the app version in sync across every file that carries it.
//   npm run version:set -- 0.2.0        set an exact version
//   npm run version:set -- patch        bump patch | minor | major
//   npm run version:set                 show the version in each file (exit 1 if they disagree)
// Files: package.json, package-lock.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml, src-tauri/Cargo.lock.
// It only edits files; it does not commit or tag.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const CARGO_NAME = "textbook-editor";

export function isVersion(v) {
  return SEMVER.test(v);
}

/** "patch" | "minor" | "major" bump `current`; anything else must be a full semver and is returned as is. */
export function nextVersion(current, arg) {
  const m = SEMVER.exec(current);
  if (["patch", "minor", "major"].includes(arg)) {
    if (!m) throw new Error(`Cannot bump "${current}": it is not a x.y.z version`);
    const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (arg === "major") return `${maj + 1}.0.0`;
    if (arg === "minor") return `${maj}.${min + 1}.0`;
    return `${maj}.${min}.${pat + 1}`;
  }
  if (!isVersion(arg)) throw new Error(`"${arg}" is not a version: use x.y.z (optionally -pre) or patch|minor|major`);
  return arg;
}

const FILES = {
  pkg: "package.json",
  lock: "package-lock.json",
  tauri: "src-tauri/tauri.conf.json",
  cargo: "src-tauri/Cargo.toml",
  cargoLock: "src-tauri/Cargo.lock",
};

const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8");
const write = (root, rel, text) => fs.writeFileSync(path.join(root, rel), text);

/** Replaces `version = "..."` in the [package] table of Cargo.toml. */
function cargoTomlVersion(text, version) {
  const start = text.search(/^\[package\]\s*$/m);
  if (start < 0) throw new Error("Cargo.toml has no [package] table");
  const rest = text.slice(start);
  const end = rest.slice(1).search(/^\[/m);
  const section = end < 0 ? rest : rest.slice(0, end + 1);
  if (!/^version\s*=\s*"[^"]*"/m.test(section)) throw new Error("Cargo.toml [package] has no version");
  const next = section.replace(/^(version\s*=\s*)"[^"]*"/m, `$1"${version}"`);
  return text.slice(0, start) + next + rest.slice(section.length);
}

/** Replaces the version of the app's own entry in Cargo.lock. */
function cargoLockVersion(text, version) {
  const re = new RegExp(`(\\[\\[package\\]\\]\\r?\\nname = "${CARGO_NAME}"\\r?\\nversion = )"[^"]*"`);
  if (!re.test(text)) throw new Error(`Cargo.lock has no entry for ${CARGO_NAME}`);
  return text.replace(re, `$1"${version}"`);
}

/** Reads the version from every file; returns { file: version | null }. */
export function readVersions(root) {
  const out = {};
  out[FILES.pkg] = JSON.parse(read(root, FILES.pkg)).version ?? null;
  const lock = JSON.parse(read(root, FILES.lock));
  out[FILES.lock] = lock.version ?? null;
  out[`${FILES.lock} (packages[""])`] = lock.packages?.[""]?.version ?? null;
  out[FILES.tauri] = JSON.parse(read(root, FILES.tauri)).version ?? null;
  out[FILES.cargo] = /^\[package\][\s\S]*?^version\s*=\s*"([^"]*)"/m.exec(read(root, FILES.cargo))?.[1] ?? null;
  out[FILES.cargoLock] =
    new RegExp(`\\[\\[package\\]\\]\\r?\\nname = "${CARGO_NAME}"\\r?\\nversion = "([^"]*)"`).exec(read(root, FILES.cargoLock))?.[1] ?? null;
  return out;
}

/** Edits only the version text, so formatting and key order of every file are kept. */
function setJsonVersion(text, version, { lockfile }) {
  // the first top-level "version" is the file's own; package-lock.json also has packages[""].version
  let next = text.replace(/^(\s{2}"version":\s*)"[^"]*"/m, `$1"${version}"`);
  if (lockfile) next = next.replace(/^(\s{4}"":\s*\{[\s\S]*?^\s{6}"version":\s*)"[^"]*"/m, `$1"${version}"`);
  return next;
}

export function applyVersion(root, version) {
  if (!isVersion(version)) throw new Error(`"${version}" is not a valid version`);
  write(root, FILES.pkg, setJsonVersion(read(root, FILES.pkg), version, { lockfile: false }));
  write(root, FILES.lock, setJsonVersion(read(root, FILES.lock), version, { lockfile: true }));
  write(root, FILES.tauri, setJsonVersion(read(root, FILES.tauri), version, { lockfile: false }));
  write(root, FILES.cargo, cargoTomlVersion(read(root, FILES.cargo), version));
  write(root, FILES.cargoLock, cargoLockVersion(read(root, FILES.cargoLock), version));
  const after = readVersions(root);
  const bad = Object.entries(after).filter(([, v]) => v !== version);
  if (bad.length) throw new Error(`Version not updated in: ${bad.map(([f]) => f).join(", ")}`);
}

function main(argv) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const versions = readVersions(root);
  const distinct = new Set(Object.values(versions));
  const arg = argv[0];
  if (!arg) {
    for (const [f, v] of Object.entries(versions)) console.log(`${v ?? "(missing)"}\t${f}`);
    if (distinct.size > 1) {
      console.error("Versions disagree. Run: npm run version:set -- <version>");
      return 1;
    }
    return 0;
  }
  const current = versions[FILES.pkg];
  const next = nextVersion(current, arg);
  applyVersion(root, next);
  console.log(`${current} -> ${next}\nUpdated: ${Object.values(FILES).join(", ")}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  }
}
