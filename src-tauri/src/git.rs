//! Thin, non-interactive, time-limited git runner. All policy lives in the TypeScript layer.
use crate::runner::{collect, killpg, text};
use serde::Serialize;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MAX_OUTPUT: usize = 1024 * 1024;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitOutput {
    pub stdout: String,
    pub stderr: String,
    /// None when killed by a signal (e.g. on timeout).
    pub code: Option<i32>,
    pub timed_out: bool,
}

/// Runs `git args...` in `cwd`. `Err` only when the process cannot start.
pub fn run_git(git: &str, cwd: &str, args: &[String], timeout_secs: u64) -> Result<GitOutput, String> {
    if !Path::new(cwd).is_dir() {
        return Err(format!("{cwd} is not a directory"));
    }
    let timeout = Duration::from_secs(timeout_secs.clamp(1, 600));
    let mut cmd = Command::new(git);
    cmd.args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    if std::env::var_os("GIT_SSH_COMMAND").is_none() {
        cmd.env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes");
    }
    let mut child = cmd.spawn().map_err(|e| format!("could not start {git}: {e}"))?;
    let pid = child.id();
    let (out, h1) = collect(child.stdout.take().unwrap(), MAX_OUTPUT);
    let (err, h2) = collect(child.stderr.take().unwrap(), MAX_OUTPUT);

    let start = Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) => {}
            Err(e) => return Err(e.to_string()),
        }
        if start.elapsed() >= timeout {
            timed_out = true;
            killpg(pid);
            let _ = child.kill();
            break child.wait().ok();
        }
        std::thread::sleep(Duration::from_millis(15));
    };
    killpg(pid);
    let t = Instant::now();
    while !(h1.is_finished() && h2.is_finished()) && t.elapsed() < Duration::from_secs(2) {
        std::thread::sleep(Duration::from_millis(10));
    }
    Ok(GitOutput {
        stdout: text(&out),
        stderr: text(&err),
        code: if timed_out { None } else { status.and_then(|s| s.code()) },
        timed_out,
    })
}

/// Which multi-step operation (if any) is mid-flight in `git_dir` (the `.git` directory).
pub fn operation_in_progress(git_dir: &str) -> Option<String> {
    let d = Path::new(git_dir);
    if d.join("MERGE_HEAD").exists() {
        Some("merge")
    } else if d.join("rebase-merge").exists() || d.join("rebase-apply").exists() {
        Some("rebase")
    } else if d.join("CHERRY_PICK_HEAD").exists() {
        Some("cherry-pick")
    } else if d.join("REVERT_HEAD").exists() {
        Some("revert")
    } else {
        None
    }
    .map(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tb-git-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn git(dir: &Path, args: &[&str], secs: u64) -> Result<GitOutput, String> {
        let a: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        run_git("git", dir.to_str().unwrap(), &a, secs)
    }

    #[test]
    fn version_output() {
        let r = git(&tmp("ver"), &["--version"], 10).unwrap();
        assert!(r.stdout.starts_with("git version"), "{:?}", r.stdout);
        assert_eq!((r.code, r.timed_out), (Some(0), false));
    }

    #[test]
    fn timeout_kills() {
        let t = Instant::now();
        let r = git(&tmp("slow"), &["-c", "alias.slow=!sleep 5", "slow"], 1).unwrap();
        assert!(r.timed_out);
        assert_eq!(r.code, None);
        assert!(t.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn missing_cwd_errors() {
        assert!(run_git("git", "/no/such/dir-tb", &["--version".to_string()], 1).is_err());
    }

    #[test]
    fn noninteractive_env() {
        let r = git(&tmp("env"), &["-c", "alias.e=!env", "e"], 10).unwrap();
        assert!(r.stdout.contains("GIT_TERMINAL_PROMPT=0"), "{}", r.stdout);
        assert!(r.stdout.contains("GIT_PAGER=cat"), "{}", r.stdout);
        if std::env::var_os("GIT_SSH_COMMAND").is_none() {
            assert!(r.stdout.contains("GIT_SSH_COMMAND=ssh -o BatchMode=yes"), "{}", r.stdout);
        }
    }

    #[test]
    fn operations() {
        let d = tmp("ops");
        let s = d.to_str().unwrap();
        assert_eq!(operation_in_progress(s), None);
        std::fs::write(d.join("MERGE_HEAD"), "x").unwrap();
        assert_eq!(operation_in_progress(s).as_deref(), Some("merge"));
        std::fs::remove_file(d.join("MERGE_HEAD")).unwrap();
        std::fs::create_dir(d.join("rebase-merge")).unwrap();
        assert_eq!(operation_in_progress(s).as_deref(), Some("rebase"));
        std::fs::remove_dir(d.join("rebase-merge")).unwrap();
        std::fs::write(d.join("CHERRY_PICK_HEAD"), "x").unwrap();
        assert_eq!(operation_in_progress(s).as_deref(), Some("cherry-pick"));
        std::fs::remove_file(d.join("CHERRY_PICK_HEAD")).unwrap();
        std::fs::write(d.join("REVERT_HEAD"), "x").unwrap();
        assert_eq!(operation_in_progress(s).as_deref(), Some("revert"));
    }
}
