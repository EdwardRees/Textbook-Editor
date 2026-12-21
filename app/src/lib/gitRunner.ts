// Tauri-bound git runner: `git_run` executes, `git_operation` reports an in-progress merge/rebase/etc.
import { invoke } from "@tauri-apps/api/core";
import type { GitOutput, GitRunner } from "./gitClient.ts";

export function tauriGitRunner(git: string): GitRunner {
  return (args, { cwd, timeoutSecs }) => invoke<GitOutput>("git_run", { git, cwd, args, timeoutSecs });
}

export const tauriOperation = (gitDir: string): Promise<string | null> => invoke<string | null>("git_operation", { gitDir });
