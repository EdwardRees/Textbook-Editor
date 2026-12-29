// Thin shell: file access goes through the fs/dialog plugins; this layer adds tool detection,
// the compiler runner (node + bundled cli.mjs) and the mdbook server manager.
mod git;
mod runner;
mod servers;
mod wakatime;

use serde::Serialize;
use runner::{RunResult, RunnerState};
use servers::{Emitter, Event, ServerInfo, ServerManager};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use tauri::{Emitter as _, Manager, RunEvent, State};

#[derive(Serialize, Clone)]
struct ServerLog {
    edition: String,
    line: String,
}
#[derive(Serialize, Clone)]
struct ServerExit {
    edition: String,
    code: Option<i32>,
}
#[derive(Serialize, Clone)]
struct BuildLog {
    line: String,
}

#[cfg(unix)]
fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    p.metadata().map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
}

/// Windows has no execute bit; whether a file runs is decided by its extension (see `executable_names`).
#[cfg(windows)]
fn is_executable(p: &Path) -> bool {
    p.is_file()
}

/// File names to try for a tool called `name` inside one PATH directory.
fn executable_names(name: &str) -> Vec<String> {
    if cfg!(windows) && Path::new(name).extension().is_none() {
        ["exe", "cmd", "bat"].iter().map(|e| format!("{name}.{e}")).collect()
    } else {
        vec![name.to_string()]
    }
}

/// First existing executable among `candidates` (absolute paths), else a PATH lookup of `name`.
#[tauri::command]
fn find_executable(name: String, candidates: Vec<String>) -> Option<String> {
    for c in &candidates {
        if is_executable(Path::new(c)) {
            return Some(c.clone());
        }
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|d| !d.as_os_str().is_empty())
        .flat_map(|d| executable_names(&name).into_iter().map(move |n| d.join(n)))
        .find(|p| is_executable(p))
        .map(|p| p.to_string_lossy().into_owned())
}

fn compiler_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut tried = Vec::new();
    if let Ok(res) = app.path().resource_dir() {
        tried.push(res.join("cli.mjs"));
        tried.push(res.join("dist-compiler").join("cli.mjs"));
    }
    // macOS bundle layout fallback: <exe dir>/../Resources/cli.mjs (in case resource_dir() is unavailable)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            tried.push(dir.join("../Resources/cli.mjs"));
            tried.push(dir.join("cli.mjs"));
        }
    }
    // dev / debug builds run from the repo
    tried.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist-compiler/cli.mjs"));
    tried
        .iter()
        .find(|p| p.exists())
        .cloned()
        .ok_or_else(|| "Compiler bundle dist-compiler/cli.mjs not found. Run `npm run build:compiler`.".to_string())
}

/// Path of the bundled compiler script (or the reason it was not found); shown in Settings.
#[tauri::command]
fn compiler_path(app: tauri::AppHandle) -> Result<String, String> {
    compiler_script(&app).map(|p| p.to_string_lossy().into_owned())
}

#[derive(Serialize)]
struct Captured {
    stdout: String,
    stderr: String,
    code: i32,
}

/// Runs the bundled compiler CLI and returns its stdout/stderr (no log events). Used for `validate --json`.
#[tauri::command]
async fn run_compiler_capture(app: tauri::AppHandle, node: String, args: Vec<String>) -> Result<Captured, String> {
    let script = compiler_script(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new(&node);
        cmd.arg(&script).args(&args).stdin(Stdio::null());
        runner::hide_window(&mut cmd);
        let out = cmd.output().map_err(|e| format!("could not start {node}: {e}"))?;
        Ok(Captured {
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            code: out.status.code().unwrap_or(-1),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// First line of `<path> --version` (stdout, else stderr); gives up and kills the process after `secs`.
pub fn version_of(path: &str, secs: u64) -> Result<String, String> {
    let mut cmd = Command::new(path);
    cmd.arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    runner::hide_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("could not start {path}: {e}"))?;
    let (mut o, mut e) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
    let ho = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = std::io::Read::read_to_string(&mut o, &mut s);
        s
    });
    let he = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = std::io::Read::read_to_string(&mut e, &mut s);
        s
    });
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(secs);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(20)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("timed out".into());
            }
            Err(err) => return Err(err.to_string()),
        }
    }
    let (out, err) = (ho.join().unwrap_or_default(), he.join().unwrap_or_default());
    let text = if out.trim().is_empty() { err } else { out };
    text.lines().map(str::trim).find(|l| !l.is_empty()).map(str::to_string).ok_or_else(|| "no output".to_string())
}

#[tauri::command]
async fn tool_version(path: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || version_of(&path, 5).ok()).await.ok().flatten()
}

/// Runs the bundled compiler CLI with node, streaming each output line as a `build-log` event.
/// Returns the process exit code (non-zero means validation/build errors).
#[tauri::command]
async fn run_compiler(app: tauri::AppHandle, node: String, args: Vec<String>) -> Result<i32, String> {
    let script = compiler_script(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new(&node);
        cmd.arg(&script).args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        runner::hide_window(&mut cmd);
        let mut child = cmd.spawn().map_err(|e| format!("could not start {node}: {e}"))?;
        let mut handles = Vec::new();
        let out = child.stdout.take().unwrap();
        let err = child.stderr.take().unwrap();
        let a1 = app.clone();
        handles.push(std::thread::spawn(move || {
            for l in BufReader::new(out).lines().map_while(Result::ok) {
                let _ = a1.emit("build-log", BuildLog { line: l });
            }
        }));
        let a2 = app.clone();
        handles.push(std::thread::spawn(move || {
            for l in BufReader::new(err).lines().map_while(Result::ok) {
                let _ = a2.emit("build-log", BuildLog { line: l });
            }
        }));
        for h in handles {
            let _ = h.join();
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        Ok(status.code().unwrap_or(-1))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Runs a Python file with a timeout (process group killed on expiry). `python` is the resolved interpreter path.
#[tauri::command]
async fn run_python(
    runner: State<'_, Arc<RunnerState>>,
    python: String,
    file: String,
    cwd: String,
    timeout_secs: Option<u64>,
    args: Option<Vec<String>>,
) -> Result<RunResult, String> {
    let runner = runner.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        runner.run_python(&python, &file, &cwd, timeout_secs.unwrap_or(10), &args.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Runs git non-interactively with a timeout (process group killed on expiry). `git` is the resolved binary path.
#[tauri::command]
async fn git_run(git: String, cwd: String, args: Vec<String>, timeout_secs: u64) -> Result<git::GitOutput, String> {
    tauri::async_runtime::spawn_blocking(move || git::run_git(&git, &cwd, &args, timeout_secs))
        .await
        .map_err(|e| e.to_string())?
}

/// "merge" | "rebase" | "cherry-pick" | "revert" when one is in progress in the given .git directory.
#[tauri::command]
fn git_operation(git_dir: String) -> Option<String> {
    git::operation_in_progress(&git_dir)
}

fn emitter(app: tauri::AppHandle) -> Emitter {
    Arc::new(move |e| match e {
        Event::Log { edition, line } => {
            let _ = app.emit("server-log", ServerLog { edition, line });
        }
        Event::Exit { edition, code } => {
            let _ = app.emit("server-exit", ServerExit { edition, code });
        }
    })
}

#[tauri::command]
fn start_server(
    app: tauri::AppHandle,
    mgr: State<'_, ServerManager>,
    edition: String,
    project_dir: String,
    mdbook: Option<String>,
) -> Result<u16, String> {
    mgr.start(mdbook.as_deref().unwrap_or("mdbook"), &edition, &project_dir, emitter(app))
}

#[tauri::command]
fn stop_server(mgr: State<'_, ServerManager>, edition: String) -> bool {
    mgr.stop(&edition)
}

#[tauri::command]
fn stop_all_servers(mgr: State<'_, ServerManager>) {
    mgr.stop_all()
}

#[tauri::command]
fn server_status(mgr: State<'_, ServerManager>) -> Vec<ServerInfo> {
    mgr.status()
}

/// Sends one WakaTime heartbeat through `wakatime-cli` (fire and forget).
#[tauri::command]
fn wakatime_heartbeat(cli: String, heartbeat: wakatime::Heartbeat) {
    wakatime::send(&cli, &heartbeat);
}

/// Whether an API key is available to wakatime-cli (the key itself is never returned).
#[tauri::command]
fn wakatime_configured() -> bool {
    wakatime::is_configured()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .manage(ServerManager::new())
        .manage(Arc::new(RunnerState::default()))
        .invoke_handler(tauri::generate_handler![
            find_executable,
            tool_version,
            compiler_path,
            run_compiler_capture,
            run_compiler,
            run_python,
            git_run,
            git_operation,
            start_server,
            stop_server,
            stop_all_servers,
            server_status,
            wakatime_heartbeat,
            wakatime_configured
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| match event {
        // Closing the window ends the app on desktop; make sure no mdbook outlives us.
        RunEvent::WindowEvent { event: tauri::WindowEvent::Destroyed, .. }
        | RunEvent::ExitRequested { .. }
        | RunEvent::Exit => {
            handle.state::<ServerManager>().stop_all();
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::version_of;

    /// An executable that stands in for `<tool> --version`: `unix` is a /bin/sh script, `windows` a .cmd file.
    fn script(name: &str, unix: &str, windows: &str) -> String {
        let p = std::env::temp_dir().join(format!("tb-ver-{}-{name}", std::process::id()));
        #[cfg(unix)]
        let p = {
            use std::os::unix::fs::PermissionsExt;
            std::fs::write(&p, unix).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            p
        };
        #[cfg(windows)]
        let p = {
            let p = p.with_extension("cmd");
            std::fs::write(&p, windows).unwrap();
            p
        };
        let _ = (unix, windows);
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn version_first_line_stdout_or_stderr() {
        let a = script(
            "a",
            "#!/bin/sh\necho 'mdbook v0.5.1'\necho more\n",
            "@echo off\r\necho mdbook v0.5.1\r\necho more\r\n",
        );
        assert_eq!(version_of(&a, 5).unwrap(), "mdbook v0.5.1");
        let _ = std::fs::remove_file(&a);
        let b = script("b", "#!/bin/sh\necho 'Python 3.12.1' >&2\n", "@echo off\r\necho Python 3.12.1 1>&2\r\n");
        assert_eq!(version_of(&b, 5).unwrap(), "Python 3.12.1");
        let _ = std::fs::remove_file(&b);
        assert!(version_of("/nonexistent/tool", 5).is_err());
    }

    #[test]
    fn version_times_out() {
        let c = script("c", "#!/bin/sh\nsleep 5\n", "@echo off\r\nping -n 6 127.0.0.1 >nul\r\n");
        assert_eq!(version_of(&c, 1).unwrap_err(), "timed out");
        let _ = std::fs::remove_file(&c);
    }
}
