//! WakaTime integration: sends heartbeats by running `wakatime-cli` (which reads the API key from ~/.wakatime.cfg and
//! queues heartbeats offline). Argument building and config parsing are pure so they can be tested without the CLI.
use serde::Deserialize;
use std::path::Path;
use std::process::{Command, Stdio};

#[derive(Deserialize, Debug, Clone)]
pub struct Heartbeat {
    pub entity: String,
    pub project: String,
    pub category: String,
    pub language: String,
    #[serde(default)]
    pub write: bool,
    #[serde(default)]
    pub hide_file_names: bool,
}

fn plugin_string() -> String {
    let v = env!("CARGO_PKG_VERSION");
    format!("textbook-editor/{v} textbook-editor-wakatime/{v}")
}

pub fn build_args(hb: &Heartbeat) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "--entity".into(), hb.entity.clone(),
        "--entity-type".into(), "file".into(),
        "--plugin".into(), plugin_string(),
        "--category".into(), hb.category.clone(),
    ];
    if !hb.project.trim().is_empty() {
        a.extend(["--project".into(), hb.project.clone()]);
    }
    if !hb.language.trim().is_empty() {
        a.extend(["--language".into(), hb.language.clone()]);
    }
    if hb.write {
        a.push("--write".into());
    }
    if hb.hide_file_names {
        a.push("--hide-file-names".into());
    }
    a
}

/// True when the config text sets a non-empty `api_key` (or an `api_key_vault_cmd`).
pub fn config_has_key(text: &str) -> bool {
    text.lines().any(|l| {
        let l = l.trim();
        if l.starts_with('#') || l.starts_with(';') {
            return false;
        }
        match l.split_once('=') {
            Some((k, v)) => matches!(k.trim(), "api_key" | "api_key_vault_cmd") && !v.trim().is_empty(),
            None => false,
        }
    })
}

/// Whether WakaTime has credentials: WAKATIME_API_KEY, or a key in $WAKATIME_HOME/.wakatime.cfg or ~/.wakatime.cfg.
pub fn is_configured() -> bool {
    if std::env::var("WAKATIME_API_KEY").map(|v| !v.trim().is_empty()).unwrap_or(false) {
        return true;
    }
    let dir = std::env::var("WAKATIME_HOME").or_else(|_| std::env::var("HOME")).unwrap_or_default();
    if dir.is_empty() {
        return false;
    }
    std::fs::read_to_string(Path::new(&dir).join(".wakatime.cfg")).map(|t| config_has_key(&t)).unwrap_or(false)
}

/// Fire and forget: the CLI runs on its own thread; failures are ignored (tracking must never disturb editing).
pub fn send(cli: &str, hb: &Heartbeat) {
    let (cli, args) = (cli.to_string(), build_args(hb));
    std::thread::spawn(move || {
        if let Ok(mut child) =
            Command::new(cli).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
        {
            let _ = child.wait();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hb() -> Heartbeat {
        Heartbeat {
            entity: "/p/chapters/a/chapter.md".into(),
            project: "My Book".into(),
            category: "writing docs".into(),
            language: "Markdown".into(),
            write: false,
            hide_file_names: false,
        }
    }

    #[test]
    fn args_basic_and_flags() {
        let a = build_args(&hb());
        let pos = |k: &str| a.iter().position(|x| x == k).unwrap();
        assert_eq!(a[pos("--entity") + 1], "/p/chapters/a/chapter.md");
        assert_eq!(a[pos("--project") + 1], "My Book");
        assert_eq!(a[pos("--category") + 1], "writing docs");
        assert!(a[pos("--plugin") + 1].starts_with("textbook-editor/"));
        assert!(!a.contains(&"--write".to_string()) && !a.contains(&"--hide-file-names".to_string()));
        let mut h = hb();
        h.write = true;
        h.hide_file_names = true;
        h.project = " ".into();
        let a = build_args(&h);
        assert!(a.contains(&"--write".to_string()) && a.contains(&"--hide-file-names".to_string()));
        assert!(!a.contains(&"--project".to_string()));
    }

    #[test]
    fn config_key_detection() {
        assert!(config_has_key("[settings]\napi_key = waka_123\n"));
        assert!(config_has_key("[settings]\napi_key_vault_cmd = op read x\n"));
        assert!(!config_has_key("[settings]\napi_key =\n"));
        assert!(!config_has_key("[settings]\n# api_key = waka_123\n"));
        assert!(!config_has_key("[settings]\ndebug = true\n"));
    }
}
