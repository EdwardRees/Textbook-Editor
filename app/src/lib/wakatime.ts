// WakaTime heartbeat logic: pure and unit-tested (no Tauri/DOM). The actual `wakatime-cli` call is injected.

/** Other WakaTime plugins send at most one heartbeat per file every two minutes, unless the file is saved or changes. */
export const HEARTBEAT_INTERVAL_MS = 120_000;

export interface HeartbeatPayload {
  entity: string;
  project: string;
  category: string;
  language: string;
  write: boolean;
  hide_file_names: boolean;
}

export function categoryFor(entity: string): string {
  return /\.py$/i.test(entity) ? "coding" : "writing docs";
}

export function languageFor(entity: string): string {
  if (/\.py$/i.test(entity)) return "Python";
  if (/\.md$/i.test(entity)) return "Markdown";
  return "";
}

/** Decides whether a heartbeat is due: saves, a different file, or the interval elapsed. */
export class HeartbeatThrottle {
  private lastEntity: string | null = null;
  private lastAt = 0;
  constructor(private intervalMs = HEARTBEAT_INTERVAL_MS) {}

  /** Returns true (and records the send) when a heartbeat should go out now. */
  due(entity: string, write: boolean, now: number): boolean {
    if (write || entity !== this.lastEntity || now - this.lastAt >= this.intervalMs) {
      this.lastEntity = entity;
      this.lastAt = now;
      return true;
    }
    return false;
  }

  reset() {
    this.lastEntity = null;
    this.lastAt = 0;
  }
}

export interface TrackerConfig {
  enabled: boolean;
  /** resolved wakatime-cli path, or null when not found */
  cli: string | null;
  project: string;
  hideFileNames: boolean;
}

/** Sends throttled heartbeats; does nothing unless enabled with a CLI path. Never throws. */
export class WakaTimeTracker {
  private cfg: TrackerConfig = { enabled: false, cli: null, project: "", hideFileNames: false };
  private throttle = new HeartbeatThrottle();

  constructor(
    private send: (cli: string, hb: HeartbeatPayload) => Promise<unknown>,
    private now: () => number = Date.now,
  ) {}

  configure(cfg: TrackerConfig) {
    if (cfg.project !== this.cfg.project) this.throttle.reset();
    this.cfg = cfg;
  }

  get active(): boolean {
    return this.cfg.enabled && !!this.cfg.cli;
  }

  /** Call on file open, edit and save. `entity` is the absolute path of the file being worked on. */
  beat(entity: string, write = false) {
    if (!this.active || !entity) return;
    if (!this.throttle.due(entity, write, this.now())) return;
    const hb: HeartbeatPayload = {
      entity,
      project: this.cfg.project,
      category: categoryFor(entity),
      language: languageFor(entity),
      write,
      hide_file_names: this.cfg.hideFileNames,
    };
    try {
      void this.send(this.cfg.cli!, hb).catch(() => {});
    } catch {
      /* tracking must never disturb editing */
    }
  }
}

export function wakatimeCandidates(home: string, override?: string): string[] {
  const c = [
    `${home}/.wakatime/wakatime-cli`,
    `${home}/.wakatime/wakatime-cli-darwin-arm64`,
    `${home}/.wakatime/wakatime-cli-darwin-amd64`,
    "/opt/homebrew/bin/wakatime-cli",
    "/usr/local/bin/wakatime-cli",
    `${home}/.local/bin/wakatime-cli`,
  ];
  return override && override.trim() ? [override.trim(), ...c] : c;
}
