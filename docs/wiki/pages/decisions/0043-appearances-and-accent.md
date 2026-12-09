---
title: "ADR 0043: Appearances and accent color"
type: decision
status: accepted
superseded_by:
tags: [ui, design-tokens, accessibility, terminal, settings]
sources: []
created: 2026-12-06
updated: 2026-12-09
---

# ADR 0043: Appearances and accent color

## Context
Up to 0.20.0 Hangar had two looks, light and dark, plus "System". The owner found the light look
far too bright (white window, white terminal, white dialogs) and asked for more appearances than
light and dark. Many parts of the app only tell light from dark: the `:root[data-theme="light"]`
block in `src/styles.css`, the second brain's ink, the file viewer themes, the terminal schemes
other than Hangar's, the state colors (`stateLook.ts`) and the README mock.

## Options
1. More `data-theme` values, each a full copy of the light or dark CSS block. Every rule that
   says `[data-theme="light"]` would need a list of themes; the blocks would drift apart.
2. Keep `data-theme` as the mode (light or dark) and lay an appearance's own tokens over the
   mode's block. Chosen.
3. Derive every appearance by formula from light or dark (lighten, warm, darken). Fewer values,
   but the results cannot be tuned by eye, and contrast would still need checking.

## Decision
- **Twelve appearances** (`src/appearance.ts`; seven at first, the owner asked for twelve on
  2026-12-09: Sage, Blossom, Ocean, Plum and Espresso joined), each marked light or dark
  (`mode`): Light (revised: light gray instead of white, softer lines), Paper (warm off-white),
  Sage (gray-green), Blossom (dusty rose), Fog (medium gray), Twilight (muted blue-gray), Ocean
  (petrol), Plum (deep violet), Espresso (warm brown), Dark (unchanged), Midnight (almost black,
  for OLED) and High contrast. High contrast is **dark**: agent CLIs draw for dark terminals, and
  most operating systems' contrast themes are dark.
- **Mode and tokens.** `applyAppearance` sets `data-theme` to the mode (so every existing light
  rule keeps working), `data-appearance` for scoped rules (the notes panel's look),
  `color-scheme`, and
  the appearance's tokens as custom properties on the root, where they win over the mode's block.
  Every appearance sets the seven surfaces (`--bg`, `--panel`, `--panel-raised`, `--hover`,
  `--border`, `--text`, `--muted`) and the four accent tokens; it may override further tokens of
  its mode's block (state colors, link group colors, diff colors, avatar, shadows). Light and Dark
  carry exactly the values of their CSS blocks; `appearance.test.ts` compares them.
- **Accent color**: blue (default), green, violet, orange, pink. One table per appearance with
  `--accent` (links, focus, selection), `--primary`, `--primary-hover` and `--on-primary`, tuned
  per appearance (deep on light and medium gray, light on dark, bright with black button text in
  high contrast).
- **Contrast is a test.** `contrastPairs` and `contrastProblems` (pure functions) list what every
  appearance with every accent keeps: text, muted text, links and the state colors as text on
  every surface 4.5 : 1 (7 : 1 in high contrast), at least 3 : 1 (4.5 : 1) on a hovered row;
  button text on both button states; the sub-agent count, the worktree mark and the link group
  colors as controls 3 : 1 (4.5 : 1); diff text; error text on its background; in high contrast
  the edges as controls too. The test assembles the tokens as the window computes them (the
  mode's CSS block, then the appearance) and expects no problem.
- **Settings.** The stored `theme` keeps its name and now holds `system` or an appearance: `light`,
  `dark` and `system` from earlier versions keep their meaning, anything unknown reads as
  `system`. New: `lightAppearance` and `darkAppearance` (what "System" shows, each only of its
  mode, defaults Light and Dark) and `accent` (default blue).
- **Terminal.** Hangar's own scheme has one palette per appearance (`terminalSchemes.ts`), so the
  default terminal matches the window; every other scheme shows its light or dark variant, and a
  chosen scheme stays chosen. xterm's minimum contrast is 4.5 in light appearances, 7 in high
  contrast, off otherwise.
- **Choosing.** Settings > Appearance shows a tile per appearance with a small window drawn in its
  own colors, "System" first (its pair side by side), the pair as two selects while "System" is
  chosen, the accent as round dots. The sun in the sidebar and the app menu open the same list
  (`appearanceChoices`); beside "System" they name what it would show right now
  (`systemAppearanceOf`: the pair resolved for the system mode, also while a fixed appearance is
  stored). Quick access (Ctrl+Shift+P) lists `appearanceCommands` ("Theme: Paper", the current one
  marked) and leaves out the app menu's appearance submenu, which they cover. The accent, the pair
  and the appearance are catalog entries (`settingsCatalog.ts`, ADR 0041), so the settings search
  finds them; only the appearance is an essential setting of simple mode. The pair belongs to
  "System" and shows with it, as the rows below a switch do; the quick menu's "Accent color and
  more" opens Settings on the accent row, which simple mode then reveals.
- **Usage reports** keep the three values the backend and the website take (`system`, `light`,
  `dark`): a newer appearance is reported by its mode (`reportedTheme`), the accent not at all.

## Consequences
- The light look changes for everyone who used it: light gray surfaces, slightly deeper state
  colors and accent (the old ones did not reach 4.5 : 1 on gray). The README's light screenshots
  change with the next release.
- Dark keeps its look; only the hovered primary button became a little darker (white text was
  4.16 : 1 on `#3a7fc8`, now 4.72 : 1 on `#3676b9`).
- On Twilight the sub-agent count is a lighter red with dark digits: a red behind white digits
  cannot reach 3 : 1 against that panel at the same time.
- The notes panel in Hangar Note's look keeps its gold; it is one step deeper in light
  appearances and deeper still on Fog, and its chosen row has its own shade on Paper, Twilight and
  Midnight (`styles.css`, checked by `noteLookCss.test.ts`).
- The state colors' defaults (working, pause, failed) come from the appearance's own `--ok` and
  `--error` where it sets them (`stateLook.ts` `defaultColor`), so the breath's strength and the
  edges are measured from the color on screen; `appearance.test.ts` holds every appearance's
  breath to 4.5 : 1 for text and 3 : 1 for muted text.
- Parts that only know light and dark (second brain ink, file viewer) follow the mode. They are
  readable in every appearance but do not take its exact surfaces.
- A new appearance needs: a definition in `appearance.ts`, a Hangar terminal palette, a name in
  all 12 languages; the tests then hold it to the contrast rules.

## Evidence
- Contrast ratios computed with the WCAG 2 formula in `theme.ts` (`contrastRatio`), checked by
  `appearance.test.ts`, `terminalSchemes.test.ts`, `noteLookCss.test.ts` and
  `attentionLook.test.ts`.
- Lowest ratios measured on 2026-12-06, the five newer appearances on 2026-12-09 (the mode's CSS
  block plus the appearance; text, muted text and state colors on `--bg`, `--panel`,
  `--panel-raised` and, for text and muted text, `--hover`; the accent as text over all five
  accents; button text over all five accents on both button states):

| Appearance | Mode | Level | Text | Muted text | Accent as text | Button text | State colors |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Light | light | AA | 10.71 | 4.83 | 5.07 | 6.66 | 4.97 |
| Paper | light | AA | 9.88 | 5.19 | 5.25 | 6.89 | 5.07 |
| Sage | light | AA | 10.35 | 5.38 | 5.15 | 6.89 | 5.47 |
| Blossom | light | AA | 10.25 | 5.51 | 5.10 | 6.89 | 5.41 |
| Fog | light | AA | 8.07 | 5.50 | 5.20 | 10.38 | 5.00 |
| Twilight | dark | AA | 8.04 | 4.58 | 5.74 | 4.72 | 5.04 |
| Ocean | dark | AA | 9.58 | 5.21 | 5.70 | 4.72 | 6.20 |
| Plum | dark | AA | 10.09 | 5.38 | 6.17 | 4.72 | 6.71 |
| Espresso | dark | AA | 10.21 | 5.46 | 6.11 | 4.72 | 6.64 |
| Dark | dark | AA | 10.58 | 4.58 | 6.44 | 4.72 | 5.61 |
| Midnight | dark | AA | 10.98 | 5.02 | 7.67 | 4.72 | 6.68 |
| High contrast | dark | AAA | 15.13 | 10.21 | 11.06 | 11.73 | 8.72 |

> [!question] Unverified
> The appearances were checked in the README mock (Chromium) only, not in the WebView2 or WebKit
> app windows, and not with an operating system's own high contrast mode switched on.
