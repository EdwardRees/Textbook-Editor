// CodeMirror theme built entirely from the CSS variables set by the app theme (see themes.ts), so one definition serves
// every theme. `dark` only selects which of CodeMirror's built-in base styles it extends; the editors reconfigure when it flips.
import { EditorView } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { tags as t } from "@lezer/highlight";

const v = (name: string) => `var(--${name})`;

function chrome(dark: boolean): Extension {
  return EditorView.theme(
    {
      "&": { color: v("fg"), backgroundColor: v("editor-bg") },
      ".cm-content": { caretColor: v("caret") },
      ".cm-cursor, .cm-dropCursor": { borderLeftColor: v("caret") },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
        backgroundColor: v("selection"),
      },
      ".cm-activeLine": { backgroundColor: v("active-line") },
      ".cm-gutters": {
        backgroundColor: v("gutter-bg"),
        color: v("gutter-fg"),
        border: "none",
        borderRight: `1px solid ${v("border")}`,
      },
      ".cm-lineNumbers .cm-gutterElement": { color: v("gutter-fg") },
      ".cm-activeLineGutter": { backgroundColor: v("active-line"), color: v("fg") },
      ".cm-foldPlaceholder": { backgroundColor: v("panel"), border: `1px solid ${v("border")}`, color: v("muted") },
      "&.cm-focused .cm-matchingBracket": { backgroundColor: v("selection"), outline: "none" },
      "&.cm-focused .cm-nonmatchingBracket": { color: v("err") },
      ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--accent) 22%, transparent)" },
      ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--warn) 30%, transparent)", outline: `1px solid ${v("warn")}` },
      ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--accent) 40%, transparent)" },
      ".cm-panels": { backgroundColor: v("panel"), color: v("fg") },
      ".cm-panels.cm-panels-top": { borderBottom: `1px solid ${v("border")}` },
      ".cm-panels.cm-panels-bottom": { borderTop: `1px solid ${v("border")}` },
      ".cm-panel button, .cm-button": { backgroundImage: "none", backgroundColor: v("panel"), color: v("fg"), border: `1px solid ${v("border")}` },
      ".cm-textfield": { backgroundColor: v("bg"), color: v("fg"), border: `1px solid ${v("border")}` },
      ".cm-tooltip": { backgroundColor: v("panel"), color: v("fg"), border: `1px solid ${v("border")}` },
      ".cm-tooltip .cm-tooltip-arrow:before, .cm-tooltip .cm-tooltip-arrow:after": { borderTopColor: "transparent", borderBottomColor: "transparent" },
      ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: v("accent"), color: v("on-accent") },
    },
    { dark },
  );
}

const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword, t.definitionKeyword, t.moduleKeyword], color: v("syn-keyword") },
    { tag: [t.string, t.special(t.string), t.regexp, t.character], color: v("syn-string") },
    { tag: [t.number, t.bool, t.null, t.atom, t.constant(t.name)], color: v("syn-number") },
    { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: v("syn-comment"), fontStyle: "italic" },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))], color: v("syn-func") },
    { tag: [t.className, t.typeName, t.namespace], color: v("syn-type") },
    { tag: [t.variableName, t.propertyName, t.name, t.self], color: v("syn-variable") },
    { tag: [t.tagName, t.angleBracket], color: v("syn-tag") },
    { tag: [t.link, t.url], color: v("syn-link") },
    { tag: t.link, textDecoration: "underline" },
    { tag: [t.heading, t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6], color: v("syn-heading"), fontWeight: "bold" },
    { tag: t.strong, fontWeight: "bold" },
    { tag: t.emphasis, fontStyle: "italic" },
    { tag: t.strikethrough, textDecoration: "line-through" },
    { tag: [t.monospace, t.quote], color: v("syn-string") },
    { tag: [t.meta, t.processingInstruction, t.contentSeparator, t.annotation, t.punctuation], color: v("syn-meta") },
    { tag: t.operator, color: v("syn-keyword") },
    { tag: t.invalid, color: v("err") },
  ]),
);

export function editorTheme(dark: boolean): Extension {
  return [chrome(dark), highlight];
}
