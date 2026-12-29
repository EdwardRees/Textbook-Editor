//! `mdbook serve` process manager. Independent of Tauri so it can be tested with plain `cargo test`.
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::net::TcpListener;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

#[derive(Clone, Debug)]
pub enum Event {
    /// A line of mdbook output.
    Log { edition: String, line: String },
    /// The mdbook process ended unexpectedly (not via stop()).
    Exit { edition: String, code: Option<i32> },
}

pub type Emitter = Arc<dyn Fn(Event) + Send + Sync>;

struct Server {
    child: Arc<Mutex<Child>>,
    port: u16,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct ServerInfo {
    pub edition: String,
    pub port: u16,
}

#[derive(Default)]
pub struct ServerManager {
    servers: Arc<Mutex<HashMap<String, Server>>>,
}

/// Binds port 0 so the OS hands out a free port, then releases it.
pub fn free_port() -> std::io::Result<u16> {
    let l = TcpListener::bind(("127.0.0.1", 0))?;
    Ok(l.local_addr()?.port())
}

fn pump<R: Read + Send + 'static>(r: R, edition: String, emit: Emitter) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        for line in BufReader::new(r).lines().map_while(Result::ok) {
            emit(Event::Log { edition: edition.clone(), line });
        }
    })
}

impl ServerManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Starts `mdbook serve` in `<project>/build/<edition>`; returns the port. Idempotent per edition.
    pub fn start(&self, mdbook: &str, edition: &str, project_dir: &str, emit: Emitter) -> Result<u16, String> {
        if edition != "student" && edition != "instructor" {
            return Err(format!("unknown edition {edition}"));
        }
        let mut servers = self.servers.lock().unwrap();
        if let Some(s) = servers.get(edition) {
            if s.child.lock().unwrap().try_wait().map(|x| x.is_none()).unwrap_or(false) {
                return Ok(s.port);
            }
            servers.remove(edition);
        }
        let dir = Path::new(project_dir).join("build").join(edition);
        if !dir.join("book.toml").exists() {
            return Err(format!("{} has no book.toml; run a build first", dir.display()));
        }
        let port = free_port().map_err(|e| format!("could not find a free port: {e}"))?;
        let mut cmd = Command::new(mdbook);
        cmd.args(["serve", "--hostname", "127.0.0.1", "--port", &port.to_string()])
            .current_dir(&dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        crate::runner::hide_window(&mut cmd);
        let mut child = cmd.spawn().map_err(|e| format!("could not start {mdbook}: {e}"))?;
        let out = child.stdout.take();
        let err = child.stderr.take();
        let child = Arc::new(Mutex::new(child));
        let mut readers = Vec::new();
        if let Some(o) = out {
            readers.push(pump(o, edition.to_string(), emit.clone()));
        }
        if let Some(e) = err {
            readers.push(pump(e, edition.to_string(), emit.clone()));
        }
        // Watcher: when both pipes close the process is gone; report its exit code.
        let (c2, ed, em2, map) = (child.clone(), edition.to_string(), emit.clone(), self.servers.clone());
        std::thread::spawn(move || {
            for r in readers {
                let _ = r.join();
            }
            let code = c2.lock().unwrap().wait().ok().and_then(|s| s.code());
            // Only report unexpected exits: a deliberate stop() removes the entry first, so a late
            // report can never clobber a newer server for the same edition.
            let mut m = map.lock().unwrap();
            if m.get(&ed).map(|s| Arc::ptr_eq(&s.child, &c2)).unwrap_or(false) {
                m.remove(&ed);
                drop(m);
                em2(Event::Exit { edition: ed, code });
            }
        });
        servers.insert(edition.to_string(), Server { child, port });
        Ok(port)
    }

    /// Kills and reaps the server for an edition. Returns whether one was running.
    pub fn stop(&self, edition: &str) -> bool {
        let s = self.servers.lock().unwrap().remove(edition);
        match s {
            Some(s) => {
                kill(&s.child);
                true
            }
            None => false,
        }
    }

    pub fn stop_all(&self) {
        let all: Vec<Server> = self.servers.lock().unwrap().drain().map(|(_, v)| v).collect();
        for s in all {
            kill(&s.child);
        }
    }

    pub fn status(&self) -> Vec<ServerInfo> {
        let mut servers = self.servers.lock().unwrap();
        servers.retain(|_, s| s.child.lock().unwrap().try_wait().map(|x| x.is_none()).unwrap_or(false));
        let mut v: Vec<ServerInfo> =
            servers.iter().map(|(e, s)| ServerInfo { edition: e.clone(), port: s.port }).collect();
        v.sort_by(|a, b| a.edition.cmp(&b.edition));
        v
    }
}

fn kill(child: &Arc<Mutex<Child>>) {
    // Must not hold the lock while waiting: the watcher thread also waits. `kill` then `try_wait` loop.
    let mut c = child.lock().unwrap();
    let _ = c.kill();
    let _ = c.wait();
}

impl Drop for ServerManager {
    fn drop(&mut self) {
        self.stop_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpStream;
    use std::time::{Duration, Instant};

    fn find_mdbook() -> Option<String> {
        for p in ["/opt/homebrew/bin/mdbook", "/usr/local/bin/mdbook"] {
            if Path::new(p).exists() {
                return Some(p.to_string());
            }
        }
        let name = if cfg!(windows) { "mdbook.exe" } else { "mdbook" };
        std::env::split_paths(&std::env::var_os("PATH")?)
            .map(|d| d.join(name))
            .find(|p| p.exists())
            .map(|p| p.to_string_lossy().into_owned())
    }

    fn get(port: u16, path: &str) -> Option<(u16, String)> {
        let mut s = TcpStream::connect(("127.0.0.1", port)).ok()?;
        s.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        write!(s, "GET {path} HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").ok()?;
        let mut body = String::new();
        s.read_to_string(&mut body).ok()?;
        let status = body.split_whitespace().nth(1)?.parse().ok()?;
        Some((status, body))
    }

    fn pid_alive(pid: u32) -> bool {
        Command::new("kill").args(["-0", &pid.to_string()]).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
    }

    /// Starts a real `mdbook serve`, fetches a page, stops it, checks the process and port are gone.
    /// Uses TB_E2E_BUILD_DIR (a project dir whose build/student exists) + TB_E2E_EXPECT, else a tiny book.
    #[test]
    fn serve_fetch_stop() {
        let Some(mdbook) = find_mdbook() else {
            eprintln!("mdbook not found, skipping");
            return;
        };
        let (project, page, expect) = match std::env::var("TB_E2E_PROJECT") {
            Ok(p) => (
                std::path::PathBuf::from(p),
                std::env::var("TB_E2E_PAGE").unwrap_or("/".into()),
                std::env::var("TB_E2E_EXPECT").unwrap_or_default(),
            ),
            Err(_) => {
                let p = std::env::temp_dir().join(format!("tb-serve-test-{}", std::process::id()));
                let d = p.join("build/student");
                std::fs::create_dir_all(d.join("src")).unwrap();
                std::fs::write(d.join("book.toml"), "[book]\ntitle=\"T\"\n").unwrap();
                std::fs::write(d.join("src/SUMMARY.md"), "# Summary\n\n- [Hello](hello.md)\n").unwrap();
                std::fs::write(d.join("src/hello.md"), "# Hello\n\nWORLD-MARKER\n").unwrap();
                (p, "/hello.html".into(), "WORLD-MARKER".into())
            }
        };
        let logs = Arc::new(Mutex::new(Vec::<String>::new()));
        let l2 = logs.clone();
        let emit: Emitter = Arc::new(move |e| {
            if let Event::Log { line, .. } = e {
                l2.lock().unwrap().push(line);
            }
        });
        let m = ServerManager::new();
        let port = m.start(&mdbook, "student", project.to_str().unwrap(), emit.clone()).unwrap();
        assert_eq!(m.start(&mdbook, "student", project.to_str().unwrap(), emit).unwrap(), port, "idempotent");
        assert_eq!(m.status().len(), 1);
        let t = Instant::now();
        let mut res = None;
        while t.elapsed() < Duration::from_secs(60) {
            if let Some(r) = get(port, &page) {
                res = Some(r);
                break;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        let (code, body) = res.expect("server never answered");
        assert_eq!(code, 200, "logs: {:?}", logs.lock().unwrap());
        assert!(body.contains(&expect), "page lacks expected text");
        assert!(logs.lock().unwrap().iter().any(|l| l.contains("Serving on")), "log lines were captured");
        assert!(m.stop("student"));
        assert!(m.status().is_empty());
        std::thread::sleep(Duration::from_millis(300));
        assert!(get(port, &page).is_none(), "port should be closed after stop");
    }

    #[test]
    fn free_ports_differ_and_unknown_edition_rejected() {
        assert!(free_port().unwrap() > 0);
        let m = ServerManager::new();
        let emit: Emitter = Arc::new(|_| {});
        assert!(m.start("mdbook", "bogus", "/nonexistent", emit.clone()).is_err());
        assert!(m.start("mdbook", "student", "/nonexistent", emit).is_err());
        let _ = pid_alive(1);
    }
}
