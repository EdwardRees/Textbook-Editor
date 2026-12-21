# Nested sections: design

## Intent
Chapters can have sections that nest to any depth (Boolean Algebra > Chaining Conditions > not), so the author and the
generated book show how topics are encapsulated. Applies to the chapter tree, book.toml, the build/SUMMARY, validation,
link handling, the viewer URL and mdBook import.

## Goals / non-goals
- Goals: arbitrary depth; existing flat books keep working unchanged; git-friendly plain files.
- Non-goals: drag-to-reparent (a section is moved under another parent by recreating it); changes to student/instructor edition logic.
- Anti-goal: any change that rewrites existing flat `book.toml` files or file locations.

## Storage
- A section name is a slash path: `"chaining-conditions/not"`. `[textbook.sections]` stays a flat ordered list per chapter.
- Depth = number of slashes. Children follow their parent in list order: a parent is directly followed by its descendants (error otherwise, naming the parent). A parent must itself be in the list (error otherwise, naming the missing parent).
- Files: `chapters/<slug>/chaining-conditions.md` (parent page) and `chapters/<slug>/chaining-conditions/not.md` (child).
- Each segment obeys today's rule: plain file stem, not chapter/readme/index/summary.
- Build output: `src/<slug>/chaining-conditions.md`, `src/<slug>/chaining-conditions/not.md`; SUMMARY.md indents by depth.
- Drafts keyed `slug/a/b`.

## Chapter tree UI
Indented by depth with guides; arrow collapses nodes with children; `+ New section` on a chapter adds top-level, on a section adds a child;
up/down moves among siblings with the subtree; removing a section removes its descendants (menu states the count; "Delete file" deletes all their files).

## Import
Nested SUMMARY depth is preserved (no flattening). Title-only parents become draft sections.

## Approaches considered
(1) slash-path names in the flat list (chosen); (2) nested TOML structure (verbose, breaks the current format).
