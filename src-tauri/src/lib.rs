// Thin shell: file access goes through the fs/dialog plugins; this layer adds tool detection,
// the compiler runner (node + bundled cli.mjs) and the mdbook server manager.
mod runner;
mod servers;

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

fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    p.metadata().map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
}

/// First existing executable among `candidates` (absolute paths), else a PATH lookup of `name`.
#[tauri::command]
fn find_executable(name: String, candidates: Vec<String>) -> Option<String> {
    for c in &candidates {
        if is_executable(Path::new(c)) {
            return Some(c.clone());
        }
    }
    let path = std::env::var("PATH").unwrap_or_default();
    path.split(':')
        .filter(|d| !d.is_empty())
        .map(|d| Path::new(d).join(&name))
        .find(|p| is_executable(p))
        .map(|p| p.to_string_lossy().into_owned())
}

fn compiler_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let mut tried = Vec::new();
    if let Ok(res) = app.path().resource_dir() {
        tried.push(res.join("cli.mjs"));
        tried.push(res.join("dist-compiler").join("cli.mjs"));
    }
    // dev / debug builds run from the repo
    tried.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../dist-compiler/cli.mjs"));
    tried
        .iter()
        .find(|p| p.exists())
        .cloned()
        .ok_or_else(|| "Compiler bundle dist-compiler/cli.mjs not found. Run `npm run build:compiler`.".to_string())
}

/// Runs the bundled compiler CLI with node, streaming each output line as a `build-log` event.
/// Returns the process exit code (non-zero means validation/build errors).
#[tauri::command]
async fn run_compiler(app: tauri::AppHandle, node: String, args: Vec<String>) -> Result<i32, String> {
    let script = compiler_script(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut child = Command::new(&node)
            .arg(&script)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("could not start {node}: {e}"))?;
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
            run_compiler,
            run_python,
            start_server,
            stop_server,
            stop_all_servers,
            server_status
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
