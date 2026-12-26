---
name: restura-ui
description: The rules for Restura's app UI. Text, layout, behaviour, which component to reuse, and the checks to run. Use it before you add, change, restyle, review or reword anything a user sees in src/ (a screen, panel, dialog, drawer, form, table, tab, button, label, tooltip, empty state, toast, error message or chart), including a small copy change. Also use it when a protocol, setting or backend change adds a message, a status or a field that the app will show.
---

# Restura UI

People use Restura to send a request and read the answer. Each screen shows what they act on and nothing else.

`docs/agents/glass-ui.md` has the surfaces, colours and spacing tokens. Read it too. This skill covers everything else that a change to the app UI needs. It does not cover the homepage (`site/`) or the docs site.

## Steps

1. Read the screen you change and its siblings. The protocol clients, the settings sections and the collection dialogs each share one layout, so a change to one applies to all that show the same thing.
2. For a large redesign (a new structure for a screen or for the app frame), draw about 3 options that differ in structure, not only in style. Look at how good products solve the same problem first. Then stop and wait for the owner to choose. Smaller changes need no options.
3. Build it from the components below. Add a component only when none fits.
4. Look at your own result as a critic. For each word, border, number, icon and button ask: what would the user do differently without it? Nothing means delete it. Do this before you show it.
5. Remove what the change leaves behind: props, helpers, CSS, store fields, settings keys and exports with no use, and their tests.
6. Run the checks at the end of this page.

## Never remove

Less text never means less safety. These stay on the page, and never only in a tooltip:

- A warning for a risky setting, shown while the setting is on: certificate checks off, credentials sent in clear text or to another host, private network access, redaction off, scripts that can read secrets or cookies.
- What an approval card needs for a decision: who asks, what will run, its arguments, and which credentials it uses.
- What leaves the computer: exports with secrets, telemetry, responses sent to an AI provider, a commit and push.
- Errors with their reason, and steps that have to be done.
- What a confirmation deletes or cannot undo.
- Why a control is disabled, when the screen does not already show it.

Shorten their words and keep the fact. When a setting is safe by default, keep the default screen quiet and show the warning once it is changed.

## Text

- Delete all text the user can act without. Do not explain what the label already says.
- Write plain, literal words. No slogans, cute headings or "X, not Y". No em dashes.
- Use words the user knows, never names from the code. One term for one thing on every screen, in the docs and in messages (see "Words").
- Show each fact once on a page.
- An input has one label. No line under it, except an error or a warning. What only some people need goes in a `HelpTip`.
- A button names its act: "Create workflow", "Delete collection". Never "Submit" or "OK". "Cancel", "Close", "Back" and "Done" are fine.
- Sentence case. No small headings above headings, no "01", "02", no capitals for looks. `GET`, `HTTP` and `JSON` are names.
- Do not join words with a dot, a bar or a dash. Use a sentence, two lines, or space between two elements. In a one-line string, such as an `aria-label` or a toast, use a comma or "in".

## Less UI

- Leave out what nobody acts on: counts, timestamps, number tiles and share bars.
- As few borders as possible, and never one inside another.
- No coloured left border as an accent.
- A badge is for an exception that has to be noticed: failed, unsaved, paused, reconnecting, desktop only. A normal state is plain text.
- Colour carries meaning only. Method and protocol colours are meaning.
- No glow, gradient, pulsing dot or decorative icon. Never `Sparkles` or `Wand2`: the AI assistant is `Bot`, format is `AlignLeft`. The logo keeps its own gradient.
- Hide a section that does not apply. Show an empty state only where the screen is about it, and give it a button only when the user can add what is missing.

## Layout

- Related items sit close together, with larger gaps between groups.
- A control sits next to what it changes. The environment switch sits by the tabs for that reason, and the app has no status bar.
- The main content is visible without scrolling on a 14-inch laptop. The desktop window is often only 650px tall. Check narrow widths too.
- Each view has one dominant element. In a protocol client it is the target bar.
- Use the width of the pane before wrapping or cutting text, and add no `max-w-*` to text.
- Edges line up exactly, and controls side by side have the same size.
- Nothing moves when it loads, is hovered or is selected. Reserve the room for a hover action. Never change font weight on selection.

## Behaviour

- A row that opens something is clickable as a whole, with a cue that shows before the pointer is on it.
- Summary first. A long list shows its first rows and "Show more".
- One skeleton in the shape of the final layout. Never two in a row, and never an empty state while loading.
- One filled button in a view. In a streaming client, Connect is filled until connected, then the compose action is.
- Never open a dialog from a dialog or a drawer. Ask in place.
- A tab, a section or a fixed filter is kept in the address. Typed text never is: a search can hold a host name or a token. State that belongs to one request tab stays in that tab.
- Everything works from the keyboard. An icon-only button has an accessible name and a tooltip.

## Consistency

- Reuse the component that exists, and change all sibling screens together.
- Simple is not bland: each screen keeps one strong anchor.
- Show a brand's logo in place of its name where the repo has one. Do not draw one yourself, and ask before adding a package for logos.
- Monospace is for literal machine text: URLs, headers, code, ids, status codes. Labels, help, empty states and menu options use the body font.
- Charts have straight lines and square marks, and always show a point that stands alone.

## Which component

| For | Use |
| --- | --- |
| A pane on the canvas | `Floater` |
| An explanation some people need | `HelpTip` beside the label, never inside it and never inside a disabled `fieldset` |
| A yes or no inside a dialog or drawer | `InlineConfirm` |
| A short form or choice inside a dialog or drawer | `InlineStep` |
| A yes or no asked from the page | `ConfirmDialog` |
| A settings row, its help, note and warning | `FieldRow`, `FieldWarning` |
| Headers, params and metadata | `KeyValueTable`. Its blank last row adds an entry, so it needs no Add button |
| Tabs inside a pane | `SubTabBar`, `SubTabPanel` |
| Two to four exclusive choices | `Segmented` |
| A tab, section or fixed filter in the address | `useUrlChoice` |
| A list with more to show | `ShowMore` |
| A pane with nothing in it | `ResponseEmptyState`, or `LogEmpty` in a message log |
| The main action of a target bar | `PrimaryAction` |
| A streaming client | `StreamSplit`, `StreamPanes`, `StreamLog`, `LogDetail`, `ComposeBox`, and `OptionsPane` for connection settings |
| A method or protocol name | `MethodChip`, `ProtoChip` |
| Something the web app cannot do | `DesktopOnlyBadge`, with the capability declared in `src/lib/shared/capabilities.ts` |
| A count with its noun | `plural` in `src/lib/shared/plural.ts` |

Most are in `src/components/ui/spatial/` and `src/components/shared/`. Never write a raw colour, a raw Tailwind hue or a pixel font size: use the `sp-*` tokens.

## Words

| Say | Not |
| --- | --- |
| request | call (except a gRPC method), entry |
| response | result (HTTP, gRPC, GraphQL) |
| collection, folder | workspace, directory |
| environment | env |
| variable | binding, token (in a template) |
| secret | handle, SecretRef, vault |
| AI assistant | AI chat, copilot |
| desktop app | native app, Electron |
| settings | preferences, configuration |
| Options (the connection settings of a streaming client) | Config, Advanced |
| Connect, Disconnect | Open, Start, Stop |

When a new thing needs a name, search `src/` and `docs-site/` for the one it has already.

## Checks

These three print nothing new. The first finds only masked secrets, the second only scroll fades, the third only the logo, the skeleton, chips and codes:

```bash
grep -rnE '·|•' src --include=*.tsx | grep -v test
grep -rnE 'text-transform: *uppercase|gradient\(|infinite' src/styles
grep -rnE '\buppercase\b|Sparkles|Wand2|animate-(pulse|ping)|border-l-[2-9]|bg-gradient|font-bold' src --include=*.tsx | grep -v test
```

Then run the `verify` skill, which picks the tests for what you changed.

The end-to-end specs in `e2e/` and `e2e-electron/` find controls by their words, and so do the docs. Search both for every string you change and update them in the same change. Keep an accessible name when only the visible text goes.

Look at the result in the running app or the pull request's preview: light and dark, compact density, 1440, 820 and 500px wide. If you could not, say that nobody has seen it.

Update `docs-site/` when what a screen shows changes, and its pictures in `docs-site/src/assets/screenshots/`.
