import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";
import { loadGlobalSettings } from "./lib/settings.ts";
import { setTheme } from "./lib/themeState.svelte.ts";

setTheme(loadGlobalSettings().theme); // before mounting, so there is no flash of the wrong theme
mount(App, { target: document.getElementById("app")! });
