# Glass surfaces

Rules for styling the renderer. Tokens live in `src/styles/globals.css`.

- Panes on the canvas are `<Floater>` / `.sp-floater`: a near-opaque tint (0.94 or more), with no live blur because the canvas is a flat colour. The glass look comes from the lit rim and the shadow, not from seeing through the content. A Floater inside a pane or dialog turns into a flat raised card by itself, so don't add `bg-sp-surface` to one.
- Menus, dialogs, drawers and tooltips use `.sp-overlay` or `.sp-menu`. They are opaque, so nothing behind them shows through. The border, the shadow and a tone lighter than a pane set them apart. No surface has a `backdrop-filter`.
- `bg-sp-surface`, `-hi` and `-lo` are see-through tints. Anything that content scrolls or sits under (sticky headers, hover actions) needs `bg-sp-solid`.
- On the bare canvas use `text-sp-text`, `text-sp-muted` or a status colour (`text-danger`, `text-warning`), never `text-sp-dim` or a method colour (`glassContrast.test.ts`).
- The space around and between panes is the `pane` spacing token (`gap-pane`, `p-pane`): 8px, 6px in compact density. Don't hand-pick another gap for it.
- Keep pane chrome to one row where it fits: the window is often only 650px tall. A pane narrows by hiding labels with container queries, and an icon-only control keeps its accessible name.
- Selected tabs and segments use `.sp-tab` / `.sp-lozenge`, keyed to `aria-selected`, not an underline.
- Text fields are filled with `bg-sp-field`; `bg-sp-surface-lo` is for recessed areas that are not editable.
- The canvas behind the panes is one flat colour, `--sp-bg`. No gradients, glows or pictures in the app. The homepage (`site/assets/glass-*.webp`) and docs (`docs-site/src/assets/glass-*.webp`) keep their own backdrop; those two use identical files, so change both.
- `prefers-reduced-transparency` and `prefers-contrast: more` turn every pane solid.
