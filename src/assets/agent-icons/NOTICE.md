# Agent icons: sources and licenses

One `<id>.svg` per entry of the agent catalog (`src-tauri/src/agent_catalog.toml`). Each icon is a
24 × 24 rounded tile with a monogram drawn for Hangar: one or two letters for the product, set in
the system UI font. No logo artwork is copied, traced or adapted, and no icon reproduces the shape
of a vendor's mark. These files are part of Hangar and under its MIT license.

## Trademarks

The product names shown here are trademarks of their owners. Hangar names them only to show which
agent CLI a session runs (nominative use). Their use does not imply that any owner endorses or is
affiliated with Hangar. Owners who want an icon changed or removed can open an issue.

## Monograms

The tile color is taken from the product's website where one stood out, from Hangar's badge
palette, or chosen for Hangar so the icons stay apart in the sidebar. A color may hint at the
product; it never imitates a logo. The bold letters reach at least 3 : 1 against their tile (WCAG
AA for large text), all but `droid.svg` (4.3 : 1) even 4.5 : 1; a test (`src/agentIcons.test.ts`)
checks this and that no two icons share their letters.

| File              | Product                      | Letters | Tile color                                       |
| ----------------- | ---------------------------- | ------- | ------------------------------------------------ |
| `claude.svg`      | Claude Code (Anthropic)      | C       | Hangar palette (amber)                           |
| `codex.svg`       | Codex CLI (OpenAI)           | Cx      | near black, as on developers.openai.com/codex    |
| `gemini.svg`      | Gemini CLI (Google)          | G       | indigo, chosen for Hangar                        |
| `antigravity.svg` | Antigravity CLI (Google)     | Ag      | Google blue, as on antigravity.google            |
| `copilot.svg`     | GitHub Copilot CLI           | Co      | green, chosen for Hangar                         |
| `cursor.svg`      | Cursor CLI (Anysphere)       | Cu      | deep cyan, chosen for Hangar                     |
| `kimi.svg`        | Kimi Code CLI (Moonshot AI)  | K       | navy, chosen for Hangar                          |
| `qwen.svg`        | Qwen Code (Alibaba)          | Q       | plum, chosen for Hangar                          |
| `kiro.svg`        | Kiro CLI (AWS)               | Ki      | dark tile with violet letters, as on kiro.dev    |
| `opencode.svg`    | OpenCode                     | O       | zinc grey, chosen for Hangar                     |
| `aider.svg`       | Aider                        | A       | Hangar palette (teal)                            |
| `goose.svg`       | Goose                        | Gs      | Hangar palette (green)                           |
| `crush.svg`       | Crush (Charm)                | Cr      | pink, as on charm.land                           |
| `pi.svg`          | Pi                           | Pi      | charcoal, chosen for Hangar                      |
| `omp.svg`         | Oh My Pi                     | OP      | Hangar palette (violet)                          |
| `forge.svg`       | ForgeCode                    | F       | orange, as on forgecode.dev                      |
| `kode.svg`        | Kode CLI                     | Ko      | Hangar palette (blue)                            |
| `codebuff.svg`    | Codebuff                     | Cb      | Hangar palette (rose)                            |
| `cline.svg`       | Cline CLI                    | Cl      | wine red, chosen for Hangar                      |
| `vibe.svg`        | Mistral Vibe (Mistral AI)    | V       | ochre, chosen for Hangar                         |
| `droid.svg`       | Droid (Factory)              | D       | orange, as on factory.ai                         |
| `amp.svg`         | Amp                          | Am      | dark tile with orange letters, as on ampcode.com |
| `hermes.svg`      | Hermes Agent (Nous Research) | He      | Hangar palette (slate)                           |
| `openclaw.svg`    | OpenClaw                     | OC      | Hangar palette (red)                             |

## History

Up to Hangar 0.19.0, ten of these icons (`claude`, `gemini`, `copilot`, `cursor`, `kimi`, `qwen`,
`opencode`, `pi`, `cline`, `vibe`) showed the product's mark in white on a tile in its brand color,
with path data from [Simple Icons](https://simpleicons.org/) 16.37.0 (CC0-1.0; the Copilot path
from Primer Octicons, MIT, Copyright (c) GitHub Inc.). A mark recolored and set on a tile is a
changed logo, and brand guidelines restrict how a mark may be colored (GitHub's, for example,
allow its logos only in white, black and in few cases grey or green), so those marks were
replaced by monograms. No Simple Icons or Octicons data is in these files any more.
