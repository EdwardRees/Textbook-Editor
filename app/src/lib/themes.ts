// Colour themes as plain data (pure, unit-tested). A theme becomes a set of CSS variables on <html>; both the app UI
// (app.css) and the CodeMirror editors (editorTheme.ts) read those variables, so switching themes is one assignment.

export interface UiColors {
  bg: string; panel: string; fg: string; muted: string; border: string; accent: string;
  /** text on top of `accent` (buttons) */
  onAccent: string;
  ok: string; warn: string; err: string;
  /** error banner colours; derived from `err` when omitted */
  warnBg?: string; warnFg?: string;
}
export interface SyntaxColors {
  keyword: string; string: string; number: string; comment: string; func: string; type: string;
  variable: string; tag: string; link: string; heading: string; meta: string;
}
/** Optional editor-specific overrides; everything else is derived from the UI colours. */
export interface EditorColors { bg?: string; gutterBg?: string; gutterFg?: string; activeLine?: string; selection?: string; caret?: string; }

export interface ThemeDef {
  id: string;
  name: string;
  dark: boolean;
  ui: UiColors;
  syn: SyntaxColors;
  editor?: EditorColors;
}

export const SYSTEM_THEME = "system";
export const DEFAULT_THEME = SYSTEM_THEME;

const githubLight: SyntaxColors = {
  keyword: "#d73a49", string: "#032f62", number: "#005cc5", comment: "#6a737d", func: "#6f42c1", type: "#b35900",
  variable: "#24292e", tag: "#22863a", link: "#0366d6", heading: "#005cc5", meta: "#6a737d",
};
const githubDark: SyntaxColors = {
  keyword: "#ff7b72", string: "#a5d6ff", number: "#79c0ff", comment: "#8b949e", func: "#d2a8ff", type: "#ffa657",
  variable: "#e6edf3", tag: "#7ee787", link: "#58a6ff", heading: "#79c0ff", meta: "#8b949e",
};

export const THEMES: ThemeDef[] = [
  {
    id: "light", name: "Light", dark: false,
    ui: { bg: "#ffffff", panel: "#f5f7fa", fg: "#1d2330", muted: "#6b7280", border: "#dfe3ea", accent: "#2b6cb0", onAccent: "#ffffff",
      ok: "#2f855a", warn: "#b7791f", err: "#c53030", warnBg: "#fdecea", warnFg: "#8a1c14" },
    syn: githubLight,
    editor: { gutterBg: "#f5f7fa", gutterFg: "#9aa3b2" },
  },
  {
    id: "dark", name: "Dark", dark: true,
    ui: { bg: "#14171c", panel: "#1b1f26", fg: "#e5e7eb", muted: "#9aa3b2", border: "#2a303a", accent: "#6aa8e8", onAccent: "#0b1220",
      ok: "#5fbf8a", warn: "#e0b050", err: "#f08080", warnBg: "#3a1b18", warnFg: "#f3b4ad" },
    syn: githubDark,
  },
  {
    id: "catppuccin-latte", name: "Catppuccin Latte", dark: false,
    ui: { bg: "#eff1f5", panel: "#e6e9ef", fg: "#4c4f69", muted: "#6c6f85", border: "#ccd0da", accent: "#1e66f5", onAccent: "#eff1f5",
      ok: "#3a8f27", warn: "#c97a12", err: "#d20f39" },
    syn: { keyword: "#8839ef", string: "#368a24", number: "#e0580b", comment: "#8c8fa1", func: "#1e66f5", type: "#c27410",
      variable: "#4c4f69", tag: "#1e66f5", link: "#1a8ea3", heading: "#d20f39", meta: "#7c7f93" },
  },
  {
    id: "catppuccin-frappe", name: "Catppuccin Frappé", dark: true,
    ui: { bg: "#303446", panel: "#292c3c", fg: "#c6d0f5", muted: "#a5adce", border: "#414559", accent: "#8caaee", onAccent: "#303446",
      ok: "#a6d189", warn: "#e5c890", err: "#e78284" },
    syn: { keyword: "#ca9ee6", string: "#a6d189", number: "#ef9f76", comment: "#838ba7", func: "#8caaee", type: "#e5c890",
      variable: "#c6d0f5", tag: "#8caaee", link: "#85c1dc", heading: "#e78284", meta: "#949cbb" },
  },
  {
    id: "catppuccin-macchiato", name: "Catppuccin Macchiato", dark: true,
    ui: { bg: "#24273a", panel: "#1e2030", fg: "#cad3f5", muted: "#a5adcb", border: "#363a4f", accent: "#8aadf4", onAccent: "#24273a",
      ok: "#a6da95", warn: "#eed49f", err: "#ed8796" },
    syn: { keyword: "#c6a0f6", string: "#a6da95", number: "#f5a97f", comment: "#8087a2", func: "#8aadf4", type: "#eed49f",
      variable: "#cad3f5", tag: "#8aadf4", link: "#7dc4e4", heading: "#ed8796", meta: "#939ab7" },
  },
  {
    id: "catppuccin-mocha", name: "Catppuccin Mocha", dark: true,
    ui: { bg: "#1e1e2e", panel: "#181825", fg: "#cdd6f4", muted: "#a6adc8", border: "#313244", accent: "#89b4fa", onAccent: "#1e1e2e",
      ok: "#a6e3a1", warn: "#f9e2af", err: "#f38ba8" },
    syn: { keyword: "#cba6f7", string: "#a6e3a1", number: "#fab387", comment: "#7f849c", func: "#89b4fa", type: "#f9e2af",
      variable: "#cdd6f4", tag: "#89b4fa", link: "#74c7ec", heading: "#f38ba8", meta: "#9399b2" },
  },
  {
    id: "tokyo-night", name: "Tokyo Night", dark: true,
    ui: { bg: "#1a1b26", panel: "#16161e", fg: "#c0caf5", muted: "#7982a9", border: "#292e42", accent: "#7aa2f7", onAccent: "#1a1b26",
      ok: "#9ece6a", warn: "#e0af68", err: "#f7768e" },
    syn: { keyword: "#bb9af7", string: "#9ece6a", number: "#ff9e64", comment: "#636da6", func: "#7aa2f7", type: "#2ac3de",
      variable: "#c0caf5", tag: "#f7768e", link: "#7dcfff", heading: "#7aa2f7", meta: "#737aa2" },
    editor: { selection: "#283457" },
  },
  {
    id: "tokyo-night-storm", name: "Tokyo Night Storm", dark: true,
    ui: { bg: "#24283b", panel: "#1f2335", fg: "#c0caf5", muted: "#8089b3", border: "#3b4261", accent: "#7aa2f7", onAccent: "#1f2335",
      ok: "#9ece6a", warn: "#e0af68", err: "#f7768e" },
    syn: { keyword: "#bb9af7", string: "#9ece6a", number: "#ff9e64", comment: "#6d77a8", func: "#7aa2f7", type: "#2ac3de",
      variable: "#c0caf5", tag: "#f7768e", link: "#7dcfff", heading: "#7aa2f7", meta: "#7982a9" },
    editor: { selection: "#2e3c64" },
  },
  {
    id: "darcula", name: "Darcula", dark: true,
    ui: { bg: "#2b2b2b", panel: "#3c3f41", fg: "#a9b7c6", muted: "#8c9096", border: "#4a4d4f", accent: "#589df6", onAccent: "#1e1f22",
      ok: "#629755", warn: "#ffc66d", err: "#ff6b68" },
    syn: { keyword: "#cc7832", string: "#6a8759", number: "#6897bb", comment: "#808080", func: "#ffc66d", type: "#a9b7c6",
      variable: "#a9b7c6", tag: "#e8bf6a", link: "#287bde", heading: "#ffc66d", meta: "#bbb529" },
    editor: { gutterBg: "#313335", gutterFg: "#606366", activeLine: "#323232", selection: "#214283", caret: "#bbbbbb" },
  },
  {
    id: "dracula", name: "Dracula", dark: true,
    ui: { bg: "#282a36", panel: "#21222c", fg: "#f8f8f2", muted: "#a0a8cd", border: "#44475a", accent: "#bd93f9", onAccent: "#282a36",
      ok: "#50fa7b", warn: "#f1fa8c", err: "#ff5555" },
    syn: { keyword: "#ff79c6", string: "#f1fa8c", number: "#bd93f9", comment: "#7384b8", func: "#50fa7b", type: "#8be9fd",
      variable: "#f8f8f2", tag: "#ff79c6", link: "#8be9fd", heading: "#bd93f9", meta: "#ffb86c" },
    editor: { selection: "#44475a" },
  },
  {
    id: "one-dark", name: "One Dark", dark: true,
    ui: { bg: "#282c34", panel: "#21252b", fg: "#abb2bf", muted: "#8b92a0", border: "#3a3f4b", accent: "#61afef", onAccent: "#21252b",
      ok: "#98c379", warn: "#e5c07b", err: "#e06c75" },
    syn: { keyword: "#c678dd", string: "#98c379", number: "#d19a66", comment: "#7f848e", func: "#61afef", type: "#e5c07b",
      variable: "#e06c75", tag: "#e06c75", link: "#61afef", heading: "#e06c75", meta: "#56b6c2" },
    editor: { selection: "#3e4451" },
  },
  {
    id: "nord", name: "Nord", dark: true,
    ui: { bg: "#2e3440", panel: "#272c36", fg: "#d8dee9", muted: "#9aa5b8", border: "#3b4252", accent: "#88c0d0", onAccent: "#2e3440",
      ok: "#a3be8c", warn: "#ebcb8b", err: "#d57780" },
    syn: { keyword: "#81a1c1", string: "#a3be8c", number: "#b48ead", comment: "#7b88a1", func: "#88c0d0", type: "#8fbcbb",
      variable: "#d8dee9", tag: "#81a1c1", link: "#88c0d0", heading: "#88c0d0", meta: "#8fbcbb" },
    editor: { selection: "#434c5e" },
  },
  {
    id: "gruvbox-dark", name: "Gruvbox Dark", dark: true,
    ui: { bg: "#282828", panel: "#1d2021", fg: "#ebdbb2", muted: "#a89984", border: "#504945", accent: "#83a598", onAccent: "#282828",
      ok: "#b8bb26", warn: "#fabd2f", err: "#fb4934" },
    syn: { keyword: "#fb4934", string: "#b8bb26", number: "#d3869b", comment: "#928374", func: "#b8bb26", type: "#fabd2f",
      variable: "#ebdbb2", tag: "#8ec07c", link: "#83a598", heading: "#fabd2f", meta: "#fe8019" },
    editor: { selection: "#504945" },
  },
  {
    id: "solarized-dark", name: "Solarized Dark", dark: true,
    ui: { bg: "#002b36", panel: "#073642", fg: "#93a1a1", muted: "#78898d", border: "#11505f", accent: "#268bd2", onAccent: "#ffffff",
      ok: "#859900", warn: "#b58900", err: "#e3524f" },
    syn: { keyword: "#859900", string: "#2aa198", number: "#d33682", comment: "#657b83", func: "#268bd2", type: "#b58900",
      variable: "#93a1a1", tag: "#268bd2", link: "#2b9ce6", heading: "#cb4b16", meta: "#6c71c4" },
    editor: { selection: "#0b4a5a" },
  },
  {
    id: "monokai", name: "Monokai", dark: true,
    ui: { bg: "#272822", panel: "#1e1f1c", fg: "#f8f8f2", muted: "#a59f85", border: "#3e3d32", accent: "#a6e22e", onAccent: "#272822",
      ok: "#a6e22e", warn: "#e6db74", err: "#f92672" },
    syn: { keyword: "#f92672", string: "#e6db74", number: "#ae81ff", comment: "#88846f", func: "#a6e22e", type: "#66d9ef",
      variable: "#f8f8f2", tag: "#f92672", link: "#66d9ef", heading: "#a6e22e", meta: "#fd971f" },
    editor: { selection: "#49483e" },
  },
  {
    id: "github-dark", name: "GitHub Dark", dark: true,
    ui: { bg: "#0d1117", panel: "#161b22", fg: "#e6edf3", muted: "#8b949e", border: "#30363d", accent: "#58a6ff", onAccent: "#0d1117",
      ok: "#3fb950", warn: "#d29922", err: "#f85149" },
    syn: githubDark,
  },
];

export const THEME_IDS: string[] = [SYSTEM_THEME, ...THEMES.map((t) => t.id)];

export function isThemeId(v: unknown): v is string {
  return typeof v === "string" && THEME_IDS.includes(v);
}

/** The theme to render: "system" follows the OS light/dark preference; unknown ids fall back to system. */
export function resolveTheme(id: string, prefersDark: boolean): ThemeDef {
  const want = id === SYSTEM_THEME || !isThemeId(id) ? (prefersDark ? "dark" : "light") : id;
  return THEMES.find((t) => t.id === want)!;
}

/** All CSS variables for a theme (the same keys for every theme, so applying one fully replaces another). */
export function themeVars(t: ThemeDef): Record<string, string> {
  const { ui, syn, editor: e = {} } = t;
  return {
    "--bg": ui.bg, "--panel": ui.panel, "--fg": ui.fg, "--muted": ui.muted, "--border": ui.border,
    "--accent": ui.accent, "--on-accent": ui.onAccent, "--ok": ui.ok, "--warn": ui.warn, "--err": ui.err,
    "--warn-bg": ui.warnBg ?? `color-mix(in srgb, ${ui.err} 16%, ${ui.bg})`,
    "--warn-fg": ui.warnFg ?? `color-mix(in srgb, ${ui.err} 55%, ${ui.fg})`,
    "--editor-bg": e.bg ?? ui.bg,
    "--gutter-bg": e.gutterBg ?? e.bg ?? ui.bg,
    "--gutter-fg": e.gutterFg ?? `color-mix(in srgb, ${ui.muted} 75%, ${e.gutterBg ?? e.bg ?? ui.bg})`,
    "--active-line": e.activeLine ?? `color-mix(in srgb, ${ui.fg} 7%, transparent)`,
    "--selection": e.selection ?? `color-mix(in srgb, ${ui.accent} 30%, transparent)`,
    "--caret": e.caret ?? ui.fg,
    "--syn-keyword": syn.keyword, "--syn-string": syn.string, "--syn-number": syn.number, "--syn-comment": syn.comment,
    "--syn-func": syn.func, "--syn-type": syn.type, "--syn-variable": syn.variable, "--syn-tag": syn.tag,
    "--syn-link": syn.link, "--syn-heading": syn.heading, "--syn-meta": syn.meta,
  };
}

// ---- contrast (used by the tests as a sanity check on the palettes) -----------------------------------
function lum(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
export function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
