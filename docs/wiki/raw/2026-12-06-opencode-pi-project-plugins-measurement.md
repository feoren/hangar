# Measurement: project plugins of OpenCode 2.4.4 and project extensions of Pi 1.8.0

- Date: 2026-12-06
- Platform: Windows 11 Pro (10.0.26300), Git Bash
- Programs: OpenCode 2.4.4 (`@opencode/cli`, native `bin/opencode.exe`, a Bun bundle),
  Pi 1.8.0 (`@earendil-works/pi-coding-agent`, `dist/bundle/cli.js` under Node)
- Question: does either CLI load plugins or extensions that a project (a cloned repository, the
  working folder) brings along, also when Hangar starts it with its gate plugin, and in which
  order relative to Hangar's?
- No model was asked, no prompt sent. Subcommands that load the configuration and plugins:
  OpenCode `debug config --standalone` and `debug agents --standalone`, Pi `--help`.

## Setup

- A probe folder inside the working tree (deleted afterwards) with a test repository
  (`git init`) at `outer/repo`, a subfolder `sub`, and plugins in every candidate place.
- Each probe plugin, when imported, wrote `marker-<place>.txt` with the text `loaded` into the
  probe folder and appended one line (name, pid, whether `HANGAR_GATE` was set) to `order.log`.
  Nothing else (no network, no other files).
- Isolation: `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `XDG_CONFIG_HOME`,
  `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `XDG_STATE_HOME` (Pi also `PI_CODING_AGENT_DIR`, plus
  `PI_OFFLINE=1`) pointed into the probe folder. `OPENCODE_CONFIG_DIR` was not used (it triggers
  an npm install, see `2026-11-12-opencode-gate-live-measurement.md`). Every run under
  `timeout 40`.
- Hangar's start rebuilt: OpenCode with `--standalone` and
  `OPENCODE_CONFIG_CONTENT={"plugins":["file:///<probe>/hangar-gate"]}` (a folder with
  `index.ts`), Pi with `-e <probe>/hangar-gate.ts`; both with `HANGAR_GATE=1234:tok`.
- After the runs: no `package.json`, no `node_modules` in the probe folders (no npm install), no
  remaining `opencode.exe` process.

## OpenCode 2.4.4

Command: `opencode.exe debug config --standalone` (the same result with `debug agents
--standalone`), working folder `outer/repo` or `outer/repo/sub`.

| Place | Loaded |
| --- | --- |
| `<repo>/.opencode/plugin/x.ts` | yes (marker) |
| `<repo>/.opencode/plugins/x.ts` | yes |
| `<repo>/.opencode/plugins/<folder>/index.ts` | yes |
| `<repo>/opencode.json`, `plugins` with a `file:///` folder holding `index.ts` | yes |
| `<repo>/opencode.jsonc`, `plugins`, folder | yes |
| `<repo>/.opencode/opencode.json`, `plugins`, folder | yes |
| key `plugin` (the 1.x name) with a folder | yes (`debug config` lists it under `plugins`) |
| a `plugins` or `plugin` entry naming a `.ts` file directly (also `index.ts`) | no marker [whether such entries are ignored or the dummy plugin shape was refused is not settled] |
| `<repo>/.claude/plugins/`, `<repo>/.agents/plugins/` | no |
| `<cwd>/.opencode/plugins/` in subfolder `sub` | yes |
| `.opencode/plugins/` in folders above the git root (`outer`, and two levels higher) | yes |
| `opencode.json` in a folder above the git root | yes |
| `~/.config/opencode/plugins/` (the user's, in the probe home) | yes |

- With Hangar's start (`--standalone` plus `OPENCODE_CONFIG_CONTENT`) all of the above load as
  well; Hangar's plugin is not exclusive.
- Order in `order.log` (working folder `outer/repo/sub`), all with the same pid and all with
  `HANGAR_GATE=1234:tok`:
  1. the user's plugins (`~/.config/opencode/plugins`)
  2. project `.opencode/plugins` from the top down: folders above, the repository root, the
     working folder (within one: `plugin/`, then folders, then files)
  3. `plugins` of `opencode.json` and `opencode.jsonc`, from the outside in
  4. Hangar's plugin from `OPENCODE_CONFIG_CONTENT`, last
- Asked: no question, no trust prompt.
- Source (readable JavaScript in the Bun bundle, found with `grep -a` in `opencode.exe`): a
  function takes the nearest folder with `.git` or `.hg`, another lists every ancestor up to the
  file system root (`o.dirname(n)===n`); the configuration loader walks
  `o.up({targets:["."],start:l.directory})` over `[".claude",".agents",".opencode",...]`, and the
  `.../plugins` paths are built from `.opencode` folders. The measurement above the git root
  shows the walk upwards; where it ends was not measured.

## Pi 1.8.0

Command: `node <npm>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js --help
[flags]`, stdin `/dev/null`, not interactive. Pi only warned "No models available".

| Place or condition | Loaded |
| --- | --- |
| `<cwd>/.pi/extensions/*.ts` and `*/index.ts`, not interactive, no flag (`defaultProjectTrust` = ask) | no |
| `<cwd>/.pi/settings.json` with `extensions` (paths relative to `.pi`), no trust | no |
| `-e hangar-gate.ts`, no trust | yes |
| `-na -e ...` | Hangar's yes, the project's no |
| `-a -e ...` (trust for the run) | yes, all: `.pi/extensions/*.ts`, `*/index.ts` and the `settings.json` entry |
| `defaultProjectTrust: "always"` in the agent folder, no flag | yes |
| `trust.json` with `{ "<parent folder>": true }`, working folder below it | yes (the nearest stored decision also covers subfolders) |
| `.pi/extensions` in folders above the working folder (`outer/repo/.pi`, `outer/.pi`), working folder `sub`, with `-a` | no |
| `<agent folder>/extensions/` (the user's) | yes, always, no trust needed |

- Trust: Pi 1.8.0 has "project trust" (new since 1.5.2). Project resources (`.pi/settings.json`,
  `.pi/extensions`, `.pi/skills`, ...) load only once the folder is trusted. Order of the decision
  (`docs/security.md`, `resolveProjectTrusted`): `--approve`/`--no-approve`, a `project_trust`
  handler of a user or `-e` extension (the first yes or no wins), the stored decision in
  `<agent folder>/trust.json` (nearest parent), `defaultProjectTrust` (`ask`, `always`, `never`).
  Interactive runs ask "Trust project folder? ... execute project extensions"
  (`dist/core/project-trust.js`, `selectProjectTrustOption`); print, json and rpc modes do not ask
  and skip project resources with `ask` or `never` (measured). The TUI prompt itself was not run
  [UNVERIFIED wording].
- `docs/security.md` states that project trust is no security boundary.
- Order relative to Hangar's `-e`: the `-e` extension always loads first. With `-a`: `-e`, then
  the project's (`settings.json` entries, then `.pi/extensions`), then the user's
  (`hangar-e repo-settings-extensions repo-ext-dir repo-ext-file user-ext`). With a stored or
  default decision: `-e`, the user's, then the project's (`hangar-e user-ext sub-ext`). Source:
  `dist/core/resource-loader.js` `reload()` (`mergePaths(cliEnabledExtensions,
  enabledExtensions)`, `loadProjectTrustExtensions`).
- All in one Node process (same pid) with the same `process.env`, `HANGAR_GATE` included.
- Paths (source): the project folder is `join(cwd, ".pi")`, no walk upwards
  (`package-manager.js` `projectBaseDir`, `settings-manager.js:124`). `.ts` and `.js` directly in
  `.pi/extensions/` and `*/index.ts|js`; per docs also a `package.json` with `pi.extensions`;
  names starting with a dot and `node_modules` are skipped. Only `.agents/skills` is searched
  along the ancestors up to the git root (skills only, behind trust). `packages` in
  `.pi/settings.json` install and load only after trust per `docs/packages.md` [UNVERIFIED live].

## Not covered

- OpenCode: only `debug config` and `debug agents` ran, no session; that `run` and the TUI load
  the same plugins is [UNVERIFIED] (same loader). The probe plugins were dummies
  (`export default { id, setup() {} }`); whether OpenCode accepted them as valid V2 plugins was
  not checked, only that they were imported (their module code ran).
- Pi: the interactive trust question was not started; the user's real `~/.pi/agent/trust.json`
  was not read (isolated runs).
