import { test } from "node:test";
import assert from "node:assert/strict";
import { THEMES, THEME_IDS, contrast, isThemeId, resolveTheme, themeVars } from "../app/src/lib/themes.ts";

const HEX = /^#[0-9a-f]{6}$/i;

test("ids are unique and the requested themes exist", () => {
  const ids = THEMES.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const want of ["catppuccin-mocha", "catppuccin-macchiato", "catppuccin-frappe", "catppuccin-latte", "tokyo-night", "darcula", "dracula", "one-dark", "nord", "gruvbox-dark", "solarized-dark", "monokai", "github-dark"]) {
    assert.ok(ids.includes(want), want);
  }
  assert.equal(THEME_IDS[0], "system");
});

test("every theme defines every colour as a hex value", () => {
  for (const t of THEMES) {
    const all = { ...t.ui, ...t.syn, ...(t.editor ?? {}) };
    for (const [k, v] of Object.entries(all)) assert.match(String(v), HEX, `${t.id}.${k}`);
    assert.equal(typeof t.dark, "boolean");
  }
});

test("all themes produce the same set of CSS variables", () => {
  const keys = Object.keys(themeVars(THEMES[0])).sort();
  for (const t of THEMES) assert.deepEqual(Object.keys(themeVars(t)).sort(), keys, t.id);
});

test("palettes are readable: text, buttons, syntax and line numbers against their backgrounds", () => {
  const fails: string[] = [];
  const need = (label: string, fg: string, bg: string, min: number) => {
    const c = contrast(fg, bg);
    if (c < min) fails.push(`${label}: ${fg} on ${bg} = ${c.toFixed(2)} < ${min}`);
  };
  for (const t of THEMES) {
    const bg = t.editor?.bg ?? t.ui.bg;
    need(`${t.id} fg`, t.ui.fg, t.ui.bg, 5.5);
    need(`${t.id} muted/bg`, t.ui.muted, t.ui.bg, 3.5);
    need(`${t.id} muted/panel`, t.ui.muted, t.ui.panel, 3);
    need(`${t.id} on-accent`, t.ui.onAccent, t.ui.accent, 3.5);
    for (const k of ["keyword", "string", "number", "func", "type", "variable", "tag", "link", "heading"] as const) need(`${t.id} syntax ${k}`, t.syn[k], bg, 3);
    need(`${t.id} comment`, t.syn.comment, bg, 2.8);
    if (t.editor?.gutterFg) need(`${t.id} line numbers`, t.editor.gutterFg, t.editor.gutterBg ?? bg, 2);
    for (const k of ["ok", "warn", "err"] as const) need(`${t.id} ${k}`, t.ui[k], t.ui.bg, 2.5);
  }
  assert.deepEqual(fails, []);
});

test("system follows the OS preference; unknown ids fall back to it", () => {
  assert.equal(resolveTheme("system", true).id, "dark");
  assert.equal(resolveTheme("system", false).id, "light");
  assert.equal(resolveTheme("nope", true).id, "dark");
  assert.equal(resolveTheme("nord", false).id, "nord");
  assert.ok(isThemeId("system") && isThemeId("darcula") && !isThemeId("x") && !isThemeId(3));
});
