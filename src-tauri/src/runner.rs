//! Runs a Python file with a timeout. Independent of Tauri so it is testable with plain `cargo test`.
//! On timeout the whole process tree is killed: the child gets its own process group and the group is
//! SIGKILLed (Unix), or the tree is found and ended with `taskkill /T /F` (Windows).
use serde::Serialize;
use std::collections::HashSet;
use std::io::Read;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MAX_OUTPUT: usize = 256 * 1024;

#[derive(Serialize, Clone, Debug, Default)]
pub struct RunResult {
    pub stdout: String,
    pub stderr: String,
    /// None when killed by a signal (e.g. on timeout).
    pub exit_code: Option<i32>,
    pub timed_out: bool,
}

/// Tracks running directories so only one run per exercise can be active.
#[derive(Default)]
pub struct RunnerState {
    active: Mutex<HashSet<String>>,
}

struct Guard<'a>(&'a RunnerState, String);
impl Drop for Guard<'_> {
    fn drop(&mut self) {
        self.0.active.lock().unwrap().remove(&self.1);
    }
}

pub(crate) fn collect<R: Read + Send + 'static>(mut r: R, max: usize) -> (Arc<Mutex<Vec<u8>>>, std::thread::JoinHandle<()>) {
    let buf = Arc::new(Mutex::new(Vec::new()));
    let b2 = buf.clone();
    let h = std::thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        let mut truncated = false;
        while let Ok(n) = r.read(&mut chunk) {
            if n == 0 {
                break;
            }
            let mut b = b2.lock().unwrap();
            if b.len() < max {
                let take = n.min(max - b.len());
                b.extend_from_slice(&chunk[..take]);
            } else if !truncated {
                truncated = true;
                b.extend_from_slice(b"\n[output truncated]\n");
            }
            // keep draining so the child never blocks on a full pipe
        }
    });
    (buf, h)
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Keeps a child console program from flashing a window when the app is a GUI process (Windows only).
pub(crate) fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    #[cfg(not(windows))]
    let _ = cmd;
}

/// Prepares a child so `kill_tree` can take down everything it spawns: its own process group on Unix
/// (Windows finds the tree from the pid, so it only hides the console window there).
pub(crate) fn isolate(cmd: &mut Command) {
    #[cfg(unix)]
    cmd.process_group(0);
    #[cfg(windows)]
    hide_window(cmd);
}

/// Kills a still-running child and every process it started.
#[cfg(unix)]
pub(crate) fn kill_tree(pid: u32) {
    unsafe {
        libc::killpg(pid as i32, libc::SIGKILL);
    }
}

#[cfg(windows)]
pub(crate) fn kill_tree(pid: u32) {
    let mut c = Command::new("taskkill");
    c.args(["/PID", &pid.to_string(), "/T", "/F"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    hide_window(&mut c);
    let _ = c.status();
}

/// After the child has exited: kills anything it left behind. Unix can still address the group by its
/// pid; on Windows the tree is no longer reachable (and the pid may be reused), so this does nothing.
pub(crate) fn kill_strays(pid: u32) {
    #[cfg(unix)]
    kill_tree(pid);
    #[cfg(windows)]
    let _ = pid;
}

pub(crate) fn text(b: &Arc<Mutex<Vec<u8>>>) -> String {
    String::from_utf8_lossy(&b.lock().unwrap()).into_owned()
}

impl RunnerState {
    pub fn run_python(
        &self,
        python: &str,
        file: &str,
        cwd: &str,
        timeout_secs: u64,
        args: &[String],
    ) -> Result<RunResult, String> {
        if !Path::new(file).is_file() {
            return Err(format!("{file} does not exist"));
        }
        if !Path::new(cwd).is_dir() {
            return Err(format!("{cwd} is not a directory"));
        }
        let key = cwd.to_string();
        if !self.active.lock().unwrap().insert(key.clone()) {
            return Err("A run is already in progress for this exercise.".into());
        }
        let _guard = Guard(self, key);
        let timeout = Duration::from_secs(timeout_secs.clamp(1, 600));

        // -B: do not write __pycache__ into the project; -u: unbuffered so partial output survives a kill.
        let mut cmd = Command::new(python);
        cmd.args(["-B", "-u", file])
            .args(args)
            .current_dir(cwd)
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        isolate(&mut cmd);
        let mut child = cmd.spawn().map_err(|e| format!("could not start {python}: {e}"))?;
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
                kill_tree(pid);
                let _ = child.kill();
                break child.wait().ok();
            }
            std::thread::sleep(Duration::from_millis(15));
        };
        // Clean up any stray children the script left behind in its group.
        kill_strays(pid);
        // Readers end when pipes close; bound the wait in case something escaped the group.
        let t = Instant::now();
        while !(h1.is_finished() && h2.is_finished()) && t.elapsed() < Duration::from_secs(2) {
            std::thread::sleep(Duration::from_millis(10));
        }
        Ok(RunResult {
            stdout: text(&out),
            stderr: text(&err),
            exit_code: if timed_out { None } else { status.and_then(|s| s.code()) },
            timed_out,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[cfg(unix)]
    fn python() -> Option<String> {
        ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"]
            .iter()
            .find(|p| Path::new(p).exists())
            .map(|s| s.to_string())
    }

    /// First `python`/`python3` on PATH that actually runs (skips the Microsoft Store stubs).
    #[cfg(windows)]
    fn python() -> Option<String> {
        let path = std::env::var_os("PATH")?;
        std::env::split_paths(&path)
            .flat_map(|d| ["python.exe", "python3.exe"].map(|n| d.join(n)))
            .filter(|p| p.is_file())
            .find(|p| Command::new(p).args(["-c", "pass"]).status().map(|s| s.success()).unwrap_or(false))
            .map(|p| p.to_string_lossy().into_owned())
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tb-run-{}-{}", name, std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[cfg(unix)]
    fn alive(pid: i32) -> bool {
        unsafe { libc::kill(pid, 0) == 0 }
    }

    #[cfg(windows)]
    fn alive(pid: i32) -> bool {
        let out = Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH"]).output().unwrap();
        let pid = pid.to_string();
        String::from_utf8_lossy(&out.stdout).split_whitespace().any(|t| t == pid)
    }

    fn run(py: &str, dir: &Path, code: &str, secs: u64) -> RunResult {
        let f = dir.join("s.py");
        std::fs::write(&f, code).unwrap();
        RunnerState::default().run_python(py, f.to_str().unwrap(), dir.to_str().unwrap(), secs, &[]).unwrap()
    }

    #[test]
    fn success_and_stdout() {
        let Some(py) = python() else { return };
        let r = run(&py, &tmp("ok"), "print('hi')", 10);
        assert_eq!((r.stdout.trim(), r.exit_code, r.timed_out), ("hi", Some(0), false));
    }

    #[test]
    fn nonzero_exit_and_stderr() {
        let Some(py) = python() else { return };
        let r = run(&py, &tmp("bad"), "import sys\nsys.stderr.write('boom')\nsys.exit(3)", 10);
        assert_eq!(r.exit_code, Some(3));
        assert_eq!(r.stderr, "boom");
        let r = run(&py, &tmp("exc"), "raise ValueError('x')", 10);
        assert_eq!(r.exit_code, Some(1));
        assert!(r.stderr.contains("ValueError"));
    }

    #[test]
    fn timeout_kills_process_tree() {
        let Some(py) = python() else { return };
        let dir = tmp("hang");
        let code = "import os, subprocess, sys\n\
            c = subprocess.Popen([sys.executable, '-c', 'while True: pass'])\n\
            print(os.getpid(), c.pid, flush=True)\n\
            while True: pass\n";
        let t = Instant::now();
        let r = run(&py, &dir, code, 1);
        assert!(t.elapsed() < Duration::from_secs(5));
        assert!(r.timed_out);
        assert_eq!(r.exit_code, None);
        let pids: Vec<i32> = r.stdout.split_whitespace().map(|p| p.parse().unwrap()).collect();
        assert_eq!(pids.len(), 2, "stdout was {:?}", r.stdout);
        std::thread::sleep(Duration::from_millis(300));
        for p in pids {
            assert!(!alive(p), "pid {p} survived");
        }
        // plain `while True: pass` too
        let r = run(&py, &dir, "while True: pass", 1);
        assert!(r.timed_out);
    }

    #[test]
    fn one_run_per_directory() {
        let Some(py) = python() else { return };
        let dir = tmp("lock");
        let f = dir.join("s.py");
        std::fs::write(&f, "import time\ntime.sleep(1.5)").unwrap();
        let st = Arc::new(RunnerState::default());
        let (s2, p2, f2, d2) = (st.clone(), py.clone(), f.to_str().unwrap().to_string(), dir.to_str().unwrap().to_string());
        let h = std::thread::spawn(move || s2.run_python(&p2, &f2, &d2, 10, &[]));
        std::thread::sleep(Duration::from_millis(400));
        let second = st.run_python(&py, f.to_str().unwrap(), dir.to_str().unwrap(), 10, &[]);
        assert!(second.is_err());
        assert_eq!(h.join().unwrap().unwrap().exit_code, Some(0));
        // lock released afterwards
        assert!(st.run_python(&py, f.to_str().unwrap(), dir.to_str().unwrap(), 10, &[]).is_ok());
    }

    #[test]
    fn missing_file_and_bad_python_error() {
        let st = RunnerState::default();
        assert!(st.run_python("python3", "/nonexistent.py", "/tmp", 1, &[]).is_err());
        let dir = tmp("badpy");
        let f = dir.join("s.py");
        std::fs::write(&f, "").unwrap();
        assert!(st.run_python("/no/such/python", f.to_str().unwrap(), dir.to_str().unwrap(), 1, &[]).is_err());
    }

    /// End to end on the real example exercise: starter runs, solution + tests.py exit 0, no pycache written.
    #[test]
    fn example_exercise() {
        let Some(py) = python() else { return };
        // Not canonicalize(): on Windows that returns a `\\?\` path, which is a poor working directory.
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../example/chapters/ch02-loops/exercises/ex1");
        assert!(dir.is_dir(), "{}", dir.display());
        let d = dir.to_str().unwrap();
        let st = RunnerState::default();
        let go = |f: &str| st.run_python(&py, dir.join(f).to_str().unwrap(), d, 10, &[]).unwrap();
        let r = go("starter.py");
        assert_eq!((r.exit_code, r.timed_out), (Some(0), false), "{}", r.stderr);
        let r = go("solution.py");
        assert_eq!(r.exit_code, Some(0), "{}", r.stderr);
        let r = go("tests.py");
        assert_eq!(r.exit_code, Some(0), "{}", r.stderr);
        assert!(!dir.join("__pycache__").exists());
    }
}
