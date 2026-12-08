---
title: Resizable dialogs
type: synthesis
tags: [ui, dialogs, settings, pointer-events, dpi, accessibility, layout]
sources: []
created: 2026-11-15
updated: 2026-12-08
---

# Resizable dialogs

Every modal dialog built on `src/Dialog.tsx` can be resized by its edges and corners like a
window (since 2026-12-08; before only the settings dialog, 2026-11-15). Code: `src/dialogSize.ts` (pure rules: limits, drag arithmetic, keys, stored value),
`src/DialogResize.tsx` (`useDialogSize`, `DialogResizeHandles`), `src/Dialog.tsx` (the frame).
The Team window (`src/TeamWindow.tsx`) is not a `Dialog` and carries the same grips itself
(`.dialog.resizable`).

## Structure

The overlay holds a **dialog frame** (`.dialog-frame`) with `role="dialog"`, the focus trap, the
chosen size and the eight grips; inside it the panel (`.dialog <kind>`) carries the look. The grips
sit beside the panel, not in it, so they neither scroll away with the content nor get cut off by
the panel's `overflow`, and the corner grip stays inside the focus trap.

| State | Frame | Panel |
| --- | --- | --- |
| No chosen size (default) | as large as the panel | the size its own CSS gives it |
| Chosen size (`.sized`) | inline `width`/`height` on whole device pixels | fills the frame, `overflow: auto`, so the content scrolls inside |

The sized rule is `.overlay > .dialog-frame.sized > .dialog` (four classes): with three it lost to
kinds that set their width with three classes later in the file (`.dialog.template-dialog.small`
stayed 400 px wide inside a 700 px frame, checked headless on 2026-12-08).

Flex-column dialogs whose lists already take the free room (`flex: 1; min-height: 0`), such as
Settings, "Add model" and the quick access (`.launcher-list` loses its fixed `max-height` once
sized), grow their list instead of scrolling the whole panel.

## Rules

| Rule | Value | Why |
| --- | --- | --- |
| Standard size | none (`standard: null`): the panel's own size; Settings keeps 936 × 672 | a dialog that was never resized looks exactly as before |
| Minimum | 320 × 160 (`DIALOG_MIN`), Settings 640 × 420 | below that text and buttons break; a smaller window still wins |
| Maximum | the window less 16 px on each side | as the stylesheet already kept it |
| Remembered | per kind of dialog in `localStorage`, key `hangar.dialogSize.<classes>` (`dialogSizeKey`), else the fixed title id, else one shared entry; Settings keeps `hangar.settingsDialogSize` | the size belongs to this computer's screen, not to the synced settings |
| Reset | double click on any grip | forgets the stored size; back to the standard or the own size |
| Keyboard | only the lower right corner is a Tab stop; arrows change width and height by 16 px; `aria-valuetext` says "W × H px" | eight extra Tab stops per dialog would be noise |
| Centered dialog | the pointer's way counts twice | it grows to both sides; the edge stays under the pointer |
| Dialog held at its top (`.launcher`, quick access) | no grips on the top edge, downward way counts once, the frame ends 16 px above the window's bottom | the overlay pins its top |
| Dialog placed beside something (`resize={false}`, the queued message opened from a row) | no grips | the arithmetic assumes a dialog the overlay places |

A drag writes the size to the frame's style at most once per animation frame; React and storage
get it once, at pointer up. A size stored larger than the window is clamped while shown and given
back when the window grows; the stored preference is not overwritten.

## Behaviour of the grips

- **Grips** on all four edges and corners, 8 px wide, straddling the border so the hit area reaches
  4 px outside the dialog. Cursors `ns-resize`, `ew-resize`, `nesw-resize`, `nwse-resize`. The lower
  right corner shows two faint diagonal strokes as the visible hint.
- **Symmetric growth:** the overlay centers the dialog, so every edge changes the size by twice the
  pointer's way and the dragged edge stays under the pointer (`dragDialogSize`). Always computed from
  the size at the press, so after a limit the edge meets the pointer again where it left it.
- **Limits** of the settings dialog: standard 936 by 672 (matches `--large-dialog-width` and
  `--large-dialog-height`), minimum 640 by 420 (section list and a field row side by side); other
  dialogs see Rules above. A window smaller than the minimum wins, so the dialog still fits
  (`clampDialogSize`).
- **Window resize:** the chosen size is kept as preferred; the shown size is that clamped to the
  current window, so a window made smaller and then larger gets the chosen size back.
- **Double click** on any grip: standard (or own) size, the remembered size is forgotten.
- **Keyboard:** only the lower right corner grip is in the Tab order (role `separator`, labelled);
  Left and Right change the width, Up and Down the height, 16 px per press. The edges are labelled
  separators outside the Tab order, so the dialog does not get eight extra stops.
- **Remembered** per computer in `localStorage` (`hangar.settingsDialogSize`, JSON, validated as
  `unknown`, every access in try/catch), like other comfort values (`notesSide.ts`, `layout.ts`).

## Performance and rendering

- Pointer Events with `setPointerCapture`; the size is applied at most once per animation frame
  straight to the dialog's inline style. React state and storage get it once, on pointer up, cancel or
  lost capture, so the dialog's content does not render on every pointer move.
- Pointer coordinates and CSS sizes are both CSS pixels, so no scaling factor enters the drag. The shown
  size is snapped so that the centered dialog's left and top edge fall on whole device pixels at any
  `devicePixelRatio` (`snapDialogSize`); a box between device pixels blurs its text at 125 % or 150 %.

> [!question] Unverified
> That the resize cursor stays while the pointer is captured and leaves the grip during a fast drag
> (Chromium and WebView2 take the cursor from the capturing element), and the blur avoided by snapping,
> were not checked in the running window.

## Not decided here

- A dialog whose own CSS caps an inner list with a fixed `max-height` keeps that cap when made
  larger; such lists need `flex: 1` in their dialog to profit (done for the quick access and "Add
  model").
