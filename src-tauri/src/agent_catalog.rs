//! Built-in catalog of known agent CLIs, merging with the user profiles and
//! detection of which of them are installed.
//!
//! The catalog is data, not code: a new agent is added as an `[[agent]]` in
//! `agent_catalog.toml`. User profiles take precedence; a profile with the same `id` replaces the
//! catalog entry completely.

use std::collections::{BTreeMap, HashSet};
use std::ffi::OsStr;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::install_source::{is_foreign_launcher, Packages, SelfUpdate};
use crate::instructions::StartPrompts;
use crate::model_sources::{ModelSupport, SourceNots};
use crate::profile::Profile;
use crate::resolve::resolve_all;
use crate::resolve::resolve_program;
use crate::start_model::{
    CloudProvider, LocalNote, LocalServer, LocalSpecs, ModelOption, RemoteNote, RemoteSpecs,
};
use crate::updates::{builtin_for_command, Latest, NpmVariant, PlatformHint};

pub const BUILTIN: &str = include_str!("agent_catalog.toml");

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogAgent {
    pub id: String,
    pub name: String,
    /// Program names without a path, searched in this order.
    pub commands: Vec<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub homepage: Option<String>,
    #[serde(default)]
    pub install_windows: Option<String>,
    #[serde(default)]
    pub install_unix: Option<String>,
    /// Arguments for the version query; for the default see [`crate::version::version_args`].
    #[serde(default)]
    pub version_args: Option<Vec<String>>,
    /// Arguments for resuming the last conversation; they replace `args`
    /// (see [`Profile::resume_args`]).
    #[serde(default)]
    pub resume_args: Option<Vec<String>>,
    /// Fresh start with a conversation id chosen by Hangar (see [`Profile::session_id_args`]).
    #[serde(default)]
    pub session_id_args: Option<Vec<String>>,
    /// Resume of the conversation with the stored id (see [`Profile::resume_id_args`]).
    #[serde(default)]
    pub resume_id_args: Option<Vec<String>>,
    /// Source of sub-agent transcripts (see [`Profile::sub_agents`]).
    #[serde(default)]
    pub sub_agents: Option<crate::subagents::SubAgentKind>,
    /// Source of the newest version (see [`Latest`]).
    #[serde(default)]
    pub latest: Option<Latest>,
    /// Other npm packages that ship the same command with their own version source (see
    /// [`NpmVariant`]).
    #[serde(default)]
    pub npm_variants: Vec<NpmVariant>,
    /// Update command per platform; an override of the detected update (see [`crate::install_source::plan`]).
    #[serde(default)]
    pub update_hint: Option<PlatformHint>,
    /// Package name per installer (see [`Packages`]).
    #[serde(default)]
    pub packages: Option<Packages>,
    /// The program's own update command (see [`SelfUpdate`]).
    #[serde(default)]
    pub self_update: Option<SelfUpdate>,
    /// What the agent gate can do with the program (see [`Capabilities`]).
    #[serde(default)]
    pub capabilities: Capabilities,
    /// How the program takes `HANGAR.md` (see [`Prompting::instruction_args`]).
    #[serde(default)]
    pub instruction_args: Option<Vec<String>>,
    /// How the program takes a first prompt (see [`Prompting::prompt_args`]).
    #[serde(default)]
    pub prompt_args: Option<Vec<String>>,
    /// How the program starts as one of its sub-agent definitions (see [`Prompting::agent_args`]).
    #[serde(default)]
    pub agent_args: Option<Vec<String>>,
    /// Which sub-agent definitions the program reads and how it takes a default model for them
    /// (see [`Prompting::agent_program`]).
    #[serde(default)]
    pub agent_program: Option<crate::agent_models::DefProgram>,
    /// The folders the program reads agent skills from (see [`SkillDirs`]).
    #[serde(default)]
    pub skill_dirs: Option<SkillDirs>,
    /// How a single skill is switched off for the program (see [`SkillSwitch`]).
    #[serde(default)]
    pub skill_switch: Option<SkillSwitch>,
    /// The program starts a background process outside its session's Job Object on purpose
    /// (`CREATE_BREAKAWAY_FROM_JOB`, Hermes Agent's gateway). Only then does the job allow it
    /// (`proctree.rs`); for every other program each child ends with the session.
    #[serde(default)]
    pub job_breakaway: bool,
    /// Verified commands of the program for the session menu (see [`crate::agent_commands`]).
    #[serde(default)]
    pub agent_commands: Vec<crate::agent_commands::AgentCommand>,
    /// The vendor's models the start menu offers (see [`Profile::models`]).
    #[serde(default)]
    pub models: Option<Vec<ModelOption>>,
    /// How a vendor model goes into the start (see [`Profile::model_args`]).
    #[serde(default)]
    pub model_args: Option<Vec<String>>,
    /// How a model's reasoning effort goes into the start (see [`Profile::effort_args`]).
    #[serde(default)]
    pub effort_args: Option<Vec<String>>,
    /// How the program runs against a local LLM server (see [`Profile::local`]).
    #[serde(default)]
    pub local: Option<LocalSpecs>,
    /// How the program runs against a cloud provider (see [`Profile::remote`]).
    #[serde(default)]
    pub remote: Option<RemoteSpecs>,
    /// Why the program cannot use a model source it has no launch for (see [`SourceNots`]).
    #[serde(default)]
    pub model_sources_not: SourceNots,
    /// The program answers in a note of Hangar Note (see [`NoteChat`]).
    #[serde(default)]
    pub note_chat: Option<NoteChat>,
}

/// The one model a program offers for a note, its smallest, and the first version whose switches
/// against tools, hooks and files were measured ([`crate::note_chat::claude`], ADR 0052).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NoteChat {
    pub model: String,
    pub min_version: MinVersion,
}

impl NoteChat {
    /// Only Claude Code has a measured way (`note_chat/claude.rs` knows its switches).
    fn validate(&self, agent: &str) -> Result<(), &'static str> {
        if agent != "claude" {
            return Err("note_chat is only measured for claude");
        }
        if !crate::start_model::valid_id(&self.model) {
            return Err("note_chat.model is no model id");
        }
        Ok(())
    }
}

/// How Hangar hands a program its global instructions and a first prompt
/// ([`crate::instructions`]). Belongs to the program like [`Capabilities`]: a user profile inherits
/// it only when it starts the catalog's program.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Prompting {
    /// Arguments placed before the start arguments that hand over `HANGAR.md`: `{text}` its
    /// content, `{toml_text}` the content as a TOML string, `{file}` its path. `None`: the program
    /// gets no instructions from Hangar.
    pub instruction_args: Option<Vec<String>>,
    /// Arguments appended to a fresh interactive start that make `{prompt}` its first user
    /// message. `None`: the program gets no first prompt.
    pub prompt_args: Option<Vec<String>>,
    /// Arguments placed right after the start arguments that start the session as the sub-agent
    /// definition `{agent}` (Claude Code `--agent <name>`, `agent_defs.rs`). `None`: the program
    /// cannot start as one, and the window offers none.
    pub agent_args: Option<Vec<String>>,
    /// The program's sub-agent definitions (format and folder) and how its sessions take a
    /// default model for them ([`crate::agent_models`]); it gets copies of the user's Claude
    /// Code definitions when that is not Claude Code itself ([`crate::agent_provision`]).
    pub agent_program: Option<crate::agent_models::DefProgram>,
    /// The folders the program reads skills from; `None`: Hangar lists none for it.
    pub skill_dirs: Option<SkillDirs>,
    /// How a single skill is switched off for the program; `None`: it has no such switch.
    pub skill_switch: Option<SkillSwitch>,
}

/// The folders an agent CLI reads skills (`SKILL.md` folders, agentskills.io) from, relative to
/// the home folder (`global`) or to a project folder (`project`), with `/` as separator.
#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SkillDirs {
    #[serde(default)]
    pub global: Vec<String>,
    #[serde(default)]
    pub project: Vec<String>,
}

/// Most folders one program lists per scope, and the longest one.
const MAX_SKILL_DIRS: usize = 8;
const MAX_SKILL_DIR_CHARS: usize = 80;

impl SkillDirs {
    /// Relative, forward slashes, no `..`, no empty or dot-only segment: the folders are joined
    /// to the home or a project folder and must stay below it.
    fn validate(&self) -> Result<(), &'static str> {
        let ok = |dir: &String| {
            !dir.is_empty()
                && dir.chars().count() <= MAX_SKILL_DIR_CHARS
                && !dir.contains(['\\', ':'])
                && !dir.starts_with('/')
                && dir.split('/').all(|part| {
                    !part.is_empty()
                        && part != "."
                        && part != ".."
                        && !part.contains(char::is_control)
                })
        };
        if self.global.len() > MAX_SKILL_DIRS || self.project.len() > MAX_SKILL_DIRS {
            return Err("skill_dirs lists too many folders");
        }
        if self.global.iter().chain(&self.project).all(ok) {
            Ok(())
        } else {
            Err("skill_dirs must hold relative folders with / and no ..")
        }
    }
}

/// How a program lets one skill be switched off without deleting it. Only mechanisms its docs
/// name (docs/wiki/pages/syntheses/skills-area.md); a program without one has no switch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillSwitch {
    /// Claude Code: `skillOverrides` in `~/.claude/settings.json`.
    ClaudeOverrides,
    /// Codex CLI: `[[skills.config]]` with `enabled = false` in `~/.codex/config.toml`.
    CodexConfig,
}

/// What Hangar's agent gate (team service step B, `gate.rs`) can do with a program. All false
/// unless the catalog says otherwise; evidence per agent in
/// docs/wiki/pages/syntheses/team-service-v1.md, section 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Capabilities {
    /// A hook can stop an edit before it happens and tell the agent why.
    #[serde(default)]
    pub pre_edit_block: bool,
    /// A hook can hand the agent facts as context.
    #[serde(default)]
    pub context_inject: bool,
    /// Hooks can be given to one session without touching the user's settings files.
    #[serde(default)]
    pub per_session_config: bool,
    /// How Hangar hands its hooks to one session of the program; `None` until a format for the
    /// program is built.
    #[serde(default)]
    pub hook_format: Option<HookFormat>,
    /// The recipe was run once against the live program and an edit was really held. Hangar
    /// offers only what works: a built but unmeasured recipe stays off.
    #[serde(default)]
    pub measured: bool,
    /// Oldest program version the recipe is known to work with (the measured or researched one);
    /// below it, or with the version unknown, the program is not offered for team sessions.
    #[serde(default)]
    pub min_version: Option<MinVersion>,
    /// Versions the recipe is not measured for although older and newer ones are (OpenCode 2.x
    /// before the measured 2.x release); the program counts as not measured there.
    #[serde(default)]
    pub version_gap: Option<VersionGap>,
}

/// The versions from `from` up to, not including, `below`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VersionGap {
    pub from: MinVersion,
    pub below: MinVersion,
}

impl VersionGap {
    pub fn contains(self, version: MinVersion) -> bool {
        self.from <= version && version < self.below
    }
}

impl Capabilities {
    /// The gate can be installed for one session and hold its edits, so the program can run as a
    /// team session. Purely from the catalog's data: no program is named in code. What the host
    /// adds (version, administrator settings) is [`Capabilities::team_ready`].
    pub fn gate(self) -> bool {
        self.gate_format().is_some()
    }

    /// The hook format the gate uses for the program, when the gate applies at all.
    pub fn gate_format(self) -> Option<HookFormat> {
        self.hook_format.filter(|format| {
            self.pre_edit_block && self.measured && format.reachable(self.per_session_config)
        })
    }

    /// [`Capabilities::gate`] on this machine: the installed `version` reaches
    /// [`Capabilities::min_version`] (an unknown version does not), and no administrator's system
    /// settings would be replaced by the session's file (`admin_settings`,
    /// [`crate::hook_recipes::admin_settings_present`]).
    pub fn team_ready(self, version: Option<&str>, admin_settings: bool) -> bool {
        self.team_block(version, admin_settings).is_none()
    }

    /// Why the program cannot be a team session on this machine, `None` when it can
    /// ([`Capabilities::team_ready`]). Checked in the order the catalog and then the host decide:
    /// no recipe, recipe not measured, administrator settings in the way, version unknown, inside
    /// [`Capabilities::version_gap`] (counts as not measured), or below the floor.
    pub fn team_block(self, version: Option<&str>, admin_settings: bool) -> Option<TeamBlock> {
        let reachable = self
            .hook_format
            .is_some_and(|format| format.reachable(self.per_session_config));
        if !(self.pre_edit_block && reachable) {
            return Some(TeamBlock::NoHooks);
        }
        if !self.measured {
            return Some(TeamBlock::NotMeasured);
        }
        if admin_settings {
            return Some(TeamBlock::AdminSettings);
        }
        let min = self.min_version?;
        let Some(installed) = version.and_then(MinVersion::parse) else {
            return Some(TeamBlock::UnknownVersion);
        };
        if self.version_gap.is_some_and(|gap| gap.contains(installed)) {
            return Some(TeamBlock::NotMeasured);
        }
        (installed < min).then(|| TeamBlock::BelowMinVersion {
            min: min.to_string(),
            installed: installed.to_string(),
        })
    }
}

/// Why a program cannot be a team session (`ProfileView::team_block`). `NoHooks` and
/// `NotMeasured` come from the catalog and cannot be fixed on this machine; the others can:
/// a version Hangar could not read, an older version, an administrator's settings file the
/// session's would replace, or a working folder fixed in the profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TeamBlock {
    NoHooks,
    NotMeasured,
    UnknownVersion,
    #[serde(rename_all = "camelCase")]
    BelowMinVersion {
        min: String,
        installed: String,
    },
    AdminSettings,
    FixedFolder,
    /// The switch in Settings that puts Hangar's entry into the program's own configuration is
    /// off, or the file cannot be vouched for.
    HookEntryOff,
}

/// A version as dotted numbers (up to four parts, missing ones count as 0), for the comparison
/// with a minimum. A pre-release or build suffix (`1.0.0-preview.1`, `2.1.3+abc`) is ignored, so a
/// preview counts as its release.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(try_from = "String")]
pub struct MinVersion([u64; 4]);

impl MinVersion {
    pub fn parse(text: &str) -> Option<Self> {
        let core = text
            .trim()
            .trim_start_matches(['v', 'V'])
            .split(['-', '+', ' '])
            .next()?;
        let mut parts = [0u64; 4];
        let mut count = 0;
        for part in core.split('.') {
            if count == parts.len() || part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit())
            {
                return None;
            }
            parts[count] = part.parse().ok()?;
            count += 1;
        }
        (count > 0).then_some(Self(parts))
    }
}

impl std::fmt::Display for MinVersion {
    /// Three parts always, the fourth only when set: `1.19.5`, `1.2.3.4`.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let [major, minor, patch, build] = self.0;
        write!(f, "{major}.{minor}.{patch}")?;
        if build != 0 {
            write!(f, ".{build}")?;
        }
        Ok(())
    }
}

impl TryFrom<String> for MinVersion {
    type Error = String;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        Self::parse(&text).ok_or_else(|| format!("not a version: {text}"))
    }
}

/// A way to give Hangar's hooks to exactly one session of a program. Each agent CLI has its own
/// hook configuration; a new one is another variant here plus its recipe in `hook_recipes.rs`,
/// installed by `gate_service.rs`. Evidence per format:
/// docs/wiki/pages/syntheses/agent-gate-adapters.md.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HookFormat {
    /// Claude Code's `--settings <json or file>` with HTTP hooks (`gate::claude_settings`).
    ClaudeSettings,
    /// Qwen Code: a system settings file named by `QWEN_CODE_SYSTEM_SETTINGS_PATH`, HTTP hooks in
    /// Claude Code's shape.
    QwenSystemSettings,
    /// Gemini CLI: `.gemini/settings.json` in the session's worktree with a `BeforeTool` command
    /// hook running `hangar gate-hook`, and folder trust for a repository the person trusts.
    GeminiProjectSettings,
    /// Copilot CLI: `--plugin-dir <folder>` with a plugin whose `preToolUse` hook runs
    /// `hangar gate-hook` as a program.
    CopilotPlugin,
    /// Codex CLI: `--dangerously-bypass-hook-trust -c hooks.PreToolUse=[…]` running
    /// `hangar gate-hook` through cmd.exe or the shell.
    CodexConfigFlags,
    /// Pi: `-e <file>` with an in-process extension whose `tool_call` handler asks the endpoint.
    PiExtension,
    /// Oh My Pi: the same extension with `-e <file>`, and a `--config` overlay that gives it
    /// time to wait.
    OmpExtension,
    /// OpenCode: `OPENCODE_CONFIG_CONTENT` naming an in-process plugin file with a
    /// `tool.execute.before` hook.
    OpencodePlugin,
    /// Droid: `--settings <file>` with a `PreToolUse` command hook running `hangar gate-hook`.
    DroidSettings,
    /// Cursor CLI: `--plugin-dir <folder>` with a local plugin whose `preToolUse` hook runs
    /// `hangar gate-hook` through the hook shell.
    CursorPlugin,
    /// Mistral Vibe: `--add-dir <folder>` whose `.vibe/hooks.toml` runs `hangar gate-hook`.
    VibeHooks,
    /// Crush: a plugin script in the session's worktree with a `PreToolUse` hook.
    CrushPlugin,
    /// Antigravity CLI: `--add-dir <folder>` whose `.agents/hooks.json` runs `hangar gate-hook`.
    AntigravityHooks,
    /// Kode's `--plugin-dir` with a session folder.
    KodePlugin,
    /// A Goose project plugin in the session's worktree.
    GoosePlugin,
    /// An OpenClaw configuration overlay that loads Hangar's plugin.
    OpenclawPlugin,
    /// A Cline project hook in the session's worktree.
    ClineHook,
    /// Kimi Code: the entry the person switches on in its own `config.toml` (`kimi_hook.rs`).
    KimiUserConfig,
}

impl HookFormat {
    /// The hooks sit in the person's own configuration, written only while they switch it on,
    /// instead of being given to one session.
    pub fn needs_user_entry(self) -> bool {
        matches!(self, HookFormat::KimiUserConfig)
    }

    /// The hooks reach a session: per session, or through the switched entry.
    fn reachable(self, per_session: bool) -> bool {
        per_session || self.needs_user_entry()
    }

    /// The start arguments or the profile's environment already carry the program's own
    /// configuration where Hangar would put its hooks. Hangar's would replace it or be a second
    /// one, and how the program combines both is not measured, so such a start goes without the
    /// gate instead of risking the user's settings or a silently missing hook. Copilot plugin
    /// folders and Pi extensions add up; of Codex's config overrides only one of `hooks` or
    /// `hooks.PreToolUse` conflicts, as it sets the key Hangar's layer sets. `env` is the
    /// profile's plain environment, `secret_env` the names of its keychain variables; both reach
    /// the program.
    pub fn conflicts_with(
        self,
        args: &[String],
        env: &BTreeMap<String, String>,
        secret_env: &[String],
    ) -> bool {
        // Windows compares variable names without case.
        let has_env = |name: &str| {
            env.keys()
                .chain(secret_env)
                .any(|key| key == name || (cfg!(windows) && key.eq_ignore_ascii_case(name)))
        };
        match self {
            HookFormat::ClaudeSettings => args
                .iter()
                .any(|arg| arg == "--settings" || arg.starts_with("--settings=")),
            // `--safe-mode` switches hooks off, `--bare` skips the settings Hangar passes, and a
            // sandbox cannot run them.
            HookFormat::QwenSystemSettings => {
                has_env(crate::hook_recipes::QWEN_SETTINGS_ENV)
                    || has_flag(args, &["--safe-mode", "--bare", "--sandbox", "-s"])
            }
            // With `--skip-trust` the project's hooks never run, without a word (measured with
            // 0.74.1); in a sandbox the helper is not there.
            HookFormat::GeminiProjectSettings => {
                has_env("GEMINI_SANDBOX") || has_flag(args, &["--skip-trust", "--sandbox", "-s"])
            }
            // A later `-c hooks=...` or `-c hooks.PreToolUse=...` sets the key of Hangar's layer
            // and would replace it while the session shows the gate as active.
            HookFormat::CodexConfigFlags => codex_overrides(args).any(|value| {
                config_key(value).is_some_and(|key| {
                    key == "hooks"
                        || key == "hooks.PreToolUse"
                        || key.starts_with("hooks.PreToolUse.")
                })
            }),
            // Extensions add up: Pi loads every `-e`, also with `--no-extensions`; Copilot and
            // Cursor take `--plugin-dir` more than once.
            HookFormat::CopilotPlugin | HookFormat::CursorPlugin | HookFormat::PiExtension => false,
            // Oh My Pi refuses `--trusted-extension` together with `-e`.
            HookFormat::OmpExtension => args.iter().any(|arg| {
                arg == crate::hook_recipes::OMP_TRUSTED_FLAG
                    || arg.starts_with("--trusted-extension=")
            }),
            // Hangar's plugin travels in OPENCODE_CONFIG_CONTENT, which would replace the
            // profile's own. OpenCode 2.x with `--server` talks to a server that never sees the
            // session's environment, so the plugin would not load.
            HookFormat::OpencodePlugin => {
                has_env(crate::hook_recipes::OPENCODE_CONFIG_CONTENT_ENV)
                    || args.iter().any(|arg| {
                        arg == crate::hook_recipes::OPENCODE_SERVER_FLAG
                            || arg.starts_with("--server=")
                    })
            }
            HookFormat::DroidSettings => args
                .iter()
                .any(|arg| arg == "--settings" || arg.starts_with("--settings=")),
            HookFormat::VibeHooks => false,
            // `--clean` reads no plugins, `--cwd` another project's, `--host` another process.
            HookFormat::CrushPlugin => has_flag(args, &["--clean", "--cwd", "-c", "--host", "-H"]),
            HookFormat::AntigravityHooks => has_flag(args, &["--server"]),
            // `--cwd` works in another project than the one Hangar watches.
            HookFormat::KodePlugin => has_flag(args, &["--cwd"]),
            HookFormat::GoosePlugin => false,
            // A keychain variable naming another home folder cannot be read for the check.
            // Its worktree and environment options work somewhere Hangar does not watch.
            HookFormat::KimiUserConfig => {
                secret_env
                    .iter()
                    .any(|key| key.eq_ignore_ascii_case(crate::kimi_hook::HOME_ENV))
                    || has_flag(
                        args,
                        &["--worktree", "--environment", "--environment-cwd"],
                    )
                    // Also `-wname` and `-w` inside a group (`-cw`, `-yw`).
                    || args.iter().any(|arg| {
                        arg.strip_prefix('-')
                            .is_some_and(|group| !group.starts_with('-') && group.contains('w'))
                    })
            }
            // Without the local mode the agent runs in a gateway that never sees the session's
            // variables; a profile or dev state has a configuration of its own.
            HookFormat::OpenclawPlugin => {
                !args
                    .iter()
                    .any(|arg| matches!(arg.as_str(), "--local" | "chat" | "terminal"))
                    || has_flag(args, &["--profile", "--dev", "--container"])
            }
            // Another folder or configuration, or a background process that runs the hooks
            // without the session's variables.
            HookFormat::ClineHook => has_flag(
                args,
                &["--cwd", "-c", "--config", "--data-dir", "--zen", "--acp"],
            ),
        }
    }
}

/// Whether `args` hold one of `flags`, also written as `flag=value`.
fn has_flag(args: &[String], flags: &[&str]) -> bool {
    args.iter().any(|arg| {
        flags.iter().any(|flag| {
            arg.strip_prefix(flag)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('='))
        })
    })
}

/// The values of Codex's `-c <key=value>`, `--config <key=value>` and `--config=<key=value>`.
pub(crate) fn codex_overrides(args: &[String]) -> impl Iterator<Item = &str> {
    args.iter().enumerate().filter_map(|(index, arg)| {
        if arg == "-c" || arg == "--config" {
            args.get(index + 1).map(String::as_str)
        } else {
            arg.strip_prefix("--config=")
        }
    })
}

/// The dotted key of a `key=value` override, without surrounding blanks.
pub(crate) fn config_key(value: &str) -> Option<&str> {
    value.split_once('=').map(|(key, _)| key.trim())
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct CatalogFile {
    #[serde(default, rename = "agent")]
    agents: Vec<CatalogAgent>,
    /// Only the built-in catalog needs them; [`builtin_start_prompts`] reads them.
    #[serde(default)]
    start_prompts: Option<StartPrompts>,
}

#[derive(Debug, thiserror::Error)]
pub enum CatalogError {
    #[error("Invalid agent catalog: {0}")]
    Parse(#[from] toml::de::Error),
    #[error("Catalog ID '{0}' appears more than once")]
    DuplicateId(String),
    #[error("Catalog entry '{agent}': {problem}")]
    Invalid {
        agent: String,
        problem: &'static str,
    },
}

pub fn parse(source: &str) -> Result<Vec<CatalogAgent>, CatalogError> {
    let file: CatalogFile = toml::from_str(source)?;
    let mut seen = HashSet::new();
    for agent in &file.agents {
        let invalid = |problem| CatalogError::Invalid {
            agent: if agent.id.is_empty() {
                agent.name.clone()
            } else {
                agent.id.clone()
            },
            problem,
        };
        if agent.id.trim().is_empty() || agent.id.chars().any(char::is_whitespace) {
            return Err(invalid("id must not be empty or contain whitespace"));
        }
        if agent.name.trim().is_empty() {
            return Err(invalid("name must not be empty"));
        }
        if agent.commands.is_empty() {
            return Err(invalid("commands needs at least one command"));
        }
        // Plain PATH names: a path in the catalog would never be right on every platform.
        if agent
            .commands
            .iter()
            .any(|c| c.trim().is_empty() || c.contains('/') || c.contains('\\'))
        {
            return Err(invalid(
                "commands may only contain non-empty program names without a path",
            ));
        }
        if !seen.insert(agent.id.as_str()) {
            return Err(CatalogError::DuplicateId(agent.id.clone()));
        }
        let update_fields = [
            agent.latest.as_ref().map(Latest::validate),
            agent.packages.as_ref().map(Packages::validate),
            agent.self_update.as_ref().map(SelfUpdate::validate),
        ];
        if let Some(Err(problem)) = update_fields.into_iter().flatten().find(Result::is_err) {
            return Err(invalid(problem));
        }
        if let Some(Err(problem)) = agent
            .npm_variants
            .iter()
            .map(NpmVariant::validate)
            .find(Result::is_err)
        {
            return Err(invalid(problem));
        }
        if let Err(problem) = crate::profile::check_id_args(
            agent.session_id_args.as_deref(),
            agent.resume_id_args.as_deref(),
        ) {
            return Err(invalid(problem));
        }
        if let Some(Err(problem)) = agent.note_chat.as_ref().map(|c| c.validate(&agent.id)) {
            return Err(invalid(problem));
        }
        if let Err(problem) = crate::agent_commands::check(&agent.agent_commands) {
            return Err(invalid(problem));
        }
        if let Err(problem) = crate::instructions::check_args(
            agent.instruction_args.as_deref(),
            agent.prompt_args.as_deref(),
        ) {
            return Err(invalid(problem));
        }
        if let Err(problem) = crate::instructions::check_agent_args(agent.agent_args.as_deref()) {
            return Err(invalid(problem));
        }
        if let Some(Err(problem)) = agent.skill_dirs.as_ref().map(SkillDirs::validate) {
            return Err(invalid(problem));
        }
        if let Err(problem) = crate::start_model::check(
            crate::start_model::ModelFields {
                models: agent.models.as_deref(),
                model_args: agent.model_args.as_deref(),
                effort_args: agent.effort_args.as_deref(),
                local: agent.local.as_ref(),
                remote: agent.remote.as_ref(),
            },
            true,
        ) {
            return Err(invalid(problem));
        }
        if let Err(problem) = crate::model_sources::check(
            &agent.model_sources_not,
            agent.local.as_ref(),
            agent.remote.as_ref(),
        ) {
            return Err(invalid(problem));
        }
    }
    Ok(file.agents)
}

/// The embedded catalog. A test makes sure it is valid.
pub fn builtin() -> Result<Vec<CatalogAgent>, CatalogError> {
    parse(BUILTIN)
}

#[derive(Debug, thiserror::Error)]
pub enum StartPromptsError {
    #[error("Invalid agent catalog: {0}")]
    Parse(#[from] toml::de::Error),
    #[error("The agent catalog has no [start_prompts]")]
    Missing,
    #[error("A start prompt must not be empty or hold a character cmd.exe interprets")]
    Invalid,
}

/// The texts of the first prompts ([`crate::instructions::StartPrompt`]) from `[start_prompts]`.
/// They must not be empty and must pass a cmd.exe launcher unchanged ([`crate::batch`]): no line
/// breaks, quotes or `% ! & | < > ^`, so npm's `claude.cmd` gets them as well.
pub fn parse_start_prompts(source: &str) -> Result<StartPrompts, StartPromptsError> {
    let file: CatalogFile = toml::from_str(source)?;
    let prompts = file.start_prompts.ok_or(StartPromptsError::Missing)?;
    for text in prompts.all() {
        if text.trim().is_empty() || !crate::batch::argument_ok(text) {
            return Err(StartPromptsError::Invalid);
        }
    }
    Ok(prompts)
}

/// [`parse_start_prompts`] of the embedded catalog. A test makes sure it is valid.
pub fn builtin_start_prompts() -> Result<StartPrompts, StartPromptsError> {
    parse_start_prompts(BUILTIN)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    User,
    Catalog,
}

/// A startable entry of the "New session" list, from a user profile or the catalog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Agent {
    /// For catalog entries `command` is the first candidate; the first one found is started.
    pub profile: Profile,
    pub source: Source,
    /// Program names in search order; for user profiles only `profile.command`.
    pub candidates: Vec<String>,
    pub homepage: Option<String>,
    pub install_hint: Option<String>,
    /// Option that hands the working folder to the program as an argument, followed by the
    /// folder (`wsl.exe --cd <folder>`); `None` for programs that simply start in it.
    pub cwd_flag: Option<&'static str>,
    /// From the catalog; a user profile inherits them only when it starts the same program.
    pub capabilities: Capabilities,
    /// From the catalog ([`CatalogAgent::job_breakaway`]), inherited like `capabilities`.
    pub job_breakaway: bool,
    /// From the catalog, inherited like `capabilities`.
    pub prompting: Prompting,
    /// From the catalog; a user profile inherits them along with `latest` (see [`merge`]).
    /// [`crate::updates::enrich`] applies the one that fits the resolved program.
    pub npm_variants: Vec<NpmVariant>,
    /// From the catalog, inherited like `capabilities`; `None` for a program the catalog does not
    /// know, which the Settings table leaves out.
    pub source_nots: Option<SourceNots>,
}

impl Agent {
    pub fn from_user(mut profile: Profile) -> Self {
        // Existing profiles.toml files do not know `latest` yet; known shells get the source
        // anyway (see updates::builtin_for_command).
        if profile.latest.is_none() {
            if let Some((latest, packages)) = builtin_for_command(&profile.command) {
                profile.latest = Some(latest);
                profile.packages.get_or_insert(packages);
            }
        }
        Self {
            candidates: vec![profile.command.clone()],
            profile,
            source: Source::User,
            homepage: None,
            install_hint: None,
            cwd_flag: None,
            capabilities: Capabilities::default(),
            job_breakaway: false,
            prompting: Prompting::default(),
            npm_variants: Vec::new(),
            source_nots: None,
        }
    }

    pub fn from_catalog(agent: CatalogAgent) -> Self {
        let install_hint = if cfg!(windows) {
            agent.install_windows
        } else {
            agent.install_unix
        };
        // `parse` guarantees at least one command; the fallback only keeps the types honest.
        let command = agent.commands.first().cloned().unwrap_or_default();
        Self {
            profile: Profile {
                id: agent.id,
                name: agent.name,
                command,
                args: agent.args,
                cwd: None,
                env: Default::default(),
                secret_env: Vec::new(),
                icon: agent.icon,
                version_args: agent.version_args,
                resume_args: agent.resume_args,
                session_id_args: agent.session_id_args,
                resume_id_args: agent.resume_id_args,
                sub_agents: agent.sub_agents,
                latest: agent.latest,
                update_hint: agent.update_hint,
                packages: agent.packages,
                self_update: agent.self_update,
                agent_commands: agent.agent_commands,
                models: agent.models,
                model_args: agent.model_args,
                effort_args: agent.effort_args,
                local: agent.local,
                remote: agent.remote,
            },
            source: Source::Catalog,
            candidates: agent.commands,
            homepage: agent.homepage,
            install_hint,
            cwd_flag: None,
            capabilities: agent.capabilities,
            job_breakaway: agent.job_breakaway,
            prompting: Prompting {
                instruction_args: agent.instruction_args,
                prompt_args: agent.prompt_args,
                agent_args: agent.agent_args,
                agent_program: agent.agent_program,
                skill_dirs: agent.skill_dirs,
                skill_switch: agent.skill_switch,
            },
            npm_variants: agent.npm_variants,
            source_nots: Some(agent.model_sources_not),
        }
    }

    pub fn id(&self) -> &str {
        &self.profile.id
    }

    /// First candidate that is found as a program, along with its resolved path. For catalog
    /// entries a launcher of another program (the VS Code `copilot` shim) does not count; the
    /// search goes on behind it.
    pub fn resolve(&self, path: Option<&OsStr>, pathext: Option<&OsStr>) -> Option<Resolved<'_>> {
        self.candidates.iter().find_map(|command| {
            let program = if self.source == Source::Catalog {
                resolve_all(command, path, pathext)
                    .into_iter()
                    .find(|program| !is_foreign_launcher(program))
            } else {
                resolve_program(command, path, pathext)
            };
            program.map(|program| Resolved { command, program })
        })
    }

    /// The argv that installs the program here: the catalog's install command when Hangar may
    /// run it ([`crate::install_run`]) and its tools are on the PATH.
    pub fn install_command(
        &self,
        path: Option<&OsStr>,
        pathext: Option<&OsStr>,
    ) -> Option<Vec<String>> {
        let argv = crate::install_run::install_argv(self.install_hint.as_deref()?, cfg!(windows))?;
        crate::install_run::tools_found(&argv, path, pathext).then_some(argv)
    }

    /// Text for the "not found" message.
    pub fn command_label(&self) -> String {
        self.candidates.join(" | ")
    }

    /// What the frontend sees. Of `env` only the names: values may contain secrets, the edit
    /// form fetches them separately (`profile_env`). Of `secret_env` only the names, as in the file.
    pub fn view(&self, path: Option<&OsStr>, pathext: Option<&OsStr>) -> ProfileView {
        let resolved = self.resolve(path, pathext);
        ProfileView {
            id: self.profile.id.clone(),
            name: self.profile.name.clone(),
            command: resolved
                .as_ref()
                .map_or(&self.profile.command, |r| r.command)
                .clone(),
            args: self.profile.args.clone(),
            resume_args: self.profile.resume_args().map(<[String]>::to_vec),
            cwd: self.profile.cwd.clone(),
            icon: self.profile.icon.clone(),
            source: self.source,
            installed: resolved.is_some(),
            homepage: self.homepage.clone(),
            install_hint: self.install_hint.clone(),
            installable: resolved.is_none() && self.install_command(path, pathext).is_some(),
            editable: self.source == Source::User,
            env: self.profile.env.keys().cloned().collect(),
            secret_env: self.profile.secret_env.clone(),
            team_capable: self.capabilities.gate(),
            context_inject: self.capabilities.gate() && self.capabilities.context_inject,
            team_block: None,
            instructions: crate::instructions::reach(
                self.prompting.instruction_args.as_deref(),
                resolved.as_ref().map(|r| r.program.as_path()),
            ),
            agent_commands: self.profile.agent_commands.clone(),
            takes_agent: self.prompting.agent_args.is_some(),
            skill_agent: self.prompting.prompt_args.is_some()
                && self.prompting.skill_dirs.is_some(),
            agent_program: self.prompting.agent_program,
            sub_agents: self.profile.sub_agents.is_some(),
            models: self.profile.model_spec().menu(),
            local_sources: self
                .profile
                .local
                .as_ref()
                .map(LocalSpecs::servers)
                .unwrap_or_default(),
            local_default_only: self
                .profile
                .local
                .as_ref()
                .map(LocalSpecs::default_only)
                .unwrap_or_default(),
            local_keyless: self
                .profile
                .local
                .as_ref()
                .map(LocalSpecs::keyless)
                .unwrap_or_default(),
            local_note: self.profile.local.as_ref().and_then(LocalSpecs::note),
            remote_note: self.profile.remote.as_ref().and_then(RemoteSpecs::note),
            remote_sources: self
                .profile
                .remote
                .as_ref()
                .map(RemoteSpecs::providers)
                .unwrap_or_default(),
            remote_efforts: self.profile.model_spec().cloud_efforts(),
            model_support: self.source_nots.map(|nots| {
                nots.support(self.profile.local.as_ref(), self.profile.remote.as_ref())
            }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resolved<'a> {
    /// The candidate that was found, such as `claude`.
    pub command: &'a String,
    /// Full path to the program, such as `C:\...\claude.exe`.
    pub program: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileView {
    pub id: String,
    pub name: String,
    /// The command used to start: the candidate found, otherwise the first one.
    pub command: String,
    pub args: Vec<String>,
    /// Arguments that `create_session(resume: true)` starts with; `null` = resuming is not
    /// possible, so a resume starts normally as well.
    pub resume_args: Option<Vec<String>>,
    pub cwd: Option<PathBuf>,
    pub icon: Option<String>,
    pub source: Source,
    pub installed: bool,
    pub homepage: Option<String>,
    pub install_hint: Option<String>,
    /// Hangar can run the install command itself, in a visible session of its own (ADR 0045):
    /// the program is missing, the platform's command is one the install module accepts and
    /// the tools it needs are on the PATH. Otherwise the window offers copying `install_hint`.
    pub installable: bool,
    /// A profile from profiles.toml, which Settings can change and delete. Catalog entries and
    /// WSL distributions are not; saving one under its id creates a user profile that replaces it.
    pub editable: bool,
    /// Names of the plain environment variables, never their values.
    pub env: Vec<String>,
    /// Names of the variables whose values are kept in the OS keychain.
    pub secret_env: Vec<String>,
    /// Can run as a team session: the agent gate can be installed for it
    /// ([`Capabilities::gate`]).
    pub team_capable: bool,
    /// A team session of the program gets the team's facts as context through its prompt hook
    /// ([`Capabilities::context_inject`]): reservations, files and decisions reach it unasked.
    pub context_inject: bool,
    /// Why it cannot run as a team session on this machine (or, for `FixedFolder`, only in its
    /// own folder); `None` when it can. Set by the manager, which knows version and settings.
    pub team_block: Option<TeamBlock>,
    /// Whether `HANGAR.md` reaches the program as it is found on this machine.
    pub instructions: crate::instructions::InstructionsReach,
    /// Commands the session menu offers for running sessions of the program, catalog first.
    pub agent_commands: Vec<crate::agent_commands::AgentCommand>,
    /// The program can start as a sub-agent definition ([`Prompting::agent_args`]).
    pub takes_agent: bool,
    /// The program can be started with a skill task (a first prompt and a skills folder, ADR
    /// 0039): the skills area offers it for "with agent".
    pub skill_agent: bool,
    /// Whose sub-agent definitions the program reads ([`Prompting::agent_program`]).
    pub agent_program: Option<crate::agent_models::DefProgram>,
    /// The program keeps sub-agent transcripts Hangar can show ([`Profile::sub_agents`]), so a
    /// session of it without sub-agents lacks them only for now (a missing conversation id),
    /// while a session of any other program never has any (ADR 0044).
    pub sub_agents: bool,
    /// The vendor's models a start can pick (ADR 0022), in menu order; empty when none.
    pub models: Vec<ModelOption>,
    /// The local LLM servers the program can run against, in menu order.
    pub local_sources: Vec<LocalServer>,
    /// Of [`Self::local_sources`], the servers the program reaches only at their default address
    /// ([`LocalSpecs::default_only`]); the window leaves them out while Settings name another.
    pub local_default_only: Vec<LocalServer>,
    /// Of [`Self::local_sources`], the servers the program runs against without passing a key
    /// ([`LocalSpecs::keyless`]); the window leaves them out while that server answers only with
    /// its key.
    pub local_keyless: Vec<LocalServer>,
    /// A limit of the program's local starts the start menu states ([`LocalSpecs::note`]).
    pub local_note: Option<LocalNote>,
    /// What the start menu says about the program's cloud models ([`RemoteNote`]).
    pub remote_note: Option<RemoteNote>,
    /// The cloud providers the program can run against (ADR 0038), in menu order. The window
    /// offers one only while its key is stored.
    pub remote_sources: Vec<CloudProvider>,
    /// The reasoning efforts a cloud model that takes reasoning can start with (ADR 0038); empty
    /// when the program has no `effort_args`.
    pub remote_efforts: Vec<String>,
    /// Which of OpenRouter, Ollama and LM Studio the program can use, with the reason when it
    /// cannot ([`crate::model_sources`]); `null` for a program the catalog does not know.
    pub model_support: Option<ModelSupport>,
}

/// User profiles in file order, followed by the catalog agents and then the detected WSL
/// distributions ([`crate::wsl`]), each without a user profile of the same id.
///
/// A user profile with a catalog ID determines name, command, arguments and position. Homepage and
/// install command still come from the catalog: existing users whose profiles.toml still holds the
/// old default agents would otherwise never see how to install a missing agent.
///
/// Such a profile also takes `resume_args` from the catalog, but only if it has none of its own
/// and starts the same program (`command` is one of the catalog commands). The options
/// belong to the program; a profile with its own wrapper would otherwise get foreign arguments.
pub fn merge(user: Vec<Profile>, catalog: Vec<CatalogAgent>) -> Vec<Agent> {
    merge_all(user, catalog, Vec::new())
}

/// [`merge`] plus terminals found on this machine (WSL), which behave like catalog entries.
pub fn merge_all(user: Vec<Profile>, catalog: Vec<CatalogAgent>, found: Vec<Agent>) -> Vec<Agent> {
    // Ids are compared without case, as the keychain compares them: a hand-written `Claude`
    // replaces the catalog's `claude` instead of sharing its secrets as a second entry.
    let fold = crate::profile::fold_id;
    let taken: HashSet<String> = user
        .iter()
        .map(|p| fold(&p.id))
        .chain(catalog.iter().map(|a| fold(&a.id)))
        .collect();
    let found: Vec<Agent> = found
        .into_iter()
        .filter(|agent| !taken.contains(&fold(agent.id())))
        .collect();
    let taken: HashSet<String> = user.iter().map(|p| fold(&p.id)).collect();
    let metadata: std::collections::HashMap<String, Agent> = catalog
        .iter()
        .filter(|a| taken.contains(&fold(&a.id)))
        .map(|a| (fold(&a.id), Agent::from_catalog(a.clone())))
        .collect();
    user.into_iter()
        .map(|profile| {
            let mut agent = Agent::from_user(profile);
            if let Some(from_catalog) = metadata.get(&fold(agent.id())) {
                agent.homepage.clone_from(&from_catalog.homepage);
                agent.install_hint.clone_from(&from_catalog.install_hint);
                let same_program = from_catalog.candidates.contains(&agent.profile.command);
                if same_program {
                    inherit_session_options(&mut agent.profile, &from_catalog.profile);
                    // The hooks belong to the program, like its session options.
                    agent.capabilities = from_catalog.capabilities;
                    agent.job_breakaway = from_catalog.job_breakaway;
                    agent.source_nots = from_catalog.source_nots;
                    // So do its commands; the profile's own come after them.
                    agent.profile.agent_commands = crate::agent_commands::merge(
                        &from_catalog.profile.agent_commands,
                        &agent.profile.agent_commands,
                    );
                    agent.prompting.clone_from(&from_catalog.prompting);
                    inherit_model_options(&mut agent.profile, &from_catalog.profile);
                }
                // Same program, same packages and self-updater.
                if same_program {
                    if agent.profile.packages.is_none() {
                        agent
                            .profile
                            .packages
                            .clone_from(&from_catalog.profile.packages);
                    }
                    if agent.profile.self_update.is_none() {
                        agent
                            .profile
                            .self_update
                            .clone_from(&from_catalog.profile.self_update);
                    }
                }
                // Same program, same version source; the update command belongs with it.
                if agent.profile.latest.is_none() && same_program {
                    agent
                        .profile
                        .latest
                        .clone_from(&from_catalog.profile.latest);
                    // The variants replace that source, so they come only with it.
                    agent.npm_variants.clone_from(&from_catalog.npm_variants);
                    if agent.profile.update_hint.is_none() {
                        agent
                            .profile
                            .update_hint
                            .clone_from(&from_catalog.profile.update_hint);
                    }
                }
            }
            agent
        })
        .chain(
            catalog
                .into_iter()
                .filter(|a| !taken.contains(&fold(&a.id)))
                .map(Agent::from_catalog),
        )
        .chain(found)
        .collect()
}

/// Options in a profile's own `args` that already pick a conversation; the catalog's id
/// options must not be added to them (claude refuses `--session-id` with `--resume` or
/// `--continue` unless `--fork-session` is given).
const CONVERSATION_OPTIONS: &[&str] = &["--session-id", "--resume", "--continue", "-c", "-r"];

fn picks_conversation(args: &[String]) -> bool {
    args.iter().any(|arg| {
        CONVERSATION_OPTIONS.iter().any(|option| {
            arg == option || arg.strip_prefix(option).is_some_and(|r| r.starts_with('='))
        })
    })
}

/// Resume, conversation id and sub-agent options belong to the program, so a user profile that
/// starts the catalog's program takes each one it does not set itself. `session_id_args = []`
/// in the profile turns the conversation ids off.
fn inherit_session_options(profile: &mut Profile, catalog: &Profile) {
    if profile.resume_args.is_none() {
        profile.resume_args.clone_from(&catalog.resume_args);
    }
    let own_choice = picks_conversation(&profile.args);
    if profile.session_id_args.is_none() && !own_choice {
        profile.session_id_args.clone_from(&catalog.session_id_args);
    }
    if profile.resume_id_args.is_none() && !own_choice {
        profile.resume_id_args.clone_from(&catalog.resume_id_args);
    }
    if profile.sub_agents.is_none() {
        profile.sub_agents = catalog.sub_agents;
    }
}

/// The model fields belong to the program too: a profile that starts the catalog's program takes
/// each one it does not set itself, and its own value replaces the catalog's (ADR 0022).
fn inherit_model_options(profile: &mut Profile, catalog: &Profile) {
    if profile.models.is_none() {
        profile.models.clone_from(&catalog.models);
    }
    if profile.model_args.is_none() {
        profile.model_args.clone_from(&catalog.model_args);
    }
    if profile.effort_args.is_none() {
        profile.effort_args.clone_from(&catalog.effort_args);
    }
    if profile.local.is_none() {
        profile.local.clone_from(&catalog.local);
    }
    if profile.remote.is_none() {
        profile.remote.clone_from(&catalog.remote);
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;

    use super::*;

    fn user(id: &str, command: &str) -> Profile {
        Profile {
            id: id.into(),
            name: format!("User {id}"),
            command: command.into(),
            args: vec!["--own".into()],
            cwd: None,
            env: [("TOKEN".to_owned(), "secret".to_owned())].into(),
            secret_env: Vec::new(),
            icon: None,
            version_args: None,
            resume_args: None,
            session_id_args: None,
            resume_id_args: None,
            sub_agents: None,
            latest: None,
            update_hint: None,
            packages: None,
            self_update: None,
            agent_commands: Vec::new(),
            models: None,
            model_args: None,
            effort_args: None,
            local: None,
            remote: None,
        }
    }

    fn catalog(id: &str, commands: &[&str]) -> CatalogAgent {
        CatalogAgent {
            id: id.into(),
            name: format!("Catalog {id}"),
            commands: commands.iter().map(|c| (*c).to_owned()).collect(),
            args: Vec::new(),
            icon: Some("K".into()),
            homepage: Some(format!("https://example.org/{id}")),
            install_windows: Some(format!("win-install {id}")),
            install_unix: Some(format!("unix-install {id}")),
            version_args: None,
            resume_args: Some(vec!["--continue".into()]),
            session_id_args: None,
            resume_id_args: None,
            sub_agents: None,
            latest: None,
            npm_variants: Vec::new(),
            update_hint: None,
            packages: None,
            self_update: None,
            capabilities: Capabilities::default(),
            instruction_args: None,
            prompt_args: None,
            agent_args: None,
            agent_program: None,
            skill_dirs: None,
            skill_switch: None,
            job_breakaway: false,
            agent_commands: Vec::new(),
            models: None,
            model_args: None,
            effort_args: None,
            local: None,
            remote: None,
            model_sources_not: SourceNots::default(),
            note_chat: None,
        }
    }

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn resume_args_in_builtin_catalog() {
        let agents = builtin().unwrap();
        let resume = |id: &str| {
            agents
                .iter()
                .find(|a| a.id == id)
                .unwrap_or_else(|| panic!("{id} missing"))
                .resume_args
                .clone()
        };
        // Evidence: docs/wiki/pages/agents/resume.md
        let expected: &[(&str, &[&str])] = &[
            ("claude", &["--continue"]),
            ("codex", &["resume", "--last"]),
            ("gemini", &["--resume"]),
            ("antigravity", &["--continue"]),
            ("copilot", &["--continue"]),
            ("cursor", &["--continue"]),
            ("kimi", &["--continue"]),
            ("kiro", &["chat", "--resume"]),
            ("opencode", &["--continue"]),
            ("goose", &["session", "--resume"]),
            ("pi", &["--continue"]),
            ("vibe", &["--continue"]),
            ("droid", &["--resume"]),
            ("aider", &["--restore-chat-history"]),
        ];
        for (id, args) in expected {
            assert_eq!(resume(id), Some(strings(args)), "{id}");
        }
        for id in ["qwen", "omp", "forge", "kode", "amp", "crush", "cline"] {
            assert_eq!(resume(id), None, "{id} has no evidence");
        }
        // A subcommand in args must come first again in resume_args, because they replace args.
        for agent in &agents {
            if let (Some(first), Some(resume)) = (agent.args.first(), &agent.resume_args) {
                assert_eq!(resume.first(), Some(first), "{}", agent.id);
            }
        }
    }

    #[test]
    fn agent_commands_in_builtin_catalog() {
        use crate::agent_commands::LabelKey;
        let agents = builtin().unwrap();
        let texts = |id: &str| -> Vec<String> {
            agents
                .iter()
                .find(|a| a.id == id)
                .unwrap_or_else(|| panic!("{id} missing"))
                .agent_commands
                .iter()
                .map(|c| c.text.clone())
                .collect()
        };
        // Evidence: docs/wiki/pages/sources/agent-commands-measurement.md and
        // docs/wiki/pages/sources/agent-commands-extended-measurement.md
        assert_eq!(
            texts("claude"),
            [
                "/compact", "/model", "/doctor", "/login", "/context", "/usage", "/rewind",
                "/resume", "/exit", "/clear"
            ]
        );
        assert_eq!(
            texts("codex"),
            [
                "/compact",
                "/status",
                "/model",
                "/plan",
                "/diff",
                "/review",
                "/permissions",
                "/mcp",
                "/init",
                "/resume",
                "/new"
            ]
        );
        assert_eq!(texts("gemini"), ["/compress", "/stats", "/model", "/clear"]);
        for agent in &agents {
            let compact = agent
                .agent_commands
                .iter()
                .filter(|c| c.label_key == Some(LabelKey::Compact))
                .count();
            assert!(compact <= 1, "{} has {compact} compact commands", agent.id);
            // The built-in list fits the session menu in the smallest window without scrolling.
            assert!(
                agent.agent_commands.len() <= 12,
                "{} menu too long",
                agent.id
            );
            if !["claude", "codex", "gemini"].contains(&agent.id.as_str()) {
                assert!(
                    agent.agent_commands.is_empty(),
                    "{} has no evidence",
                    agent.id
                );
            }
            // Commands that start over or end the program at once ask first; /resume and /rewind
            // open the program's own chooser, which can be left without a change.
            for command in &agent.agent_commands {
                let starts_over = matches!(
                    command.label_key,
                    Some(LabelKey::Clear | LabelKey::New | LabelKey::Exit)
                );
                assert_eq!(
                    command.confirm, starts_over,
                    "{} {}",
                    agent.id, command.text
                );
                assert!(command.submit, "{} {}", agent.id, command.text);
            }
        }
    }

    #[test]
    fn agent_commands_belong_to_the_program() {
        let agents = builtin().unwrap();
        let own = crate::agent_commands::AgentCommand {
            label_key: None,
            label: Some("Review".into()),
            text: "/review".into(),
            submit: true,
            confirm: false,
        };
        let mut same = user("claude", "claude");
        same.agent_commands = vec![own.clone()];
        let mut wrapper = user("claude", "my-claude");
        wrapper.agent_commands = vec![own.clone()];
        let texts = |agent: &Agent| -> Vec<String> {
            agent
                .view(None, None)
                .agent_commands
                .into_iter()
                .map(|c| c.text)
                .collect()
        };
        let merged = merge(vec![same], agents.clone());
        assert_eq!(
            texts(&merged[0]),
            [
                "/compact", "/model", "/doctor", "/login", "/context", "/usage", "/rewind",
                "/resume", "/exit", "/clear", "/review"
            ]
        );
        // Another program behind the catalog id keeps only its own commands.
        let merged = merge(vec![wrapper], agents.clone());
        assert_eq!(texts(&merged[0]), ["/review"]);
        // Catalog entries without a user profile show the catalog's; plain profiles none.
        let merged = merge(vec![user("tool", "tool")], agents);
        assert!(texts(&merged[0]).is_empty());
        let codex = merged.iter().find(|a| a.id() == "codex").unwrap();
        assert_eq!(texts(codex)[0], "/compact");
    }

    #[test]
    fn invalid_agent_commands_in_the_catalog_are_refused() {
        let src = "[[agent]]
id='x'
name='X'
commands=['x']
homepage='https://example.org'
                   agent_commands=[{ text='/x' }]
";
        assert!(matches!(
            parse(src),
            Err(CatalogError::Invalid { agent, .. }) if agent == "x"
        ));
    }

    #[test]
    fn latest_in_builtin_catalog() {
        let agents = builtin().unwrap();
        let key = |id: &str| {
            agents
                .iter()
                .find(|a| a.id == id)
                .unwrap_or_else(|| panic!("{id} missing"))
                .latest
                .as_ref()
                .map(|l| l.source().unwrap().cache_key())
        };
        // Evidence: docs/wiki/pages/agents/updates.md
        for (id, expected) in [
            ("claude", "npm:@anthropic-ai/claude-code"),
            ("codex", "npm:@openai/codex"),
            ("gemini", "npm:@google/gemini-cli"),
            ("copilot", "npm:@github/copilot"),
            ("kimi", "npm:@moonshot-ai/kimi-code"),
            ("qwen", "npm:@qwen-code/qwen-code"),
            ("opencode", "github:anomalyco/opencode:v"),
            ("aider", "pypi:aider-chat"),
            ("goose", "github:aaif-goose/goose:v"),
            ("crush", "npm:@charmland/crush"),
            ("pi", "npm:@earendil-works/pi-coding-agent"),
            ("omp", "npm:@oh-my-pi/pi-coding-agent"),
            ("kode", "npm:@shareai-lab/kode"),
            ("cline", "npm:cline"),
            ("vibe", "pypi:mistral-vibe"),
            ("amp", "npm:@sourcegraph/amp"),
        ] {
            assert_eq!(key(id).as_deref(), Some(expected), "{id}");
        }
        for id in ["antigravity", "cursor", "kiro", "droid", "forge"] {
            assert_eq!(key(id), None, "{id} has no documented source");
        }
        let amp = agents.iter().find(|a| a.id == "amp").unwrap();
        assert_eq!(
            amp.latest.as_ref().unwrap().compare,
            crate::updates::Compare::Equal
        );

        // Default profile pwsh, and old profiles.toml files without the field get the same source.
        let windows = crate::profile::parse(include_str!("default_profiles_windows.toml")).unwrap();
        let pwsh = windows.iter().find(|p| p.id == "pwsh").unwrap();
        assert!(pwsh.latest.is_some());
        let old = Agent::from_user(user("pwsh", "pwsh"));
        assert_eq!(old.profile.latest, pwsh.latest);
        assert!(Agent::from_user(user("cmd", "cmd"))
            .profile
            .latest
            .is_none());
        // Old profiles.toml files get the winget package of pwsh as well.
        assert_eq!(
            old.profile.packages.and_then(|p| p.winget).as_deref(),
            Some("Microsoft.PowerShell")
        );
        // A user profile with a catalog ID and the same program inherits the source, the
        // packages and the self-updater.
        let merged = merge(vec![user("claude", "claude")], agents.clone());
        assert!(merged[0].profile.latest.is_some());
        assert!(merged[0].profile.packages.is_some());
        assert!(merged[0].profile.self_update.is_some());
        let merged = merge(vec![user("claude", "my-claude")], agents.clone());
        assert!(merged[0].profile.latest.is_none());

        // OpenCode 2.x from npm `@opencode/cli` has its own source; the default stays the 1.x
        // line (decision of 2026-11-07).
        let opencode = agents.iter().find(|a| a.id == "opencode").unwrap();
        let variants: Vec<(&str, String)> = opencode
            .npm_variants
            .iter()
            .map(|v| (v.npm.as_str(), v.latest.source().unwrap().cache_key()))
            .collect();
        assert_eq!(
            variants,
            [("@opencode/cli", "npm:@opencode/cli".to_owned())]
        );
        let only_opencode = agents
            .iter()
            .all(|a| a.id == "opencode" || a.npm_variants.is_empty());
        assert!(only_opencode);
        // The variants come with the inherited source, never to a profile with a source or a
        // program of its own.
        let merged = merge(vec![user("opencode", "opencode")], agents.clone());
        assert_eq!(merged[0].npm_variants, opencode.npm_variants);
        let merged = merge(vec![user("opencode", "my-opencode")], agents.clone());
        assert!(merged[0].npm_variants.is_empty());
        let mut own = user("opencode", "opencode");
        own.latest = opencode.latest.clone();
        let merged = merge(vec![own], agents);
        assert!(merged[0].npm_variants.is_empty());
    }

    #[test]
    fn npm_variants_are_validated() {
        let entry = |variants: &str| {
            format!("[[agent]]\nid='x'\nname='X'\ncommands=['x']\nnpm_variants = [{variants}]\n")
        };
        assert!(parse(&entry("{ npm = '@x/cli', latest = { npm = '@x/cli' } }")).is_ok());
        for bad in [
            "{ npm = '-x', latest = { npm = 'x' } }",
            "{ npm = 'x', latest = { npm = 'x', pypi = 'x' } }",
            "{ npm = 'x', latest = { npm = 'x', tag_prefix = 'v' } }",
            "{ npm = 'x', latest = { npm = 'x' }, winget = 'X.X' }",
            "{ npm = 'x' }",
        ] {
            assert!(parse(&entry(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn packages_and_self_updaters_in_builtin_catalog() {
        // Evidence: docs/wiki/pages/sources/update-installers.md
        let agents = builtin().unwrap();
        let by_id = |id: &str| {
            agents
                .iter()
                .find(|a| a.id == id)
                .unwrap_or_else(|| panic!("{id} missing"))
        };
        let npm = |id: &str| by_id(id).packages.as_ref().and_then(|p| p.npm.clone());
        let winget = |id: &str| by_id(id).packages.as_ref().and_then(|p| p.winget.clone());
        for (id, package) in [
            ("claude", "@anthropic-ai/claude-code"),
            ("codex", "@openai/codex"),
            ("gemini", "@google/gemini-cli"),
            ("copilot", "@github/copilot"),
            ("kimi", "@moonshot-ai/kimi-code"),
            ("qwen", "@qwen-code/qwen-code"),
            ("opencode", "opencode-ai"),
            ("crush", "@charmland/crush"),
            ("pi", "@earendil-works/pi-coding-agent"),
            ("omp", "@oh-my-pi/pi-coding-agent"),
            ("kode", "@shareai-lab/kode"),
            ("cline", "cline"),
            ("amp", "@sourcegraph/amp"),
        ] {
            assert_eq!(npm(id).as_deref(), Some(package), "{id}");
        }
        // The npm package of OpenCode 2.x replaces `opencode-ai` only for a copy installed from it.
        let variant_packages: Vec<&str> = by_id("opencode")
            .npm_variants
            .iter()
            .map(|v| v.npm.as_str())
            .collect();
        assert_eq!(variant_packages, ["@opencode/cli"]);
        for (id, package) in [
            ("claude", "Anthropic.ClaudeCode"),
            ("codex", "OpenAI.Codex"),
            ("copilot", "GitHub.Copilot"),
            ("kimi", "MoonshotAI.KimiCodeCLI"),
            ("crush", "charmbracelet.crush"),
            ("amp", "Sourcegraph.Amp"),
        ] {
            assert_eq!(winget(id).as_deref(), Some(package), "{id}");
        }
        for id in ["aider", "vibe"] {
            let pypi = by_id(id).packages.as_ref().and_then(|p| p.pypi.clone());
            assert!(pypi.is_some(), "{id}");
        }
        // Look-alikes stay out: Pressly.Goose is a database tool, Google.Antigravity and
        // Anysphere.Cursor are IDEs, npm cursor-agent is not Cursor's.
        for id in ["goose", "antigravity", "cursor", "kiro", "droid", "forge"] {
            assert!(by_id(id).packages.is_none(), "{id}");
        }
        for (id, args) in [
            ("claude", "update"),
            ("codex", "update"),
            ("opencode", "upgrade"),
            ("pi", "update"),
            ("goose", "update"),
        ] {
            let update = by_id(id).self_update.as_ref().unwrap();
            assert_eq!(update.args, [args], "{id}");
            assert!(update.aware, "{id}");
        }
        // Fixed update commands would run the wrong installer for a copy installed another way.
        assert!(agents.iter().all(|a| a.update_hint.is_none()));
        let windows = crate::profile::parse(include_str!("default_profiles_windows.toml")).unwrap();
        let pwsh = windows.iter().find(|p| p.id == "pwsh").unwrap();
        assert_eq!(
            pwsh.packages.as_ref().and_then(|p| p.winget.as_deref()),
            Some("Microsoft.PowerShell")
        );
        assert!(pwsh.update_hint.is_none());
        let bad = "[[agent]]
id='a'
name='A'
commands=['a']
packages={ winget='x y' }
";
        assert!(matches!(parse(bad), Err(CatalogError::Invalid { .. })));
    }

    #[test]
    fn copilot_shim_of_vs_code_does_not_count_as_installed() {
        let dir = TempDir::new("shim");
        let shim_dir = dir
            .0
            .join("Microsoft VS Code")
            .join("bin")
            .join("copilot-shim");
        std::fs::create_dir_all(&shim_dir).unwrap();
        let file = if cfg!(windows) {
            "copilot.exe"
        } else {
            "copilot"
        };
        std::fs::write(shim_dir.join(file), b"").unwrap();
        let real = dir.program("copilot");
        let catalog_entry = Agent::from_catalog(catalog("copilot", &["copilot"]));
        let only_shim = std::env::join_paths([&shim_dir]).unwrap();
        assert_eq!(catalog_entry.resolve(Some(&only_shim), None), None);
        assert!(!catalog_entry.view(Some(&only_shim), None).installed);
        // A real copy later on the PATH is found behind the shim.
        let both = std::env::join_paths([&shim_dir, &dir.0]).unwrap();
        assert_eq!(
            catalog_entry.resolve(Some(&both), None).unwrap().program,
            real
        );
        // A user profile starts what it names.
        let own = Agent::from_user(user("mine", "copilot"));
        assert!(own.resolve(Some(&only_shim), None).is_some());
    }

    #[test]
    fn sub_agent_formats_are_only_the_measured_ones() {
        // Evidence: docs/wiki/pages/sources/sub-agent-formats-measurement.md
        use crate::agent_models::DefProgram;
        let agents = builtin().unwrap();
        let expected = [
            ("claude", DefProgram::Claude),
            ("codex", DefProgram::Codex),
            ("copilot", DefProgram::Copilot),
            ("opencode", DefProgram::Opencode),
            ("gemini", DefProgram::Gemini),
        ];
        for agent in &agents {
            let want = expected
                .iter()
                .find(|(id, _)| *id == agent.id)
                .map(|(_, program)| *program);
            assert_eq!(agent.agent_program, want, "{}", agent.id);
        }
    }

    #[test]
    fn claude_has_conversation_ids_and_sub_agents() {
        // Evidence: docs/wiki/pages/agents/resume.md, docs/wiki/pages/sources/subagent-transcripts.md
        let agents = builtin().unwrap();
        let claude = agents.iter().find(|a| a.id == "claude").unwrap();
        assert_eq!(
            claude.session_id_args,
            Some(strings(&["--session-id", "{id}"]))
        );
        assert_eq!(claude.resume_id_args, Some(strings(&["--resume", "{id}"])));
        assert_eq!(
            claude.sub_agents,
            Some(crate::subagents::SubAgentKind::Claude)
        );
        for agent in agents.iter().filter(|a| a.id != "claude") {
            assert_eq!(agent.session_id_args, None, "{}", agent.id);
            assert_eq!(agent.sub_agents, None, "{}", agent.id);
        }
        // Inherited by a user profile with the same program only.
        let merged = merge(
            vec![user("claude", "claude"), user("x", "y")],
            agents.clone(),
        );
        assert!(merged[0].profile.session_id_args().is_some());
        assert!(merged[0].profile.sub_agents.is_some());
        let merged = merge(vec![user("claude", "my-claude")], agents.clone());
        assert!(merged[0].profile.session_id_args().is_none());
        assert!(merged[0].profile.sub_agents.is_none());
        // The window learns it from the view, to tell "no sub-agents" from "not now".
        let claude_view = serde_json::to_value(
            merge(vec![], agents.clone())
                .iter()
                .find(|entry| entry.profile.id == "claude")
                .unwrap()
                .view(None, None),
        )
        .unwrap();
        assert_eq!(claude_view["subAgents"], serde_json::json!(true));
        let mine = serde_json::to_value(merged[0].view(None, None)).unwrap();
        assert_eq!(mine["subAgents"], serde_json::json!(false));
        // Own arguments that already pick a conversation, and the explicit opt-out.
        for args in [
            &["--continue"][..],
            &["-c"],
            &["--resume", "x"],
            &["-r"],
            &["--session-id=x"],
        ] {
            let mut own = user("claude", "claude");
            own.args = strings(args);
            let merged = merge(vec![own], agents.clone());
            assert!(merged[0].profile.session_id_args.is_none(), "{args:?}");
            assert!(merged[0].profile.resume_id_args.is_none(), "{args:?}");
        }
        let mut opted_out = user("claude", "claude");
        opted_out.session_id_args = Some(Vec::new());
        let merged = merge(vec![opted_out], agents.clone());
        assert_eq!(merged[0].profile.session_id_args(), None);
        // Similar looking arguments do not count.
        let mut other = user("claude", "claude");
        other.args = strings(&["--resume-fast", "-cx"]);
        let merged = merge(vec![other], agents);
        assert!(merged[0].profile.session_id_args().is_some());
        let bad = "[[agent]]\nid='a'\nname='A'\ncommands=['a']\nresume_id_args=['--resume']\n";
        assert!(matches!(parse(bad), Err(CatalogError::Invalid { .. })));
    }

    #[test]
    fn user_profile_inherits_resume_args_only_for_same_program() {
        let mut own_profile = user("codex", "codex");
        own_profile.resume_args = Some(strings(&["--my-resume"]));
        let merged = merge(
            vec![
                user("claude", "claude"),
                user("codex-wrapper", "x"),
                user("gemini", "my-wrapper"),
                own_profile,
            ],
            vec![
                catalog("claude", &["claude"]),
                catalog("gemini", &["gemini"]),
                catalog("codex", &["codex"]),
            ],
        );
        let by_id = |id: &str| merged.iter().find(|a| a.id() == id).unwrap();
        assert_eq!(
            by_id("claude").profile.resume_args(),
            Some(&strings(&["--continue"])[..])
        );
        // A different program under a catalog ID: no foreign arguments.
        assert_eq!(by_id("gemini").profile.resume_args(), None);
        // Its own setting wins.
        assert_eq!(
            by_id("codex").profile.resume_args(),
            Some(&strings(&["--my-resume"])[..])
        );
        assert_eq!(by_id("codex-wrapper").profile.resume_args(), None);
        let view = serde_json::to_value(by_id("claude").view(None, None)).unwrap();
        assert_eq!(view["resumeArgs"], serde_json::json!(["--continue"]));
        let view = serde_json::to_value(by_id("gemini").view(None, None)).unwrap();
        assert!(view["resumeArgs"].is_null());
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            Self(crate::test_support::new_dir(&format!("catalog-{name}")))
        }
        /// Creates a "program", on Windows with an extension from PATHEXT.
        fn program(&self, name: &str) -> PathBuf {
            let file = if cfg!(windows) {
                format!("{name}.exe")
            } else {
                name.to_owned()
            };
            let path = self.0.join(file);
            std::fs::write(&path, b"").unwrap();
            path
        }
        fn path(&self) -> OsString {
            std::env::join_paths([&self.0]).unwrap()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Only agents whose mechanism was checked against the installed program's `--help`
    /// (docs/wiki/pages/syntheses/agent-instructions.md); every other entry takes nothing.
    #[test]
    fn instructions_and_prompts_in_builtin_catalog() {
        let catalog = builtin().unwrap();
        let by_id = |id: &str| catalog.iter().find(|agent| agent.id == id).unwrap();
        let instructions: Vec<&str> = catalog
            .iter()
            .filter(|agent| agent.instruction_args.is_some())
            .map(|agent| agent.id.as_str())
            .collect();
        assert_eq!(instructions, ["claude", "codex", "aider"]);
        let prompts: Vec<&str> = catalog
            .iter()
            .filter(|agent| agent.prompt_args.is_some())
            .map(|agent| agent.id.as_str())
            .collect();
        assert_eq!(prompts, ["claude", "codex"]);
        assert_eq!(
            by_id("claude").instruction_args,
            Some(strings(&["--append-system-prompt={text}"]))
        );
        assert_eq!(
            by_id("codex").instruction_args,
            Some(strings(&["-c", "developer_instructions={toml_text}"]))
        );
        assert_eq!(
            by_id("aider").instruction_args,
            Some(strings(&["--read", "{file}"]))
        );
        // Gemini CLI can only replace its system prompt (GEMINI_SYSTEM_MD), never append to it.
        assert_eq!(by_id("gemini").instruction_args, None);
    }

    #[test]
    fn start_prompts_are_valid_and_pass_a_cmd_launcher() {
        let prompts = builtin_start_prompts().unwrap();
        assert!(prompts.worktree.contains("git fetch"));
        assert!(crate::batch::argument_ok(&prompts.worktree));
        let base = "[[agent]]\nid = 'a'\nname = 'A'\ncommands = ['a']\n";
        assert!(matches!(
            parse_start_prompts(base),
            Err(StartPromptsError::Missing)
        ));
        for bad in ["''", "'say \"hi\"'", "'50% done'", "\"two\\nlines\""] {
            let source = format!("{base}[start_prompts]\nworktree = {bad}\n{SKILL_PROMPTS}");
            assert!(
                matches!(
                    parse_start_prompts(&source),
                    Err(StartPromptsError::Invalid)
                ),
                "{bad}"
            );
            // Every skill prompt is held to the same rule.
            let source = format!(
                "{base}[start_prompts]\nworktree = 'Go.'\nskill_create = 'Go.'\nskill_revise = {bad}\nskill_update = 'Go.'\n"
            );
            assert!(
                matches!(
                    parse_start_prompts(&source),
                    Err(StartPromptsError::Invalid)
                ),
                "{bad}"
            );
        }
        // The agent list itself does not care about the prompts.
        assert_eq!(
            parse(&format!(
                "{base}[start_prompts]\nworktree = 'Go.'\n{SKILL_PROMPTS}"
            ))
            .unwrap()
            .len(),
            1
        );
        let skills = &prompts;
        for text in [&skills.skill_revise, &skills.skill_update] {
            assert!(text.contains("{skill}") && text.contains("{dir}"));
        }
        assert!(skills.skill_create.contains("{dir}"));
    }

    const SKILL_PROMPTS: &str =
        "skill_create = 'Go.'\nskill_revise = 'Go.'\nskill_update = 'Go.'\n";

    #[test]
    fn skill_folders_and_switches_in_the_builtin_catalog() {
        let catalog = builtin().unwrap();
        let by_id = |id: &str| catalog.iter().find(|agent| agent.id == id).unwrap();
        let claude = by_id("claude").skill_dirs.as_ref().unwrap();
        assert_eq!(claude.global, strings(&[".claude/skills"]));
        assert_eq!(
            by_id("claude").skill_switch,
            Some(SkillSwitch::ClaudeOverrides)
        );
        assert_eq!(by_id("codex").skill_switch, Some(SkillSwitch::CodexConfig));
        // Codex CLI's deprecated user folder, which its own skill-installer still writes to.
        assert_eq!(
            by_id("codex").skill_dirs.as_ref().unwrap().global,
            strings(&[".agents/skills", ".codex/skills"])
        );
        // A switch only where the docs name a file mechanism.
        let switches: Vec<&str> = catalog
            .iter()
            .filter(|agent| agent.skill_switch.is_some())
            .map(|agent| agent.id.as_str())
            .collect();
        assert_eq!(switches, ["claude", "codex"]);
        assert!(catalog
            .iter()
            .filter(|agent| agent.skill_dirs.is_some())
            .all(|agent| agent.skill_dirs.as_ref().unwrap().validate().is_ok()));
        assert!(by_id("aider").skill_dirs.is_none());
    }

    #[test]
    fn skill_folders_must_stay_below_their_base() {
        let base = "[[agent]]\nid = 'a'\nname = 'A'\ncommands = ['a']\n";
        for bad in [
            "'../x'", "'/abs'", "'a\\\\b'", "'C:/x'", "''", "'a//b'", "'./x'",
        ] {
            let source = format!("{base}skill_dirs = {{ global = [{bad}] }}\n");
            assert!(parse(&source).is_err(), "{bad}");
        }
        let ok = format!("{base}skill_dirs = {{ global = ['.x/skills'] }}\n");
        assert!(parse(&ok).is_ok());
    }

    #[test]
    fn prompting_placeholders_are_checked() {
        let base = "[[agent]]\nid = 'a'\nname = 'A'\ncommands = ['a']\n";
        assert!(parse(&format!(
            "{base}instruction_args = ['--read', '{{file}}']\n"
        ))
        .is_ok());
        for bad in [
            "instruction_args = ['--read']\n",
            "instruction_args = ['{text}', '{file}']\n",
            "prompt_args = ['--message']\n",
        ] {
            assert!(
                matches!(
                    parse(&format!("{base}{bad}")),
                    Err(CatalogError::Invalid { .. })
                ),
                "{bad}"
            );
        }
    }

    /// Install commands the one click cannot run: two commands in one line, or a script
    /// saved into the working folder first. They stay for copying (`install_run`).
    const COPY_ONLY_INSTALLS: &[(&str, bool)] =
        &[("aider", true), ("aider", false), ("goose", true)];

    #[test]
    fn builtin_catalog_is_valid() {
        let agents = builtin().unwrap();
        let ids: Vec<&str> = agents.iter().map(|a| a.id.as_str()).collect();
        for id in ["claude", "codex", "gemini", "aider"] {
            assert!(ids.contains(&id), "{id} missing from the catalog");
        }
        // Install commands are optional: they are only present if the vendor docs back them up
        // (docs/wiki/pages/agents/catalog.md). Every entry must have a source, though.
        for agent in &agents {
            assert!(agent.homepage.is_some(), "{}: homepage missing", agent.id);
            for hint in [&agent.install_windows, &agent.install_unix]
                .into_iter()
                .flatten()
            {
                assert!(
                    !hint.trim().is_empty(),
                    "{}: empty install command",
                    agent.id
                );
            }
            // An install command that Hangar may run must come out as an argv; the ones that
            // stay copy-only are named, so a new entry cannot silently fall out of the one click.
            for (windows, hint) in [(true, &agent.install_windows), (false, &agent.install_unix)] {
                let Some(hint) = hint else { continue };
                let copy_only = COPY_ONLY_INSTALLS.contains(&(agent.id.as_str(), windows));
                assert_eq!(
                    crate::install_run::install_argv(hint, windows).is_none(),
                    copy_only,
                    "{} ({}): {hint:?} is {}",
                    agent.id,
                    if windows { "windows" } else { "unix" },
                    if copy_only {
                        "listed as copy-only but can run"
                    } else {
                        "neither runnable nor listed as copy-only"
                    }
                );
            }
            // update_hint gets executed: each one must split into argv without a shell.
            let hints = agent.update_hint.iter().flat_map(|h| [&h.windows, &h.unix]);
            for hint in hints.flatten() {
                assert!(
                    crate::updates::split_command(hint).is_ok(),
                    "{}: update_hint {hint:?} is not a plain command",
                    agent.id
                );
            }
        }
    }

    #[test]
    fn full_entry() {
        let agents = parse(
            r#"
            [[agent]]
            id = "x"
            name = "X"
            commands = ["x", "x-cli"]
            args = ["--a", "b c"]
            icon = "X"
            homepage = "https://x.example"
            install_windows = "winget install x"
            install_unix = "brew install x"
            "#,
        )
        .unwrap();
        assert_eq!(agents[0].commands, vec!["x", "x-cli"]);
        assert_eq!(agents[0].args, vec!["--a", "b c"]);
        assert_eq!(agents[0].install_unix.as_deref(), Some("brew install x"));
    }

    #[test]
    fn minimal_entry_and_empty_catalog() {
        let a = &parse("[[agent]]\nid='a'\nname='A'\ncommands=['a']\n").unwrap()[0];
        assert!(a.args.is_empty());
        assert_eq!((a.icon.as_ref(), a.homepage.as_ref()), (None, None));
        assert!(parse("").unwrap().is_empty());
    }

    #[test]
    fn invalid_catalogs() {
        let invalid = [
            "[[agent]]\nid='a'\nname='A'\ncommands=[]\n",
            "[[agent]]\nid='a'\nname='A'\ncommands=[' ']\n",
            "[[agent]]\nid='a'\nname='A'\ncommands=['bin/a']\n",
            "[[agent]]\nid='a'\nname='A'\ncommands=['C:\\\\a.exe']\n",
            "[[agent]]\nid='a b'\nname='A'\ncommands=['a']\n",
            "[[agent]]\nid=''\nname='A'\ncommands=['a']\n",
            "[[agent]]\nid='a'\nname=' '\ncommands=['a']\n",
        ];
        for source in invalid {
            assert!(
                matches!(parse(source), Err(CatalogError::Invalid { .. })),
                "{source:?} should have been rejected"
            );
        }
        let duplicate = "[[agent]]\nid='a'\nname='A'\ncommands=['a']\n[[agent]]\nid='a'\nname='B'\ncommands=['b']\n";
        assert!(matches!(parse(duplicate), Err(CatalogError::DuplicateId(id)) if id == "a"));
        // Required field missing, unknown field, typo in the table name.
        for source in [
            "[[agent]]\nid='a'\nname='A'\n",
            "[[agent]]\nid='a'\nname='A'\ncommands=['a']\ncommand='a'\n",
            "[[agents]]\nid='a'\nname='A'\ncommands=['a']\n",
        ] {
            assert!(matches!(parse(source), Err(CatalogError::Parse(_))));
        }
    }

    #[test]
    fn merge_puts_user_first_then_catalog() {
        let merged = merge(
            vec![user("pwsh", "pwsh"), user("cmd", "cmd")],
            vec![catalog("claude", &["claude"]), catalog("codex", &["codex"])],
        );
        let ids: Vec<&str> = merged.iter().map(Agent::id).collect();
        assert_eq!(ids, ["pwsh", "cmd", "claude", "codex"]);
        assert_eq!(merged[0].source, Source::User);
        assert_eq!(merged[2].source, Source::Catalog);
        assert_eq!(merged[2].profile.icon.as_deref(), Some("K"));
        assert!(merged[2].profile.env.is_empty());
    }

    #[test]
    fn found_terminals_come_last_and_yield_to_profiles() {
        let found = vec![
            crate::wsl::agent("Ubuntu"),
            crate::wsl::agent("Debian"),
            crate::wsl::agent("claude"),
        ];
        let merged = merge_all(
            vec![user("pwsh", "pwsh"), user("wsl-debian", "my-debian")],
            vec![
                catalog("claude", &["claude"]),
                catalog("wsl-claude", &["x"]),
            ],
            found,
        );
        let ids: Vec<&str> = merged.iter().map(Agent::id).collect();
        assert_eq!(
            ids,
            ["pwsh", "wsl-debian", "claude", "wsl-claude", "wsl-ubuntu"]
        );
        // The user's own profile under a WSL id wins and is editable.
        assert_eq!(merged[1].profile.command, "my-debian");
        assert!(merged[1].view(None, None).editable);
        assert_eq!(merged[4].cwd_flag, Some("--cd"));
    }

    #[test]
    fn ids_differing_only_in_case_are_one_entry() {
        // The keychain ignores case: a hand-written `Claude` must not stand beside `claude`.
        let merged = merge_all(
            vec![user("Claude", "my-claude"), user("WSL-Debian", "my-debian")],
            vec![catalog("claude", &["claude"])],
            vec![crate::wsl::agent("Debian")],
        );
        let ids: Vec<&str> = merged.iter().map(Agent::id).collect();
        assert_eq!(ids, ["Claude", "WSL-Debian"]);
        assert_eq!(merged[0].source, Source::User);
        assert!(merged[0].homepage.is_some(), "catalog hints still apply");
    }

    #[test]
    fn user_profile_overrides_catalog_keeps_hints() {
        let merged = merge(
            vec![user("codex", "my-codex")],
            vec![catalog("claude", &["claude"]), catalog("codex", &["codex"])],
        );
        let ids: Vec<&str> = merged.iter().map(Agent::id).collect();
        // The user profile determines position, command and arguments; the catalog entry does not appear twice.
        assert_eq!(ids, ["codex", "claude"]);
        let codex = &merged[0];
        assert_eq!(codex.source, Source::User);
        assert_eq!(codex.profile.command, "my-codex");
        assert_eq!(codex.profile.args, vec!["--own"]);
        assert_eq!(codex.candidates, vec!["my-codex"]);
        // Homepage and install command are kept from the catalog.
        let expected_hint = if cfg!(windows) {
            "win-install codex"
        } else {
            "unix-install codex"
        };
        assert_eq!(codex.homepage.as_deref(), Some("https://example.org/codex"));
        assert_eq!(codex.install_hint.as_deref(), Some(expected_hint));
        // User profiles without a catalog ID get neither homepage nor install command.
        let own = merge(vec![user("own", "own")], vec![catalog("codex", &["codex"])]);
        assert_eq!(
            (own[0].homepage.as_ref(), own[0].install_hint.as_ref()),
            (None, None)
        );
    }

    #[test]
    fn a_profile_of_a_removed_program_stays_the_persons_own() {
        // Codebuff left the catalog; a profile with its id keeps working as any own profile.
        let agents = merge(vec![user("codebuff", "codebuff")], builtin().unwrap());
        let mine: Vec<&Agent> = agents.iter().filter(|a| a.id() == "codebuff").collect();
        assert_eq!(mine.len(), 1);
        assert_eq!(mine[0].profile.command, "codebuff");
        assert!(mine[0].homepage.is_none() && mine[0].install_hint.is_none());
        assert!(!mine[0].capabilities.gate());
        assert!(builtin().unwrap().iter().all(|a| a.id != "codebuff"));
    }

    #[test]
    fn capabilities_in_builtin_catalog() {
        let agents = builtin().unwrap();
        let caps = |id: &str| {
            agents
                .iter()
                .find(|a| a.id == id)
                .unwrap_or_else(|| panic!("{id} missing"))
                .capabilities
        };
        // Evidence: docs/wiki/pages/sources/claude-http-hook-measurement.md.
        let claude = caps("claude");
        assert!(claude.pre_edit_block && claude.context_inject && claude.per_session_config);
        assert!(claude.gate());
        // Kimi Code has no per-session way: its gate is the entry the person switches on.
        let kimi = caps("kimi");
        assert!(!kimi.per_session_config && kimi.measured);
        assert_eq!(kimi.gate_format(), Some(HookFormat::KimiUserConfig));
        assert_eq!(kimi.min_version, MinVersion::parse("2.10.2"));
        assert!(kimi.team_block(Some("2.10.2"), false).is_none());
        // The Python `kimi-cli` (1.x) reads another configuration.
        assert!(kimi.team_block(Some("1.40.0"), false).is_some());
        // Recipes and measurements: docs/wiki/pages/syntheses/agent-gate-adapters.md. Antigravity
        // has its recipe but waits for the measurement of its terminal interface.
        for (id, format, measured, floor) in [
            ("codex", HookFormat::CodexConfigFlags, true, "0.167.2"),
            ("gemini", HookFormat::GeminiProjectSettings, true, "0.74.1"),
            ("vibe", HookFormat::VibeHooks, true, "3.2.7"),
            ("crush", HookFormat::CrushPlugin, true, "1.1.0"),
            ("antigravity", HookFormat::AntigravityHooks, false, "1.6.1"),
            ("copilot", HookFormat::CopilotPlugin, true, "1.0.114"),
            ("qwen", HookFormat::QwenSystemSettings, true, "0.27.2"),
            ("opencode", HookFormat::OpencodePlugin, true, "1.19.5"),
            ("pi", HookFormat::PiExtension, true, "1.5.2"),
            ("omp", HookFormat::OmpExtension, true, "19.8.8"),
            ("droid", HookFormat::DroidSettings, true, "1.38.1"),
            ("cursor", HookFormat::CursorPlugin, true, "2026.11.19"),
            ("kode", HookFormat::KodePlugin, true, "2.2.1"),
            ("goose", HookFormat::GoosePlugin, true, "1.64.0"),
            ("openclaw", HookFormat::OpenclawPlugin, true, "2026.12.17"),
            ("cline", HookFormat::ClineHook, true, "3.0.77"),
        ] {
            let caps = caps(id);
            assert_eq!(caps.hook_format, Some(format), "{id}");
            assert_eq!(caps.measured, measured, "{id}");
            assert_eq!(caps.gate(), measured, "{id}");
            assert_eq!(caps.min_version, MinVersion::parse(floor), "{id}");
        }
        assert!(claude.measured && claude.min_version.is_none());
        // Context goes in through Qwen's HTTP prompt hook only; the helper hands none yet.
        assert!(caps("qwen").context_inject);
        for id in [
            "codex",
            "gemini",
            "copilot",
            "opencode",
            "pi",
            "omp",
            "droid",
            "cursor",
            "vibe",
            "crush",
            "antigravity",
            "kode",
            "goose",
            "openclaw",
            "cline",
        ] {
            assert!(!caps(id).context_inject, "{id}");
        }
        assert_eq!(caps("aider"), Capabilities::default());
        assert!(!caps("aider").gate());
        let gated: Vec<&str> = agents
            .iter()
            .filter(|a| a.capabilities.gate())
            .map(|a| a.id.as_str())
            .collect();
        assert_eq!(
            gated,
            [
                "claude", "codex", "gemini", "copilot", "cursor", "kimi", "qwen", "opencode",
                "goose", "crush", "pi", "omp", "kode", "cline", "vibe", "droid", "openclaw"
            ]
        );
        // OpenCode 2.x before the measured 2.3.2 is not offered; 1.x and 2.3.2 on are.
        let opencode = caps("opencode");
        assert!(opencode.team_ready(Some("1.19.5"), false));
        assert!(!opencode.team_ready(Some("2.0.0"), false));
        assert!(!opencode.team_ready(Some("2.3.1"), false));
        assert!(opencode.team_ready(Some("2.3.2"), false));
    }

    #[test]
    fn versions_compare_by_number_not_by_text() {
        let v = |text: &str| MinVersion::parse(text).unwrap();
        assert!(v("0.167.10") > v("0.167.9"));
        assert!(v("1.0.109") > v("0.999.999"));
        assert_eq!(v("0.68"), v("0.68.0"));
        assert_eq!(v("v2.1.3"), v("2.1.3"));
        // A pre-release or build suffix counts as its release.
        assert_eq!(v("1.0.0-preview.1"), v("1.0.0"));
        assert_eq!(v("2.1.319 (Claude Code)"), v("2.1.319"));
        for bad in ["", "x", "1..2", "1.2.3.4.5", "a.b", "-1"] {
            assert_eq!(MinVersion::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn only_claude_answers_in_a_note_with_one_model_and_a_floor() {
        let offering: Vec<_> = builtin()
            .unwrap()
            .into_iter()
            .filter_map(|agent| Some((agent.id, agent.note_chat?.model)))
            .collect();
        assert_eq!(offering, [("claude".to_owned(), "haiku".to_owned())]);
        let entry = |id: &str, chat: &str| {
            parse(&format!(
                "[[agent]]\nid='{id}'\nname='X'\ncommands=['x']\nnote_chat = {chat}\n"
            ))
        };
        assert!(entry("claude", "{ model = 'm', min_version = '1.0' }").is_ok());
        for (id, chat) in [
            ("gemini", "{ model = 'm', min_version = '1.0' }"),
            ("claude", "{ model = '-m x', min_version = '1.0' }"),
            ("claude", "{ model = 'm', min_version = 'soon' }"),
            ("claude", "{ model = 'm' }"),
            (
                "claude",
                "{ model = 'm', min_version = '1.0', tools = true }",
            ),
        ] {
            assert!(entry(id, chat).is_err(), "{id} {chat}");
        }
    }

    #[test]
    fn team_ready_needs_the_floor_a_known_version_and_no_admin_settings() {
        let caps = Capabilities {
            pre_edit_block: true,
            per_session_config: true,
            hook_format: Some(HookFormat::CodexConfigFlags),
            measured: true,
            min_version: MinVersion::parse("0.167.2"),
            ..Capabilities::default()
        };
        assert!(caps.team_ready(Some("0.167.2"), false));
        assert!(caps.team_ready(Some("0.168.0"), false));
        assert!(!caps.team_ready(Some("0.167.1"), false));
        assert!(!caps.team_ready(None, false));
        assert!(!caps.team_ready(Some("unknown"), false));
        assert!(!caps.team_ready(Some("0.168.0"), true));
        // From a version the recipe was measured to fail with, the program is not offered again.
        // Inside a version gap the program counts as not measured; around it the floor applies.
        let gap = Capabilities {
            version_gap: Some(VersionGap {
                from: MinVersion::parse("2.0.0").unwrap(),
                below: MinVersion::parse("2.3.2").unwrap(),
            }),
            ..caps
        };
        assert!(gap.team_ready(Some("1.99.3"), false));
        assert!(!gap.team_ready(Some("2.0.0"), false));
        assert_eq!(
            gap.team_block(Some("2.3.1"), false),
            Some(TeamBlock::NotMeasured)
        );
        assert!(gap.team_ready(Some("2.3.2"), false));
        // Without a floor the version does not matter; unmeasured is never ready.
        let no_floor = Capabilities {
            min_version: None,
            ..caps
        };
        assert!(no_floor.team_ready(None, false));
        let unmeasured = Capabilities {
            measured: false,
            ..caps
        };
        assert!(!unmeasured.team_ready(Some("9.0.0"), false));
        // The catalog rejects a floor that is not a version.
        let bad = "[[agent]]\nid='x'\nname='X'\ncommands=['x']\ncapabilities = { min_version = 'soon' }\n";
        assert!(parse(bad).is_err());
    }

    #[test]
    fn team_block_names_the_first_reason_the_program_cannot_be_a_team_session() {
        let caps = Capabilities {
            pre_edit_block: true,
            per_session_config: true,
            hook_format: Some(HookFormat::OpencodePlugin),
            measured: true,
            min_version: MinVersion::parse("1.19.5"),
            ..Capabilities::default()
        };
        assert_eq!(caps.team_block(Some("1.19.5"), false), None);
        assert_eq!(
            caps.team_block(Some("1.18.0"), false),
            Some(TeamBlock::BelowMinVersion {
                min: "1.19.5".into(),
                installed: "1.18.0".into()
            })
        );
        assert_eq!(
            caps.team_block(None, false),
            Some(TeamBlock::UnknownVersion)
        );
        assert_eq!(
            caps.team_block(Some("garbage"), false),
            Some(TeamBlock::UnknownVersion)
        );
        // Administrator settings come before the version: updating would not help.
        assert_eq!(
            caps.team_block(Some("0.1.0"), true),
            Some(TeamBlock::AdminSettings)
        );
        let unmeasured = Capabilities {
            measured: false,
            ..caps
        };
        assert_eq!(
            unmeasured.team_block(Some("9.0.0"), true),
            Some(TeamBlock::NotMeasured)
        );
        let no_recipe = Capabilities {
            hook_format: None,
            ..caps
        };
        assert_eq!(
            no_recipe.team_block(Some("9.0.0"), false),
            Some(TeamBlock::NoHooks)
        );
        assert_eq!(
            Capabilities::default().team_block(None, false),
            Some(TeamBlock::NoHooks)
        );
        // The window reads the reason by its `kind`.
        let json = serde_json::to_value(caps.team_block(Some("1.0"), false)).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"kind": "belowMinVersion", "min": "1.19.5", "installed": "1.0.0"})
        );
        assert_eq!(
            serde_json::to_value(TeamBlock::FixedFolder).unwrap(),
            serde_json::json!({"kind": "fixedFolder"})
        );
        assert_eq!(MinVersion::parse("1.2.3.4").unwrap().to_string(), "1.2.3.4");
    }

    #[test]
    fn capabilities_parse_and_reject_unknown_flags() {
        let base = "[[agent]]
id='x'
name='X'
commands=['x']
";
        assert_eq!(
            parse(base).unwrap()[0].capabilities,
            Capabilities::default()
        );
        let partial = format!(
            "{base}capabilities = {{ pre_edit_block = true }}
"
        );
        let caps = parse(&partial).unwrap()[0].capabilities;
        assert!(caps.pre_edit_block && !caps.per_session_config && !caps.gate());
        let unknown = format!(
            "{base}capabilities = {{ pre_edit_blocks = true }}
"
        );
        assert!(parse(&unknown).is_err());
        let wrong_type = format!(
            "{base}capabilities = {{ pre_edit_block = 'yes' }}
"
        );
        assert!(parse(&wrong_type).is_err());
    }

    #[test]
    fn capabilities_follow_the_program_into_user_profiles() {
        let mut with_gate = catalog("claude", &["claude"]);
        with_gate.capabilities = Capabilities {
            pre_edit_block: true,
            context_inject: true,
            per_session_config: true,
            hook_format: Some(HookFormat::ClaudeSettings),
            measured: true,
            min_version: None,
            version_gap: None,
        };
        let same = merge(vec![user("claude", "claude")], vec![with_gate.clone()]);
        assert!(same[0].capabilities.gate());
        // A wrapper of its own may not understand the hooks.
        let other = merge(vec![user("claude", "my-wrapper")], vec![with_gate]);
        assert!(!other[0].capabilities.gate());
        assert!(!Agent::from_user(user("u", "claude")).capabilities.gate());
    }

    #[test]
    fn install_hint_matches_platform() {
        let agent = Agent::from_catalog(catalog("x", &["x"]));
        let expected = if cfg!(windows) {
            "win-install x"
        } else {
            "unix-install x"
        };
        assert_eq!(agent.install_hint.as_deref(), Some(expected));
    }

    #[test]
    fn detection_first_found_candidate_wins() {
        let dir = TempDir::new("detect");
        let found = dir.program("second-name");
        dir.program("third-name");
        let path = dir.path();
        let agent = Agent::from_catalog(catalog("x", &["first-name", "second-name", "third-name"]));

        let resolved = agent.resolve(Some(&path), None).unwrap();
        assert_eq!(resolved.command, "second-name");
        assert_eq!(resolved.program, found);

        let view = agent.view(Some(&path), None);
        assert!(view.installed);
        assert_eq!(view.command, "second-name");
    }

    #[test]
    fn detection_not_installed() {
        let dir = TempDir::new("missing");
        let path = dir.path();
        let agent = Agent::from_catalog(catalog("x", &["missing-a", "missing-b"]));
        assert_eq!(agent.resolve(Some(&path), None), None);
        let view = agent.view(Some(&path), None);
        assert!(!view.installed);
        assert_eq!(view.command, "missing-a");
        assert_eq!(agent.command_label(), "missing-a | missing-b");
        // Without PATH nothing is found, rather than guessing.
        assert!(!agent.view(None, None).installed);
    }

    #[test]
    fn detection_sees_freshly_installed_program() {
        let dir = TempDir::new("fresh");
        let path = dir.path();
        let agent = Agent::from_catalog(catalog("x", &["late"]));
        assert!(!agent.view(Some(&path), None).installed);
        dir.program("late");
        assert!(agent.view(Some(&path), None).installed);
    }

    #[test]
    fn user_profile_with_full_path_is_detected() {
        let dir = TempDir::new("userpath");
        let program = dir.program("own tool");
        let command = dir.0.join("own tool");
        let agent = Agent::from_user(user("own", command.to_str().unwrap()));
        assert_eq!(agent.resolve(None, None).unwrap().program, program);
    }

    #[test]
    fn view_without_env_in_camel_case() {
        let dir = TempDir::new("view");
        let json = serde_json::to_value(
            Agent::from_user(user("u", "missing")).view(Some(&dir.path()), None),
        )
        .unwrap();
        // Names only: the value "secret" never appears.
        assert_eq!(json["env"], serde_json::json!(["TOKEN"]));
        assert!(!json.to_string().contains("secret\""));
        assert_eq!(json["editable"], true);
        assert_eq!(json["secretEnv"], serde_json::json!([]));
        assert_eq!(json["source"], "user");
        assert_eq!(json["installed"], false);
        assert!(json["homepage"].is_null());
        assert!(json["installHint"].is_null());

        let json = serde_json::to_value(Agent::from_catalog(catalog("c", &["c"])).view(None, None))
            .unwrap();
        assert_eq!(json["source"], "catalog");
        assert_eq!(json["editable"], false);
        assert_eq!(json["homepage"], "https://example.org/c");
        assert!(json["installHint"].is_string());
        assert_eq!(json["teamCapable"], false);
    }

    fn model_ids(agent: &CatalogAgent) -> Vec<&str> {
        agent
            .models
            .iter()
            .flatten()
            .map(|m| m.id.as_str())
            .collect()
    }

    #[test]
    fn only_hermes_may_leave_its_sessions_job() {
        let marked: Vec<String> = builtin()
            .unwrap()
            .into_iter()
            .filter(|agent| agent.job_breakaway)
            .map(|agent| agent.id)
            .collect();
        assert_eq!(marked, ["hermes"]);
        let hermes = builtin().unwrap().into_iter().find(|a| a.id == "hermes");
        assert!(Agent::from_catalog(hermes.unwrap()).job_breakaway);
        let bad = "[[agent]]\nid='x'\nname='X'\ncommands=['x']\njob_breakaway = 'yes'\n";
        assert!(parse(bad).is_err());
    }

    #[test]
    fn hermes_holds_a_local_model_by_its_arguments_alone() {
        use crate::start_model::{LocalAdapter, LocalNote, LocalServer};
        let agents = builtin().unwrap();
        let hermes = agents.iter().find(|agent| agent.id == "hermes").unwrap();
        let local = hermes.local.as_ref().unwrap();
        assert_eq!(
            local.servers(),
            [
                LocalServer::Ollama,
                LocalServer::Lmstudio,
                LocalServer::Llamaapp,
                LocalServer::Strata,
                LocalServer::Magnitude,
            ]
        );
        // No key at all: not offered while a server answers only with one.
        assert_eq!(local.keyless(), local.servers());
        for server in local.servers() {
            let launch = local.get(server).unwrap();
            assert!(launch.env.is_empty(), "{server:?}");
            assert_eq!(launch.adapter, Some(LocalAdapter::Hermes), "{server:?}");
            // Without the first flag `--base-url` is dropped and the user's config decides.
            assert_eq!(
                launch.args[..6],
                [
                    "chat",
                    "--cli",
                    "--ignore-user-config",
                    "--provider",
                    "custom",
                    "--base-url"
                ],
                "{server:?}"
            );
            assert!(launch.uses_base(), "{server:?}");
            assert!(!launch.args.iter().any(|arg| arg == "--api-key"));
            // A tool with a model of its own reaches the user's cloud keys: image analysis
            // falls back to OpenRouter, a sub-agent or a cron job takes another model.
            let at = launch.args.iter().position(|arg| arg == "--toolsets");
            let tools: Vec<&str> = launch.args[at.unwrap() + 1].split(',').collect();
            assert_eq!(
                tools,
                [
                    "web",
                    "terminal",
                    "file",
                    "code_execution",
                    "skills",
                    "todo",
                    "memory",
                    "session_search",
                    "clarify"
                ],
                "{server:?}"
            );
            assert_eq!(launch.note, Some(LocalNote::IsolatedStart), "{server:?}");
        }
        assert_eq!(local.note(), Some(LocalNote::IsolatedStart));
        assert!(!LocalAdapter::Hermes.resumes());
    }

    #[test]
    fn cloud_providers_in_builtin_catalog() {
        use crate::start_model::{launch, CloudProvider, ModelSource, ModelSpec, StartModel, KEY};
        let agents = builtin().unwrap();
        let offered: Vec<&str> = agents
            .iter()
            .filter(|agent| agent.remote.is_some())
            .map(|agent| agent.id.as_str())
            .collect();
        // Exactly the ones evidenced in docs/wiki/pages/syntheses/cloud-models-per-agent.md.
        let mut sorted = offered;
        sorted.sort_unstable();
        assert_eq!(
            sorted,
            [
                "aider", "claude", "codex", "copilot", "goose", "hermes", "kimi", "omp", "pi",
                "qwen"
            ]
        );
        // Every entry starts with an OpenRouter id, passes a cmd.exe launcher, keeps the key out
        // of its arguments and hands it over in a variable.
        // Hermes Agent answers with its own key instead, below.
        for agent in agents
            .iter()
            .filter(|agent| agent.remote.is_some() && agent.id != "hermes")
        {
            let spec = ModelSpec {
                program: &agent.name,
                models: &[],
                model_args: None,
                effort_args: None,
                local: None,
                remote: agent.remote.as_ref(),
            };
            let choice = StartModel {
                source: ModelSource::Openrouter,
                id: "qwen/qwen3-coder:free".into(),
                effort: None,
            };
            let started = launch(spec, &choice, &Default::default()).unwrap();
            assert_eq!(
                started.key,
                Some(crate::start_model::KeyOwner::Cloud(
                    CloudProvider::Openrouter
                )),
                "{}",
                agent.id
            );
            assert!(
                started.args.iter().all(|arg| !arg.contains(KEY)),
                "{}",
                agent.id
            );
            assert!(
                started.env.iter().any(|(_, value)| value == KEY),
                "{}",
                agent.id
            );
            assert!(
                crate::batch::check(std::path::Path::new(r"C:\x\agent.cmd"), &started.args).is_ok(),
                "{}",
                agent.id
            );
        }
        // Claude Code: the Anthropic base without /v1, the key as the auth token, the real API key
        // variable emptied, every alias on the chosen model.
        let claude = agents.iter().find(|a| a.id == "claude").unwrap();
        let spec = ModelSpec {
            program: "Claude Code",
            models: &[],
            model_args: None,
            effort_args: None,
            local: None,
            remote: claude.remote.as_ref(),
        };
        let started = launch(
            spec,
            &StartModel {
                source: ModelSource::Openrouter,
                id: "anthropic/claude-sonnet-4.5".into(),
                effort: None,
            },
            &Default::default(),
        )
        .unwrap();
        let env: BTreeMap<&str, &str> = started
            .env
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str()))
            .collect();
        assert_eq!(env["ANTHROPIC_BASE_URL"], "https://openrouter.ai/api");
        assert_eq!(env["ANTHROPIC_AUTH_TOKEN"], "{key}");
        assert_eq!(env["ANTHROPIC_API_KEY"], "");
        for name in [
            "ANTHROPIC_DEFAULT_OPUS_MODEL",
            "ANTHROPIC_DEFAULT_SONNET_MODEL",
            "ANTHROPIC_DEFAULT_HAIKU_MODEL",
            "ANTHROPIC_DEFAULT_FABLE_MODEL",
            "CLAUDE_CODE_SUBAGENT_MODEL",
        ] {
            assert_eq!(env[name], "anthropic/claude-sonnet-4.5", "{name}");
        }
        // Without it an agent file's own `model` beats the variable above (2.1.251 and newer).
        assert_eq!(env["CLAUDE_CODE_SUBAGENT_MODEL_FORCE"], "1");
        assert_eq!(started.args, ["--model", "anthropic/claude-sonnet-4.5"]);
        // Reasoning efforts for cloud models only where the program has effort_args.
        let efforts = |id: &str| {
            let agent = Agent::from_catalog(agents.iter().find(|a| a.id == id).unwrap().clone());
            agent.view(None, None).remote_efforts
        };
        assert_eq!(efforts("claude"), ["low", "medium", "high"]);
        assert_eq!(efforts("codex"), ["low", "medium", "high"]);
        for id in ["aider", "copilot", "goose", "kimi", "omp", "pi", "qwen"] {
            assert!(efforts(id).is_empty(), "{id}");
        }
        // Aider and Goose get OpenRouter's address pinned, so a project's .env or config file
        // cannot send the key elsewhere.
        let started = |id: &str| {
            let agent = agents.iter().find(|a| a.id == id).unwrap();
            let spec = ModelSpec {
                program: &agent.name,
                models: &[],
                model_args: None,
                effort_args: None,
                local: None,
                remote: agent.remote.as_ref(),
            };
            let choice = StartModel {
                source: ModelSource::Openrouter,
                id: "a/b".into(),
                effort: None,
            };
            launch(spec, &choice, &Default::default()).unwrap()
        };
        let aider = started("aider");
        assert_eq!(
            aider.args,
            [
                "--model",
                "openrouter/a/b",
                "--set-env",
                "OPENROUTER_API_BASE=https://openrouter.ai/api/v1"
            ]
        );
        assert!(aider.env.contains(&(
            "OPENROUTER_API_BASE".into(),
            "https://openrouter.ai/api/v1".into()
        )));
        // Hermes Agent: provider and model for the session, no key and no variable from Hangar.
        let hermes = started("hermes");
        assert_eq!(
            hermes.args,
            ["chat", "--cli", "--provider", "openrouter", "-m", "a/b"]
        );
        assert!(hermes.env.is_empty());
        assert_eq!(hermes.key, None);
        assert_eq!(
            hermes.adapter,
            Some(crate::start_model::LocalAdapter::Hermes)
        );
        let view = |id: &str| {
            let agent = agents.iter().find(|a| a.id == id).unwrap();
            serde_json::to_value(Agent::from_catalog(agent.clone()).view(None, None)).unwrap()
        };
        assert_eq!(view("hermes")["remoteNote"], "own_key");
        assert_eq!(view("aider")["remoteNote"], serde_json::Value::Null);
        let goose = started("goose");
        assert!(goose
            .env
            .contains(&("OPENROUTER_HOST".into(), "https://openrouter.ai".into())));
        // The entries added on 2026-12-05: the id goes through unchanged (with `/` and `:free`),
        // the key only into a variable, the address from the provider table.
        let model = |id: &str| {
            let agent = agents.iter().find(|a| a.id == id).unwrap();
            let spec = ModelSpec {
                program: &agent.name,
                models: &[],
                model_args: None,
                effort_args: None,
                local: None,
                remote: agent.remote.as_ref(),
            };
            let choice = StartModel {
                source: ModelSource::Openrouter,
                id: "qwen/qwen3-coder:free".into(),
                effort: None,
            };
            launch(spec, &choice, &Default::default()).unwrap()
        };
        let env_of = |launched: &crate::start_model::ModelLaunch, name: &str| {
            launched
                .env
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
        };
        let copilot = model("copilot");
        assert_eq!(copilot.args, ["--model", "qwen/qwen3-coder:free"]);
        assert_eq!(
            env_of(&copilot, "COPILOT_PROVIDER_BASE_URL").as_deref(),
            Some("https://openrouter.ai/api/v1")
        );
        assert_eq!(
            env_of(&copilot, "COPILOT_PROVIDER_API_KEY").as_deref(),
            Some(KEY)
        );
        for id in ["pi", "omp"] {
            assert_eq!(
                model(id).args,
                ["--model", "openrouter/qwen/qwen3-coder:free"],
                "{id}"
            );
        }
        let kimi = model("kimi");
        assert!(kimi.args.is_empty());
        assert_eq!(
            env_of(&kimi, "KIMI_MODEL_NAME").as_deref(),
            Some("qwen/qwen3-coder:free")
        );
        assert_eq!(env_of(&kimi, "KIMI_MODEL_API_KEY").as_deref(), Some(KEY));
        assert_eq!(
            env_of(&kimi, "KIMI_MODEL_BASE_URL").as_deref(),
            Some("https://openrouter.ai/api/v1")
        );
    }

    #[test]
    fn model_support_in_builtin_catalog() {
        use crate::model_sources::{NoReason, SourceSupport};
        let agents = builtin().unwrap();
        let support = |id: &str| {
            Agent::from_catalog(agents.iter().find(|a| a.id == id).unwrap().clone())
                .view(None, None)
                .model_support
                .unwrap()
        };
        // Yes comes from a launch, no from the entry's own reason, the rest is not checked.
        let claude = support("claude");
        assert_eq!(claude.openrouter, SourceSupport::Yes);
        assert_eq!(claude.ollama, SourceSupport::Yes);
        assert_eq!(claude.lmstudio, SourceSupport::Yes);
        assert_eq!(claude.llamaapp, SourceSupport::Yes);
        assert_eq!(claude.strata, SourceSupport::Yes);
        // The program's own reasons hold for the newer servers too; what nobody checked stays so.
        let gemini = support("gemini");
        for found in [gemini.llamaapp, gemini.strata] {
            assert_eq!(
                found,
                SourceSupport::No {
                    reason: NoReason::OtherProtocol
                }
            );
        }
        // Not offered where a session could end up at another model or address.
        let hermes = support("hermes");
        for found in [hermes.ollama, hermes.lmstudio, hermes.magnitude] {
            assert_eq!(found, SourceSupport::Yes);
        }
        // Its own key answers for OpenRouter; Unsloth's could only be an argument, which every
        // process list shows.
        assert_eq!(hermes.openrouter, SourceSupport::Yes);
        let reason = NoReason::KeepsFirstSettings;
        assert_eq!(hermes.unsloth, SourceSupport::No { reason });
        let goose = support("goose");
        assert_eq!(goose.openrouter, SourceSupport::Yes);
        assert_eq!(goose.strata, SourceSupport::Yes);
        let reason = NoReason::SubAgentsSwitchModel;
        assert_eq!(goose.magnitude, SourceSupport::No { reason });
        for id in ["qwen", "kimi"] {
            let found = support(id);
            for source in [found.openrouter, found.unsloth, found.magnitude] {
                assert_eq!(source, SourceSupport::Yes, "{id}");
            }
        }
        assert_eq!(
            support("vibe").ollama,
            SourceSupport::No {
                reason: NoReason::ResumeKeepsModel
            }
        );
        assert_eq!(
            gemini.unsloth,
            SourceSupport::No {
                reason: NoReason::OtherProtocol
            }
        );
        let pi = support("pi");
        assert_eq!(pi.openrouter, SourceSupport::Yes);
        assert_eq!(pi.ollama, SourceSupport::Yes);
        assert_eq!(
            support("amp").openrouter,
            SourceSupport::No {
                reason: NoReason::OwnModelsOnly
            }
        );
        assert_eq!(support("vibe").openrouter, SourceSupport::Unchecked);
        // Every entry answers each source with one of the three, and a "no" never sits beside
        // a launch (the catalog load refuses that).
        for agent in &agents {
            let view = Agent::from_catalog(agent.clone()).view(None, None);
            let found = view.model_support.unwrap();
            assert_eq!(
                found.openrouter == SourceSupport::Yes,
                agent
                    .remote
                    .as_ref()
                    .is_some_and(|r| r.openrouter.is_some()),
                "{}",
                agent.id
            );
        }
        // A user profile of an unknown program carries none; one of a catalog program inherits it.
        let own = Agent::from_user(user("mine", "mine-cli")).view(None, None);
        assert_eq!(own.model_support, None);
        let merged = merge(vec![user("pi", "pi")], builtin().unwrap());
        let pi_user = merged.iter().find(|a| a.id() == "pi").unwrap();
        assert_eq!(pi_user.view(None, None).model_support, Some(pi));
        // The column in the window: camelCase object with a state per source.
        let json = serde_json::to_value(support("copilot")).unwrap();
        assert_eq!(json["openrouter"], serde_json::json!({ "state": "yes" }));
    }

    #[test]
    fn a_catalog_with_an_unknown_reason_or_one_beside_a_launch_is_an_error() {
        let unknown = "[[agent]]\nid='x'\nname='X'\ncommands=['x']\n\
            model_sources_not = { openrouter = 'because' }\n";
        assert!(parse(unknown).is_err());
        let beside = "[[agent]]\nid='x'\nname='X'\ncommands=['x']\n\
            local = { ollama = { args = ['{model}'] } }\n\
            model_sources_not = { ollama = 'config_file_only' }\n";
        assert!(parse(beside).is_err());
        let fine = "[[agent]]\nid='x'\nname='X'\ncommands=['x']\n\
            model_sources_not = { ollama = 'config_file_only' }\n";
        assert!(parse(fine).is_ok());
    }

    /// A key stored for Ollama, LM Studio, Llama or Strata goes only where the catalog says the
    /// program takes one (`{key:fallback}` in an env value, never in an argument); without a key
    /// every start is the one it was before the key existed.
    #[test]
    fn an_optional_server_key_goes_into_named_variables_only() {
        use crate::start_model::{fill_key, launch, KeyOwner, ModelSource, StartModel};
        // (program, server, variable, the value without a key)
        let takes_key = [
            (
                "claude",
                ModelSource::Ollama,
                "ANTHROPIC_AUTH_TOKEN",
                "ollama",
            ),
            (
                "claude",
                ModelSource::Lmstudio,
                "ANTHROPIC_AUTH_TOKEN",
                "lmstudio",
            ),
            (
                "claude",
                ModelSource::Llamaapp,
                "ANTHROPIC_AUTH_TOKEN",
                "llamaapp",
            ),
            (
                "claude",
                ModelSource::Strata,
                "ANTHROPIC_AUTH_TOKEN",
                "strata",
            ),
            (
                "claude",
                ModelSource::Magnitude,
                "ANTHROPIC_AUTH_TOKEN",
                "magnitude",
            ),
            (
                "copilot",
                ModelSource::Ollama,
                "COPILOT_PROVIDER_API_KEY",
                "",
            ),
            (
                "kimi",
                ModelSource::Llamaapp,
                "KIMI_MODEL_API_KEY",
                "llama-app",
            ),
            ("pi", ModelSource::Strata, "HANGAR_LOCAL_KEY", "strata"),
            (
                "opencode",
                ModelSource::Magnitude,
                "HANGAR_LOCAL_KEY",
                "magnitude",
            ),
            (
                "omp",
                ModelSource::Llamaapp,
                "HANGAR_LOCAL_KEY",
                "llama-app",
            ),
        ];
        let catalog = builtin().unwrap();
        let agent = |id: &str| {
            Agent::from_catalog(
                catalog
                    .iter()
                    .find(|entry| entry.id == id)
                    .unwrap_or_else(|| panic!("{id}"))
                    .clone(),
            )
        };
        let started = |id: &str, source: ModelSource| {
            launch(
                agent(id).profile.model_spec(),
                &StartModel {
                    source,
                    id: "m".into(),
                    effort: None,
                },
                &Default::default(),
            )
            .unwrap()
        };
        for (id, source, variable, dummy) in takes_key {
            let launch = started(id, source);
            let server = source.server().unwrap();
            assert_eq!(launch.key, Some(KeyOwner::Local(server)), "{id} {server:?}");
            assert!(!server.key_required());
            assert!(launch.args.iter().all(|arg| !arg.contains("{key")), "{id}");
            let with = fill_key(&launch.env, Some("TESTMARKER-key"));
            let without = fill_key(&launch.env, None);
            let value = |env: &[(String, zeroize::Zeroizing<String>)]| {
                env.iter()
                    .find(|(name, _)| name == variable)
                    .map(|(_, value)| value.as_str().to_owned())
            };
            assert_eq!(value(&with).as_deref(), Some("TESTMARKER-key"), "{id}");
            assert_eq!(value(&without).as_deref(), Some(dummy), "{id}");
            // No other variable carries the key, and none keeps a placeholder.
            for (name, text) in &with {
                assert!(
                    name == variable || !text.contains("TESTMARKER"),
                    "{id} {name}"
                );
            }
            assert!(without.iter().all(|(_, text)| !text.contains("{key")));
        }
        // Codex CLI and the others that cannot pass a key safely start as before, owner-less.
        for (id, source) in [
            ("codex", ModelSource::Ollama),
            ("codex", ModelSource::Llamaapp),
            ("codex", ModelSource::Strata),
            ("codex", ModelSource::Magnitude),
            ("aider", ModelSource::Ollama),
            ("aider", ModelSource::Llamaapp),
            ("aider", ModelSource::Strata),
            ("aider", ModelSource::Magnitude),
            // Aider's LM Studio key stays a fixed dummy: a project's `.env` can move its base
            // address, and a real key would follow it.
            ("aider", ModelSource::Lmstudio),
        ] {
            let launch = started(id, source);
            assert_eq!(launch.key, None, "{id} {source:?}");
            assert!(launch.args.iter().all(|arg| !arg.contains("{key")));
            assert!(launch.env.iter().all(|(_, text)| !text.contains("{key")));
        }
        // These are the programs the window does not offer for a server that answers only with
        // its key ([`LocalSpecs::keyless`]); the ones that pass a key are not among them.
        let keyless = |id: &str| {
            agent(id)
                .profile
                .local
                .as_ref()
                .map(LocalSpecs::keyless)
                .unwrap_or_default()
        };
        // Unsloth demands its key: every program that takes it gets it from the keychain, never
        // as an argument.
        for id in ["pi", "opencode", "omp", "copilot", "aider"] {
            let launch = started(id, ModelSource::Unsloth);
            assert_eq!(
                launch.key,
                Some(KeyOwner::Local(LocalServer::Unsloth)),
                "{id}"
            );
            assert!(launch.args.iter().all(|arg| !arg.contains("{key")), "{id}");
            let filled = fill_key(&launch.env, Some("TESTMARKER-key"));
            assert!(
                filled.iter().any(|(_, v)| v.as_str() == "TESTMARKER-key"),
                "{id}"
            );
        }
        use LocalServer::{Llamaapp, Lmstudio, Magnitude, Ollama, Strata};
        for id in ["codex", "aider"] {
            assert_eq!(
                keyless(id),
                [Ollama, Lmstudio, Llamaapp, Strata, Magnitude],
                "{id}"
            );
        }
        for id in ["claude", "kimi", "copilot", "pi", "opencode", "omp"] {
            assert!(keyless(id).is_empty(), "{id}");
        }
    }

    /// Every program of the catalog with the local servers it offers, as the table in
    /// docs/wiki/pages/syntheses/local-models-per-agent.md. A program or a server that is added
    /// fails here until its row is decided; a program that leaves a server out must give the
    /// reason in `model_sources_not`.
    #[test]
    fn every_agent_offers_the_local_servers_of_the_table() {
        const ALL: [bool; 6] = [true; 6];
        const NONE: [bool; 6] = [false; 6];
        // Ollama, LM Studio, Llama, Strata, Unsloth, Magnitude: the order of LocalServer::ALL.
        let table: [(&str, [bool; LocalServer::ALL.len()]); 23] = [
            ("claude", ALL),
            ("codex", ALL),
            ("gemini", NONE),
            ("antigravity", NONE),
            ("copilot", ALL),
            ("cursor", NONE),
            ("kimi", ALL),
            ("qwen", ALL),
            ("kiro", NONE),
            ("opencode", ALL),
            ("aider", ALL),
            ("goose", [true, true, true, true, true, false]),
            ("crush", NONE),
            ("pi", ALL),
            ("omp", ALL),
            ("forge", NONE),
            ("kode", NONE),
            ("cline", NONE),
            ("vibe", NONE),
            ("droid", NONE),
            ("amp", NONE),
            ("hermes", [true, true, true, true, false, true]),
            ("openclaw", NONE),
        ];
        assert_eq!(
            LocalServer::ALL,
            [
                LocalServer::Ollama,
                LocalServer::Lmstudio,
                LocalServer::Llamaapp,
                LocalServer::Strata,
                LocalServer::Unsloth,
                LocalServer::Magnitude,
            ]
        );
        let agents = builtin().unwrap();
        let known: Vec<&str> = agents.iter().map(|agent| agent.id.as_str()).collect();
        let listed: Vec<&str> = table.iter().map(|(id, _)| *id).collect();
        assert_eq!(known, listed);
        for (agent, (id, expected)) in agents.iter().zip(table) {
            let offered = agent
                .local
                .as_ref()
                .map(LocalSpecs::servers)
                .unwrap_or_default();
            let nots = &agent.model_sources_not;
            let reasons = [
                nots.ollama,
                nots.lmstudio,
                nots.llamaapp,
                nots.strata,
                nots.unsloth,
                nots.magnitude,
            ];
            for ((server, wanted), reason) in
                LocalServer::ALL.into_iter().zip(expected).zip(reasons)
            {
                assert_eq!(offered.contains(&server), wanted, "{id} with {server:?}");
                assert_eq!(reason.is_none(), wanted, "{id}: the reason for {server:?}");
            }
        }
    }

    #[test]
    fn models_and_local_servers_in_builtin_catalog() {
        let agents = builtin().unwrap();
        let get = |id: &str| agents.iter().find(|a| a.id == id).unwrap();
        let servers = |id: &str| {
            get(id)
                .local
                .as_ref()
                .map(LocalSpecs::servers)
                .unwrap_or_default()
        };
        let both = vec![LocalServer::Ollama, LocalServer::Lmstudio];
        assert_eq!(
            model_ids(get("claude")),
            ["fable", "opus", "sonnet", "haiku"]
        );
        assert_eq!(
            model_ids(get("codex")),
            [
                "gpt-6.2-sol",
                "gpt-6.2-astra",
                "gpt-6.1-terra",
                "gpt-6-luna"
            ]
        );
        assert_eq!(
            model_ids(get("gemini")),
            ["auto", "pro", "flash", "flash-lite"]
        );
        assert!(model_ids(get("aider")).is_empty());
        // Llama (llama.app) and Strata speak the OpenAI and Anthropic APIs: only the programs
        // that take an OpenAI-compatible or Anthropic base URL for one start are entered
        // (docs/wiki/pages/syntheses/local-models-per-agent.md); the others stay unchecked.
        // Every server where the program takes address and model for one start
        // (docs/wiki/pages/syntheses/local-models-per-agent.md, the table of the current state).
        let every = LocalServer::ALL.to_vec();
        for id in [
            "claude", "codex", "aider", "copilot", "omp", "pi", "opencode", "kimi", "qwen",
        ] {
            assert_eq!(servers(id), every, "{id}");
        }
        // Goose without Magnitude, which would answer an agent file's model name with another one.
        let goose: Vec<_> = every
            .iter()
            .copied()
            .filter(|server| *server != LocalServer::Magnitude)
            .collect();
        assert_eq!(servers("goose"), goose);
        assert!(servers("gemini").is_empty());
        // Evidenced as not startable against a local server from argv and env alone
        // (docs/wiki/pages/syntheses/local-models-per-agent.md).
        for id in [
            "antigravity",
            "cursor",
            "kiro",
            "crush",
            "forge",
            "kode",
            "cline",
            "vibe",
            "droid",
            "amp",
            "openclaw",
        ] {
            assert!(servers(id).is_empty(), "{id}");
        }
        // OpenClaw has no start flag for a model: nothing is offered.
        let openclaw = get("openclaw");
        assert!(openclaw.models.is_none() && openclaw.local.is_none());
        assert_eq!(openclaw.args, ["tui", "--local"]);
        // Every program with vendor models says how they go into the start.
        for agent in &agents {
            if !model_ids(agent).is_empty() {
                assert!(agent.model_args.is_some(), "{}", agent.id);
            }
        }

        // Efforts: Claude Code's `--effort` levels for every model but Haiku (not documented
        // there); Codex CLI's fallback list names none, its own model list does.
        let efforts = |id: &str| -> Vec<(String, Vec<String>)> {
            get(id)
                .models
                .iter()
                .flatten()
                .map(|model| (model.id.clone(), model.efforts.clone()))
                .collect()
        };
        let all = strings(&["low", "medium", "high", "xhigh", "max"]);
        assert_eq!(
            efforts("claude"),
            [
                ("fable".to_owned(), all.clone()),
                ("opus".to_owned(), all.clone()),
                ("sonnet".to_owned(), all),
                ("haiku".to_owned(), Vec::new()),
            ]
        );
        assert!(get("claude")
            .models
            .iter()
            .flatten()
            .all(|model| model.default_effort.is_none()));
        assert!(efforts("codex").iter().all(|(_, list)| list.is_empty()));
        assert_eq!(
            get("codex").effort_args.as_deref(),
            Some(&strings(&["-c", "model_reasoning_effort={effort}"])[..])
        );
        let claude = Agent::from_catalog(get("claude").clone());
        let launch = crate::start_model::launch(
            claude.profile.model_spec(),
            &crate::start_model::StartModel {
                source: crate::start_model::ModelSource::Provider,
                id: "opus".into(),
                effort: Some("xhigh".into()),
            },
            &Default::default(),
        )
        .unwrap();
        assert_eq!(
            launch.args,
            strings(&["--model", "opus", "--effort", "xhigh"])
        );

        // Claude Code against LM Studio: the documented variables, the base filled in.
        let claude = Agent::from_catalog(get("claude").clone());
        let launch = crate::start_model::launch(
            claude.profile.model_spec(),
            &crate::start_model::StartModel {
                source: crate::start_model::ModelSource::Lmstudio,
                id: "qwen/qwen3-8b".into(),
                effort: None,
            },
            &Default::default(),
        )
        .unwrap();
        assert_eq!(launch.args, strings(&["--model", "qwen/qwen3-8b"]));
        assert_eq!(
            launch.env,
            vec![
                // Empty on purpose: a real key must never go to the local port.
                ("ANTHROPIC_API_KEY".to_owned(), String::new()),
                (
                    "ANTHROPIC_AUTH_TOKEN".to_owned(),
                    "{key:lmstudio}".to_owned()
                ),
                (
                    "ANTHROPIC_BASE_URL".to_owned(),
                    "http://127.0.0.1:1234".to_owned()
                ),
                ("CLAUDE_CODE_ATTRIBUTION_HEADER".to_owned(), "0".to_owned()),
                (
                    "CLAUDE_CODE_SUBAGENT_MODEL".to_owned(),
                    "qwen/qwen3-8b".to_owned()
                ),
                (
                    "CLAUDE_CODE_SUBAGENT_MODEL_FORCE".to_owned(),
                    "1".to_owned()
                ),
            ]
        );
        // Llama (llama.app) and Strata: Claude Code's base has no /v1 (it appends /v1/messages),
        // the key is a placeholder, and the address in Settings is the one that goes in.
        for (source, token, base) in [
            (
                crate::start_model::ModelSource::Llamaapp,
                "llamaapp",
                "http://127.0.0.1:9931",
            ),
            (
                crate::start_model::ModelSource::Strata,
                "strata",
                "http://127.0.0.1:8080",
            ),
        ] {
            let launch = crate::start_model::launch(
                claude.profile.model_spec(),
                &crate::start_model::StartModel {
                    source,
                    id: "m".into(),
                    effort: None,
                },
                &Default::default(),
            )
            .unwrap();
            assert_eq!(launch.args, strings(&["--model", "m"]));
            assert_eq!(
                launch.env,
                vec![
                    ("ANTHROPIC_API_KEY".to_owned(), String::new()),
                    (
                        "ANTHROPIC_AUTH_TOKEN".to_owned(),
                        format!("{{key:{token}}}")
                    ),
                    ("ANTHROPIC_BASE_URL".to_owned(), base.to_owned()),
                    ("CLAUDE_CODE_ATTRIBUTION_HEADER".to_owned(), "0".to_owned()),
                    ("CLAUDE_CODE_SUBAGENT_MODEL".to_owned(), "m".to_owned()),
                    (
                        "CLAUDE_CODE_SUBAGENT_MODEL_FORCE".to_owned(),
                        "1".to_owned()
                    ),
                ]
            );
            // The OpenAI-compatible programs get the base with /v1; Codex builds a provider
            // for this start alone and, with `{base}`, follows a changed address.
            let codex = Agent::from_catalog(get("codex").clone());
            let launch = crate::start_model::launch(
                codex.profile.model_spec(),
                &crate::start_model::StartModel {
                    source,
                    id: "m".into(),
                    effort: None,
                },
                &Default::default(),
            )
            .unwrap();
            assert!(launch
                .args
                .contains(&format!("model_providers.{token}.base_url={base}/v1")));
            assert!(launch
                .args
                .contains(&format!("model_providers.{token}.wire_api=responses")));
            assert_eq!(launch.args.last().map(String::as_str), Some("m"));
            assert!(codex
                .profile
                .model_spec()
                .local
                .is_some_and(|local| local.get(source.server().unwrap()).unwrap().uses_base()));
            let aider = Agent::from_catalog(get("aider").clone());
            let launch = crate::start_model::launch(
                aider.profile.model_spec(),
                &crate::start_model::StartModel {
                    source,
                    id: "m".into(),
                    effort: None,
                },
                &Default::default(),
            )
            .unwrap();
            assert_eq!(
                launch.args[..6],
                strings(&[
                    "--model",
                    "openai/m",
                    "--weak-model",
                    "openai/m",
                    "--editor-model",
                    "openai/m"
                ])[..]
            );
            // The flags beat the user's .aider.conf.yml and a project's .env, which would
            // otherwise send the request to another server or with another key.
            assert_eq!(
                launch.args[6..8],
                strings(&["--openai-api-base", &format!("{base}/v1")])[..]
            );
            assert_eq!(launch.args[8], "--openai-api-key");
            assert_eq!(
                launch.env.get(..),
                Some(
                    &[
                        ("HANGAR_LOCAL_BASE".to_owned(), format!("{base}/v1")),
                        ("HANGAR_LOCAL_MODEL".to_owned(), "openai/m".to_owned()),
                    ][..]
                )
            );
        }
        // Unsloth: the key never goes into an argument; it is `{key}` in a variable, filled from
        // the keychain at the start, and the launch names the server as the key's owner.
        let unsloth = |agent: &Agent| {
            crate::start_model::launch(
                agent.profile.model_spec(),
                &crate::start_model::StartModel {
                    source: crate::start_model::ModelSource::Unsloth,
                    id: "m".into(),
                    effort: None,
                },
                &Default::default(),
            )
            .unwrap()
        };
        for id in ["claude", "codex"] {
            let launch = unsloth(&Agent::from_catalog(get(id).clone()));
            assert_eq!(
                launch.key,
                Some(crate::start_model::KeyOwner::Local(LocalServer::Unsloth)),
                "{id}"
            );
            assert!(launch.args.iter().all(|arg| !arg.contains("{key}")), "{id}");
            assert!(launch.env.iter().any(|(_, value)| value == "{key}"), "{id}");
        }
        let launch = unsloth(&claude);
        assert_eq!(launch.args, strings(&["--model", "m"]));
        assert!(launch.env.contains(&(
            "ANTHROPIC_BASE_URL".to_owned(),
            "http://127.0.0.1:8888".to_owned()
        )));
        assert!(launch
            .env
            .contains(&("ANTHROPIC_AUTH_TOKEN".to_owned(), "{key}".to_owned())));
        assert!(launch
            .env
            .contains(&("ANTHROPIC_API_KEY".to_owned(), String::new())));
        let launch = unsloth(&Agent::from_catalog(get("codex").clone()));
        assert!(launch
            .args
            .contains(&"model_providers.unsloth.base_url=http://127.0.0.1:8888/v1".to_owned()));
        assert!(launch
            .args
            .contains(&"model_providers.unsloth.env_key=UNSLOTH_API_KEY".to_owned()));
        assert_eq!(
            launch.env,
            vec![("UNSLOTH_API_KEY".to_owned(), "{key}".to_owned())]
        );
        // Magnitude: each API below /inference, a placeholder where a program wants a key.
        let magnitude = |id: &str| {
            crate::start_model::launch(
                Agent::from_catalog(get(id).clone()).profile.model_spec(),
                &crate::start_model::StartModel {
                    source: crate::start_model::ModelSource::Magnitude,
                    id: "hf:a/b/c.gguf".into(),
                    effort: None,
                },
                &Default::default(),
            )
            .unwrap()
        };
        let launch = magnitude("claude");
        assert_eq!(launch.args, strings(&["--model", "hf:a/b/c.gguf"]));
        for (name, value) in [
            (
                "ANTHROPIC_BASE_URL",
                "http://127.0.0.1:10100/inference/anthropic",
            ),
            ("ANTHROPIC_AUTH_TOKEN", "{key:magnitude}"),
            ("ANTHROPIC_API_KEY", ""),
        ] {
            assert!(
                launch.env.contains(&(name.to_owned(), value.to_owned())),
                "{name}"
            );
        }
        let launch = magnitude("codex");
        assert!(launch.args.contains(
            &"model_providers.magnitude.base_url=http://127.0.0.1:10100/inference/v1".to_owned()
        ));
        assert_eq!(
            launch.args.last().map(String::as_str),
            Some("hf:a/b/c.gguf")
        );
        assert_eq!(
            magnitude("aider").args,
            strings(&[
                "--model",
                "openai/hf:a/b/c.gguf",
                "--weak-model",
                "openai/hf:a/b/c.gguf",
                "--editor-model",
                "openai/hf:a/b/c.gguf",
                "--openai-api-base",
                "http://127.0.0.1:10100/inference/v1",
                "--openai-api-key",
                "magnitude",
            ])
        );
        // Aider's LM Studio base carries /v1.
        let aider = Agent::from_catalog(get("aider").clone());
        let launch = crate::start_model::launch(
            aider.profile.model_spec(),
            &crate::start_model::StartModel {
                source: crate::start_model::ModelSource::Lmstudio,
                id: "m".into(),
                effort: None,
            },
            &Default::default(),
        )
        .unwrap();
        assert_eq!(
            launch.args,
            strings(&[
                "--model",
                "lm_studio/m",
                "--weak-model",
                "lm_studio/m",
                "--editor-model",
                "lm_studio/m",
                "--set-env",
                "LM_STUDIO_API_BASE=http://127.0.0.1:1234/v1",
            ])
        );
        assert!(launch.env.contains(&(
            "LM_STUDIO_API_BASE".into(),
            "http://127.0.0.1:1234/v1".into()
        )));
        let ollama = |id: &str, model: &str| {
            let agent = Agent::from_catalog(get(id).clone());
            crate::start_model::launch(
                agent.profile.model_spec(),
                &crate::start_model::StartModel {
                    source: crate::start_model::ModelSource::Ollama,
                    id: model.into(),
                    effort: None,
                },
                &Default::default(),
            )
            .unwrap()
        };
        // Copilot CLI: the empty key is set, not left out.
        let copilot = ollama("copilot", "qwen3:8b");
        assert_eq!(
            copilot.args,
            strings(&["--model", "qwen3:8b", "--excluded-tools=task"])
        );
        assert!(copilot
            .env
            .contains(&("COPILOT_PROVIDERS_CONFIG".into(), String::new())));
        assert!(copilot
            .env
            .contains(&("COPILOT_PROVIDER_API_KEY".into(), "{key:}".into())));
        assert!(copilot.env.contains(&(
            "COPILOT_PROVIDER_BASE_URL".into(),
            "http://127.0.0.1:11434/v1".into()
        )));
        // Only these entries leave the address to the program, so they follow no address set in
        // Settings and the menu leaves them out then. A new entry without {base} must be named
        // here on purpose.
        let default_only: Vec<(&str, Vec<LocalServer>)> = agents
            .iter()
            .filter_map(|agent| {
                let servers = agent.local.as_ref()?.default_only();
                (!servers.is_empty()).then_some((agent.id.as_str(), servers))
            })
            .collect();
        assert_eq!(default_only, [("codex", both.clone())]);
        // Every other entry carries the address set in Settings.
        let set = {
            let mut set = crate::local_address::LocalAddresses::default();
            set.set(
                LocalServer::Ollama,
                crate::local_address::LocalAddress::parse("http://gpu-box.example:11434").ok(),
            );
            set
        };
        for agent in agents.iter().filter(|agent| {
            agent
                .local
                .as_ref()
                .is_some_and(|local| local.ollama.as_ref().is_some_and(|l| l.uses_base()))
        }) {
            let started = crate::start_model::launch(
                Agent::from_catalog(agent.clone()).profile.model_spec(),
                &crate::start_model::StartModel {
                    source: crate::start_model::ModelSource::Ollama,
                    id: "qwen3:8b".into(),
                    effort: None,
                },
                &set,
            )
            .unwrap();
            assert!(
                started
                    .args
                    .iter()
                    .chain(started.env.iter().map(|(_, value)| value))
                    .any(|text| text.starts_with("http://gpu-box.example:11434")
                        || text.contains("=http://gpu-box.example:11434")),
                "{}",
                agent.id
            );
            assert!(
                !format!("{started:?}").contains("127.0.0.1"),
                "{}",
                agent.id
            );
        }
    }

    #[test]
    fn invalid_model_fields_in_the_catalog_are_refused() {
        let base = "[[agent]]\nid='a'\nname='A'\ncommands=['a']\n";
        assert!(parse(&format!(
            "{base}models=[{{id='m',label='M'}}]\nmodel_args=['-m','{{model}}']\n"
        ))
        .is_ok());
        assert!(parse(&format!(
            "{base}models=[{{id='m',label='M',efforts=['low','max'],default_effort='low'}}]\nmodel_args=['-m','{{model}}']\neffort_args=['--effort={{effort}}']\n"
        ))
        .is_ok());
        // {model} only in an env value is enough.
        assert!(parse(&format!(
            "{base}local={{ollama={{env={{MODEL='{{model}}',HOST='{{base}}'}}}}}}\n"
        ))
        .is_ok());
        for bad in [
            // models without model_args.
            "models=[{id='m',label='M'}]\n",
            "models=[{id='m',label='M'}]\nmodel_args=['-m']\n",
            "models=[{id='m m',label='M'}]\nmodel_args=['-m','{model}']\n",
            "local={ollama={args=['-m']}}\n",
            // {model} in neither args nor env.
            "local={ollama={args=['-m'],env={HOST='{base}'}}}\n",
            "local={ollama={args=['{model}'],env={'1X'='a'}}}\n",
            "local={ollama={args=['{model}','{other}']}}\n",
            // Efforts without effort_args, bad efforts, a default outside the list.
            "models=[{id='m',label='M',efforts=['low']}]\nmodel_args=['-m','{model}']\n",
            "models=[{id='m',label='M',efforts=['Low']}]\nmodel_args=['-m','{model}']\neffort_args=['{effort}']\n",
            "models=[{id='m',label='M',efforts=['low'],default_effort='max'}]\nmodel_args=['-m','{model}']\neffort_args=['{effort}']\n",
            "models=[{id='m',label='M',efforts=['low']}]\nmodel_args=['-m','{model}']\neffort_args=['--effort']\n",
        ] {
            assert!(
                matches!(
                    parse(&format!("{base}{bad}")),
                    Err(CatalogError::Invalid { .. })
                ),
                "{bad:?} should have been rejected"
            );
        }
        assert!(matches!(
            parse(&format!("{base}models=[{{id='m'}}]\n")),
            Err(CatalogError::Parse(_))
        ));
    }

    #[test]
    fn model_fields_follow_the_program_and_a_profile_replaces_them() {
        let mut entry = catalog("claude", &["claude"]);
        entry.models = Some(vec![ModelOption {
            id: "opus".into(),
            label: "Opus".into(),
            efforts: strings(&["low", "high"]),
            default_effort: None,
        }]);
        entry.model_args = Some(strings(&["--model", "{model}"]));
        entry.effort_args = Some(strings(&["--effort", "{effort}"]));
        entry.local = Some(LocalSpecs {
            ollama: Some(crate::start_model::LocalLaunch {
                args: strings(&["--model", "{model}"]),
                env: Default::default(),
                adapter: None,
                note: None,
            }),
            lmstudio: None,
            llamaapp: None,
            strata: None,
            unsloth: None,
            magnitude: None,
        });
        // Same program, nothing of its own: the catalog's fields.
        let merged = merge(vec![user("claude", "claude")], vec![entry.clone()]);
        let view = merged[0].view(None, None);
        assert_eq!(view.models.len(), 1);
        assert_eq!(view.local_sources, [LocalServer::Ollama]);
        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(
            json["models"],
            serde_json::json!([{ "id": "opus", "label": "Opus", "efforts": ["low", "high"] }])
        );
        assert_eq!(json["localSources"], serde_json::json!(["ollama"]));
        assert_eq!(json["remoteSources"], serde_json::json!([]));
        assert_eq!(json["remoteEfforts"], serde_json::json!([]));
        // The profile's own list replaces the catalog's; effort_args still come from the catalog.
        let mut own = user("claude", "claude");
        own.models = Some(vec![ModelOption {
            id: "sonnet".into(),
            label: "Sonnet".into(),
            efforts: strings(&["max"]),
            default_effort: None,
        }]);
        let merged = merge(vec![own], vec![entry.clone()]);
        let view = merged[0].view(None, None);
        assert_eq!(view.models[0].id, "sonnet");
        assert_eq!(view.models[0].efforts, ["max"]);
        // A profile that turns effort_args off offers no efforts.
        let mut off = user("claude", "claude");
        off.effort_args = Some(Vec::new());
        let merged = merge(vec![off], vec![entry.clone()]);
        assert!(merged[0].view(None, None).models[0].efforts.is_empty());
        // Another program inherits nothing.
        let merged = merge(vec![user("claude", "my-wrapper")], vec![entry]);
        let view = merged[0].view(None, None);
        assert!(view.models.is_empty() && view.local_sources.is_empty());
    }

    #[test]
    fn team_capable_comes_from_the_capabilities_alone() {
        let mut agent = Agent::from_catalog(catalog("any-agent", &["any"]));
        let view = |agent: &Agent| serde_json::to_value(agent.view(None, None)).unwrap();
        assert_eq!(view(&agent)["teamCapable"], false);
        // Blocking and per-session hooks without a format Hangar can write: not yet.
        agent.capabilities = Capabilities {
            pre_edit_block: true,
            context_inject: false,
            per_session_config: true,
            hook_format: None,
            measured: true,
            min_version: None,
            version_gap: None,
        };
        assert_eq!(view(&agent)["teamCapable"], false);
        // A format alone is not enough either.
        agent.capabilities = Capabilities {
            pre_edit_block: false,
            context_inject: false,
            per_session_config: true,
            hook_format: Some(HookFormat::ClaudeSettings),
            measured: true,
            min_version: None,
            version_gap: None,
        };
        assert_eq!(view(&agent)["teamCapable"], false);
        agent.capabilities.pre_edit_block = true;
        assert_eq!(view(&agent)["teamCapable"], true);
        assert_eq!(
            agent.capabilities.gate_format(),
            Some(HookFormat::ClaudeSettings)
        );
    }

    #[test]
    fn hook_format_parses_and_knows_its_own_arguments() {
        let base = "[[agent]]
id='x'
name='X'
commands=['x']
";
        let with_format = format!(
            "{base}capabilities = {{ pre_edit_block = true, per_session_config = true, hook_format = 'claude_settings', measured = true }}
"
        );
        let caps = parse(&with_format).unwrap()[0].capabilities;
        assert_eq!(caps.gate_format(), Some(HookFormat::ClaudeSettings));
        let unknown = format!(
            "{base}capabilities = {{ hook_format = 'other_cli' }}
"
        );
        assert!(parse(&unknown).is_err());
        let args = |list: &[&str]| list.iter().map(|a| (*a).to_owned()).collect::<Vec<_>>();
        let none = BTreeMap::new();
        let format = HookFormat::ClaudeSettings;
        assert!(format.conflicts_with(&args(&["--settings", "user.json"]), &none, &[]));
        assert!(format.conflicts_with(&args(&["--settings=user.json"]), &none, &[]));
        assert!(!format.conflicts_with(&args(&["--model", "x"]), &none, &[]));
        for (name, format) in [
            ("qwen_system_settings", HookFormat::QwenSystemSettings),
            ("gemini_project_settings", HookFormat::GeminiProjectSettings),
            ("vibe_hooks", HookFormat::VibeHooks),
            ("crush_plugin", HookFormat::CrushPlugin),
            ("antigravity_hooks", HookFormat::AntigravityHooks),
            ("kode_plugin", HookFormat::KodePlugin),
            ("goose_plugin", HookFormat::GoosePlugin),
            ("openclaw_plugin", HookFormat::OpenclawPlugin),
            ("cline_hook", HookFormat::ClineHook),
            ("kimi_user_config", HookFormat::KimiUserConfig),
            ("copilot_plugin", HookFormat::CopilotPlugin),
            ("codex_config_flags", HookFormat::CodexConfigFlags),
            ("pi_extension", HookFormat::PiExtension),
            ("omp_extension", HookFormat::OmpExtension),
            ("opencode_plugin", HookFormat::OpencodePlugin),
            ("droid_settings", HookFormat::DroidSettings),
            ("cursor_plugin", HookFormat::CursorPlugin),
        ] {
            let text = format!(
                "{base}capabilities = {{ pre_edit_block = true, per_session_config = true, hook_format = '{name}', measured = true }}
"
            );
            assert_eq!(
                parse(&text).unwrap()[0].capabilities.gate_format(),
                Some(format)
            );
        }
    }

    #[test]
    fn a_profile_variable_for_the_settings_file_conflicts() {
        let env = |name: &str| BTreeMap::from([(name.to_owned(), "x".to_owned())]);
        let none: Vec<String> = Vec::new();
        assert!(HookFormat::QwenSystemSettings.conflicts_with(
            &none,
            &env("QWEN_CODE_SYSTEM_SETTINGS_PATH"),
            &[]
        ));
        assert!(HookFormat::GeminiProjectSettings.conflicts_with(
            &["--skip-trust".to_owned()],
            &BTreeMap::new(),
            &[]
        ));
        for (format, arg) in [
            (HookFormat::QwenSystemSettings, "--bare"),
            (HookFormat::QwenSystemSettings, "--safe-mode"),
            (HookFormat::CrushPlugin, "--cwd=elsewhere"),
            (HookFormat::CrushPlugin, "--clean"),
            (HookFormat::AntigravityHooks, "--server"),
            (HookFormat::KodePlugin, "--cwd"),
            (HookFormat::ClineHook, "--zen"),
            (HookFormat::ClineHook, "--data-dir=x"),
        ] {
            assert!(
                format.conflicts_with(&[arg.to_owned()], &BTreeMap::new(), &[]),
                "{arg}"
            );
        }
        // OpenClaw only in its local mode, where the run sees the session's variables.
        for (args, conflict) in [
            (vec!["tui", "--local"], false),
            (vec!["chat"], false),
            (vec!["tui"], true),
            (vec!["tui", "--local", "--profile", "x"], true),
        ] {
            let args: Vec<String> = args.into_iter().map(str::to_owned).collect();
            assert_eq!(
                HookFormat::OpenclawPlugin.conflicts_with(&args, &BTreeMap::new(), &[]),
                conflict,
                "{args:?}"
            );
        }
        assert!(!HookFormat::CrushPlugin.conflicts_with(
            &["--continue".to_owned()],
            &BTreeMap::new(),
            &[]
        ));
        assert!(!HookFormat::QwenSystemSettings.conflicts_with(
            &none,
            &env("GEMINI_CLI_SYSTEM_SETTINGS_PATH"),
            &[]
        ));
        // Plugin folders add up; the user's own never conflict.
        let own = vec!["--plugin-dir".to_owned(), "mine".to_owned()];
        assert!(!HookFormat::CopilotPlugin.conflicts_with(&own, &BTreeMap::new(), &[]));
        // A user's own Codex hooks override sets the key Hangar's layer sets; other overrides
        // do not touch it.
        let codex = |list: &[&str]| {
            let args: Vec<String> = list.iter().map(|a| (*a).to_owned()).collect();
            HookFormat::CodexConfigFlags.conflicts_with(&args, &BTreeMap::new(), &[])
        };
        assert!(codex(&["-c", "hooks.PreToolUse=[]"]));
        assert!(codex(&["--config", " hooks = {}"]));
        assert!(codex(&["--config=hooks.PreToolUse.0.matcher='x'"]));
        assert!(!codex(&["-c", "hooks.PostToolUse=[]"]));
        assert!(!codex(&["-c", "model=\"o3\"", "resume", "--last"]));
        assert!(!codex(&["-c", "hooks_extra=1"]));
        assert!(!codex(&["-c"]));
        assert!(!codex(&["hooks.PreToolUse=[]"]));
    }

    #[test]
    fn the_plugin_formats_know_what_takes_their_place() {
        let args = |list: &[&str]| list.iter().map(|a| (*a).to_owned()).collect::<Vec<_>>();
        let none = BTreeMap::new();
        // Pi loads every `-e`, the user's own and `--no-extensions` included.
        assert!(!HookFormat::PiExtension.conflicts_with(
            &args(&["-e", "mine.ts", "-ne"]),
            &none,
            &[]
        ));
        // Oh My Pi refuses its allowlist next to `-e`.
        let omp = HookFormat::OmpExtension;
        assert!(omp.conflicts_with(&args(&["--trusted-extension", "/x.ts"]), &none, &[]));
        assert!(omp.conflicts_with(&args(&["--trusted-extension=/x.ts"]), &none, &[]));
        assert!(!omp.conflicts_with(&args(&["-e", "mine.ts"]), &none, &[]));
        // OpenCode: the profile's own inline configuration would be replaced, whether a plain or
        // a keychain variable; its own configuration folder adds up.
        let opencode = HookFormat::OpencodePlugin;
        let inline = BTreeMap::from([("OPENCODE_CONFIG_CONTENT".to_owned(), "{}".to_owned())]);
        assert!(opencode.conflicts_with(&[], &inline, &[]));
        assert!(opencode.conflicts_with(&[], &none, &["OPENCODE_CONFIG_CONTENT".to_owned()]));
        let folder = BTreeMap::from([("OPENCODE_CONFIG_DIR".to_owned(), "x".to_owned())]);
        assert!(!opencode.conflicts_with(&[], &folder, &[]));
        assert!(!opencode.conflicts_with(&args(&["--continue"]), &none, &[]));
        // A keychain variable counts like a plain one for the settings formats too.
        let secret = ["QWEN_CODE_SYSTEM_SETTINGS_PATH".to_owned()];
        assert!(HookFormat::QwenSystemSettings.conflicts_with(&[], &none, &secret));
        // Droid: a second settings file; how two combine is not known.
        let droid = HookFormat::DroidSettings;
        let kimi = HookFormat::KimiUserConfig;
        for option in [
            "-w",
            "-wname",
            "-cw",
            "-yw",
            "--worktree",
            "--environment",
            "--environment-cwd=x",
        ] {
            assert!(
                kimi.conflicts_with(&args(&[option]), &none, &[]),
                "{option}"
            );
        }
        assert!(kimi.conflicts_with(&[], &none, &["KIMI_CODE_HOME".to_owned()]));
        for option in ["--continue", "-c", "-y", "--add-dir=w"] {
            assert!(
                !kimi.conflicts_with(&args(&[option]), &none, &[]),
                "{option}"
            );
        }
        assert!(droid.conflicts_with(&args(&["--settings", "a.json"]), &none, &[]));
        assert!(droid.conflicts_with(&args(&["--settings=a.json"]), &none, &[]));
        assert!(!droid.conflicts_with(&args(&["--resume"]), &none, &[]));
    }
}
