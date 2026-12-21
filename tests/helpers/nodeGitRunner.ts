// A GitRunner backed by real `git` (node:child_process), with the same non-interactive env as the
// Rust runner (src-tauri/src/git.rs) plus isolation from the host's git config, for tests.
import { spawn, spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import type { GitOutput, GitRunner } from "../../app/src/lib/gitClient.ts";

export function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Never let an outer git (e.g. a hook running `npm test`) point us at another repo.
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  return {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test Author",
    GIT_AUTHOR_EMAIL: "author@example.com",
    GIT_COMMITTER_NAME: "Test Author",
    GIT_COMMITTER_EMAIL: "author@example.com",
  };
}

export const nodeGitRunner: GitRunner = (args, o) =>
  new Promise((resolve, reject) => {
    let isDir = false;
    try { isDir = statSync(o.cwd).isDirectory(); } catch { /* missing */ }
    if (!isDir) { reject(new Error(`${o.cwd} is not a directory`)); return; }
    const child = spawn("git", args, { cwd: o.cwd, env: gitEnv(), stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, Math.max(1, o.timeoutSecs) * 1000);
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const r: GitOutput = {
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        code: timedOut ? null : code,
        timedOut,
      };
      resolve(r);
    });
  });

/** Synchronous git for test setup; throws on non-zero exit. Returns stdout. */
export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, env: gitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed (${r.status}): ${r.stderr}`);
  return r.stdout;
}
