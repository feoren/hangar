# Local LLM server icons: sources and licenses

The top bar shows one small badge per local model server. The marks come from
[Simple Icons](https://simpleicons.org/) 16.37.0 (npm package `simple-icons`,
<https://github.com/simple-icons/simple-icons>), retrieved 2026-11-27 from
`https://cdn.jsdelivr.net/npm/simple-icons@16.37.0/icons/<slug>.svg`. Simple Icons is released
under CC0-1.0, and the
[Simple Icons disclaimer](https://github.com/simple-icons/simple-icons/blob/develop/DISCLAIMER.md)
applies. The path data is unchanged; only the `role` attribute and the `<title>` were dropped and
`fill="currentColor"` was added, so the mark takes the text color of the light and dark theme.

| File           | Product   | Simple Icons slug | Icon license               | Source given by Simple Icons                                           |
| -------------- | --------- | ----------------- | -------------------------- | ---------------------------------------------------------------------- |
| `ollama.svg`   | Ollama    | `ollama`          | CC0-1.0 (no license entry) | <https://github.com/ollama/ollama/issues/2152#issuecomment-1905286922> |
| `lmstudio.svg` | LM Studio | `lmstudio`        | CC0-1.0 (no license entry) | <https://files.lmstudio.ai/lmstudio_icon2.svg>                         |

## Marks from the products' own repositories

Simple Icons has no mark for Llama (llama.app) or Strata, so these two come from the products' own
open source repositories, retrieved 2026-12-07. Both repositories are under the MIT License, whose
text covers the software and its documentation files and says nothing about trademarks or logos;
neither repository names a separate brand license.

| File           | Product           | Source file                                                                                      | License                                                      |
| -------------- | ----------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `llamaapp.svg` | Llama (llama.app) | `Assets/llama.svg` in <https://github.com/ggml-org/Llama-Windows> (the Windows app of llama.app) | MIT, Copyright (c) 2026 Hugging Face Inc.                    |
| `strata.svg`   | Strata            | `app/host/public/brand/strata-mark-light.svg` in <https://github.com/Niko1221/Strata>            | MIT, Copyright (c) 2026 Niko1221 and the Strata contributors |

Changes, so the marks match the other two in size and in the light and dark treatment:

- `llamaapp.svg`: the two path shapes are unchanged; the fixed `#111111` fills, the `width` and
  `height` and the `fill="none"` of the original were replaced by `fill="currentColor"` on the
  root element, so the mark takes the text color of the light and dark theme. The `viewBox`
  (600 by 600) stays.
- `strata.svg`: the original draws three rounded bars (`rect` elements, `rx` 3.5, two in a neutral
  color and the middle one in green) and carries an embedded content credentials block. Hangar keeps
  the geometry only: the three bars are written as one path with the same coordinates and
  `fill="currentColor"`, the colors and the metadata are dropped. The original `viewBox` (48 by 48)
  stays.
- The window reads the `viewBox` and every `d` attribute of these files (`src/LocalLlmBadges.tsx`),
  so a mark may have more than one shape or another coordinate system than the Simple Icons marks.

The MIT License requires its copyright and permission notice to stay with copies of the software.
For the two marks above, the notice is:

> Copyright (c) 2026 Hugging Face Inc. (`llamaapp.svg`), Copyright (c) 2026 Niko1221 and the Strata
> contributors (`strata.svg`)
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction,
> including without limitation the rights to use, copy, modify, merge, publish, distribute,
> sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
> NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
> OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Unsloth: a letter, not the logo

Unsloth's own logo is not used. The Unsloth repository (<https://github.com/unslothai/unsloth>)
is licensed Apache-2.0 for its core and AGPL-3.0 for Studio, and no page that was read on
2026-12-08 grants the use of its logo or says it may be shown in other products. Instead of
guessing, `unsloth.svg` is a plain letter "U" drawn by Hangar for this purpose (one path, 24 by 24,
`fill="currentColor"`, in the style of the other marks), so it carries no third-party rights and
no entry in the table above. It stands in for a logo until Unsloth's brand terms allow one;
replacing the file is all it takes.

## Magnitude: a letter, not the logo

Magnitude's own logo is not used. The Magnitude repository
(<https://github.com/magnitudedev/magnitude>) is licensed Apache-2.0, whose section 6 grants no
trademark rights, and no brand guideline that allows the logo in other products was found on
2026-12-22. `magnitude.svg` is therefore a plain letter "M" drawn by Hangar for this purpose, made
like the letter for Unsloth above (one path, 24 by 24, `fill="currentColor"`), so it carries no
third-party rights and no entry in the tables above. Replacing the file is all it takes once
Magnitude's brand terms allow a logo.

## Trademarks

Ollama, LM Studio, Llama (llama.app), Strata, Unsloth and Magnitude and their marks are trademarks
of their owners. Hangar uses them only to show whether that server runs on this computer (nominative use). Their use does not imply that any owner
endorses or is affiliated with Hangar. A license on the SVG data does not grant any trademark right.
