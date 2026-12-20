// Applies the chosen theme to <html> and exposes whether it is dark (the editors reconfigure when that flips).
import { DEFAULT_THEME, SYSTEM_THEME, resolveTheme, themeVars } from "./themes.ts";

export const themeState = $state({ id: DEFAULT_THEME, dark: false });

let mq: MediaQueryList | undefined;

function apply() {
  const def = resolveTheme(themeState.id, !!mq?.matches);
  const root = document.documentElement;
  for (const [k, val] of Object.entries(themeVars(def))) root.style.setProperty(k, val);
  root.style.colorScheme = def.dark ? "dark" : "light"; // scrollbars and form controls follow
  root.dataset.theme = def.id;
  themeState.dark = def.dark;
}

export function setTheme(id: string) {
  if (!mq && typeof window !== "undefined" && window.matchMedia) {
    mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", () => { if (themeState.id === SYSTEM_THEME) apply(); });
  }
  themeState.id = id;
  apply();
}
