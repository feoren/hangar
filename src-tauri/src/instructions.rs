//! Global agent instructions (`HANGAR.md`) and first prompts handed to an agent at its start.
//!
//! `HANGAR.md` lives in Hangar's config folder next to `profiles.toml`. When the window turns it on,
//! every start of an agent whose catalog entry has `instruction_args` gets the file's content the
//! way that program takes extra instructions (Claude Code `--append-system-prompt`, Codex CLI
//! `-c developer_instructions=...`, Aider `--read`); the user's repositories stay untouched. A first
//! prompt (`prompt_args`) is the user message an interactive start begins with, such as the
//! upstream check of a fresh worktree session. Which agent takes what, and the evidence:
//! docs/wiki/pages/syntheses/agent-instructions.md.
//!
//! A project may hold a `HANGAR.md` of its own ([`project_file`], ADR 0033): it follows the global
//! one through the same arguments, behind the same switch, so there is one way for both.

use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::persist::{create_private_dir, write_atomic};

pub const FILE_NAME: &str = "HANGAR.md";

/// Written when the file is opened for the first time. Everything inside `<!-- -->` stays out of
/// what the agents get, so the template alone adds nothing; the user writes below it.
pub const DEFAULT_TEXT: &str = "<!--
HANGAR.md: Hangar hands this file to every agent it starts (where the program supports it) as an extra
instruction, like AGENTS.md or CLAUDE.md, without touching your repositories. Comments like this one
are left out, so nothing is sent until you write your instructions below it. Switch it off in
Settings > Programs.

No secrets here: the text is handed to the agents on their command line, which other programs
running as you can read.

Examples:
- Answer in English and keep summaries short.
- Run the project's tests before you say a change is done.
- Never commit or push unless I ask for it.
-->

";

/// Placeholders in `instruction_args`: the text itself, the text as a TOML string (for
/// `key=value` overrides that parse their value as TOML), the path of `HANGAR.md`.
pub const TEXT: &str = "{text}";
pub const TOML_TEXT: &str = "{toml_text}";
pub const FILE: &str = "{file}";
const INSTRUCTION_PLACEHOLDERS: [&str; 3] = [TEXT, TOML_TEXT, FILE];

/// Placeholder in `prompt_args`.
pub const PROMPT: &str = "{prompt}";

/// Placeholder in `agent_args`.
pub const AGENT: &str = "{agent}";

/// Most UTF-16 units a whole command line may take: Windows' 32 767 including the terminating
/// zero. Checked on the fully quoted line with every argument of the start (gate options
/// included); when the instructions would push it over, they are left out with a logged warning,
/// never cut in the middle. The same limit applies on macOS and Linux, so a file behaves alike
/// everywhere.
pub const COMMAND_LINE_MAX: usize = 32_766;

/// Larger files are not read at all: they could never fit into [`COMMAND_LINE_MAX`], and Aider's
/// `--read` should not get a file of that size by accident either.
const MAX_FILE_BYTES: u64 = 256 * 1024;

/// What a start may add to an agent's command line, as named by the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StartPrompt {
    /// The session starts in a worktree Hangar has just created: check the base branch upstream.
    Worktree,
    /// The skills area asks the agent to write a new skill ([`crate::skills`]).
    SkillCreate,
    /// ... to revise the skill named in the request.
    SkillRevise,
    /// ... to bring the named skill up to date with its source.
    SkillUpdate,
}

impl StartPrompt {
    /// The prompts that name a skill folder: `{dir}` and, for all but the first, `{skill}`.
    pub fn is_skill(self) -> bool {
        !matches!(self, Self::Worktree)
    }
}

/// Placeholders in the skill prompts: the skill's name and the program's skill folder.
pub const SKILL: &str = "{skill}";
pub const SKILL_DIR: &str = "{dir}";

/// The texts of [`StartPrompt`], from the `[start_prompts]` table of the agent catalog.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartPrompts {
    pub worktree: String,
    pub skill_create: String,
    pub skill_revise: String,
    pub skill_update: String,
}

impl StartPrompts {
    pub fn text(&self, prompt: StartPrompt) -> &str {
        match prompt {
            StartPrompt::Worktree => &self.worktree,
            StartPrompt::SkillCreate => &self.skill_create,
            StartPrompt::SkillRevise => &self.skill_revise,
            StartPrompt::SkillUpdate => &self.skill_update,
        }
    }

    /// Every text, for the checks of the catalog.
    pub fn all(&self) -> [&str; 4] {
        [
            &self.worktree,
            &self.skill_create,
            &self.skill_revise,
            &self.skill_update,
        ]
    }

    /// `prompt`'s text with the skill placeholders filled: `skill` (a checked skill name) and
    /// `dir` (the program's skill folder as written for the agent, such as `~/.claude/skills`).
    pub fn filled(&self, prompt: StartPrompt, skill: &str, dir: &str) -> String {
        fill(self.text(prompt), &[(SKILL, skill), (SKILL_DIR, dir)])
    }
}

/// The content of `HANGAR.md` that reaches an agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Instructions {
    /// Without comments and surrounding blank space; never empty.
    pub text: String,
    /// The files the text comes from, the global one first; `{file}` names each of them.
    pub paths: Vec<PathBuf>,
}

/// Most folders [`project_levels`] climbs looking for the repository root.
const MAX_PROJECT_LEVELS: usize = 32;

/// The folders from `folder` up to the nearest one that holds `.git` (a repository root, or a
/// worktree's own root); outside a repository only the folder itself. The last one is the project
/// root, whose `HANGAR.md` counts ([`project_file`]); setup markers count on every level
/// (`project_setup.rs`).
pub fn project_levels(folder: &Path) -> Vec<PathBuf> {
    // A `.git` that is a link to a share is no root: `exists` would follow it there.
    levels_until(folder, |level| {
        matches!(
            crate::no_links::reach(&level.join(".git")),
            crate::no_links::Reach::Present(_)
        )
    })
}

/// [`project_levels`] with the test for a repository root passed in.
fn levels_until(folder: &Path, is_root: impl Fn(&Path) -> bool) -> Vec<PathBuf> {
    let mut levels = Vec::new();
    for level in folder.ancestors().take(MAX_PROJECT_LEVELS) {
        levels.push(level.to_path_buf());
        if is_root(level) {
            return levels;
        }
    }
    levels.truncate(1);
    levels
}

/// The project's `HANGAR.md` for a session working in `cwd`: the one at the project root, the last
/// of [`project_levels`], never the global file `global` itself. Only the root's file counts, so
/// the start hands over exactly the file the setup dialog and the review show; a `HANGAR.md` in a
/// subfolder is never read. Outside a repository the root is `cwd` itself, so a stray file in the
/// home folder never reaches every session below it.
pub fn project_file(cwd: &Path, global: &Path) -> Option<PathBuf> {
    let global = crate::git::path_key(global);
    project_levels(cwd)
        .pop()
        .map(|root| root.join(FILE_NAME))
        // `is_file` would follow a link to a share; one that leads there is no file.
        .filter(|path| {
            matches!(crate::no_links::reach(path),
                crate::no_links::Reach::Present(meta) if meta.is_file())
        })
        .filter(|path| crate::git::path_key(path) != global)
}

/// The global and the project's instructions as one: the texts with a blank line between, the
/// global one first, and both files for `{file}`.
pub fn combine(
    global: Option<Instructions>,
    project: Option<Instructions>,
) -> Option<Instructions> {
    match (global, project) {
        (Some(global), Some(project)) => Some(Instructions {
            text: format!("{}\n\n{}", global.text, project.text),
            paths: global.paths.into_iter().chain(project.paths).collect(),
        }),
        (one, None) | (None, one) => one,
    }
}

/// Why instructions or a first prompt were left out of a start.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum Skipped {
    #[error(
        "the command line would take {0} characters, more than the {COMMAND_LINE_MAX} allowed"
    )]
    TooLong(usize),
    #[error("the program is a cmd.exe launcher, which cannot pass these characters on safely")]
    Launcher,
}

/// Path of `HANGAR.md` in `dir`. If it is missing, it is created from [`DEFAULT_TEXT`]; an existing
/// file stays untouched.
pub fn ensure_file(dir: &Path) -> io::Result<PathBuf> {
    let path = dir.join(FILE_NAME);
    if !path.exists() {
        create_private_dir(dir)?;
        write_atomic(&path, DEFAULT_TEXT.as_bytes())?;
    }
    Ok(path)
}

/// The instructions in `path`, `None` when the file is missing, unreadable, too large, not UTF-8
/// or has nothing left once comments are removed. Problems other than a missing file are logged:
/// the start goes on without the instructions.
pub fn read(path: &Path) -> Option<Instructions> {
    match read_text(path) {
        Ok(Some(raw)) => {
            let Some(text) = strip_comments(raw.trim_start_matches('\u{feff}')) else {
                eprintln!(
                    "hangar: {} not used: comments nested deeper than {MAX_COMMENT_ROUNDS} levels",
                    path.display()
                );
                return None;
            };
            let text = text.trim().to_owned();
            (!text.is_empty()).then(|| Instructions {
                text,
                paths: vec![path.to_path_buf()],
            })
        }
        Ok(None) => None,
        Err(error) => {
            eprintln!("hangar: {} not used: {error}", path.display());
            None
        }
    }
}

fn read_text(path: &Path) -> io::Result<Option<String>> {
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(io::Error::other(format!(
            "larger than {} KiB",
            MAX_FILE_BYTES / 1024
        )));
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "not UTF-8 text"))
}

/// `text` without its HTML comments, removed until none is left: `<!<!-- a -->-- b -->` loses its
/// inner comment first and then the one that leaves, so the result never holds a comment and the
/// function gives the same text when run again. What the review shows, what a copy holds and what
/// [`read`] hands over therefore agree. An unclosed `<!--` is kept as written, so a typo never
/// swallows the rest of the file unnoticed.
///
/// `None` when a comment is still left after [`MAX_COMMENT_ROUNDS`] rounds: such a text hides
/// content in nested comments on purpose, so it is neither shown as passed nor handed over.
pub fn strip_comments(text: &str) -> Option<String> {
    let mut current = text.to_owned();
    for _ in 0..MAX_COMMENT_ROUNDS {
        let next = strip_once(&current);
        if next == current {
            return Some(current);
        }
        current = next;
    }
    (!holds_comment(&current)).then_some(current)
}

/// Rounds [`strip_comments`] takes at most; each round is one pass over the text.
pub const MAX_COMMENT_ROUNDS: usize = 8;

/// Whether `text` still holds a `<!--` with a `-->` after it.
fn holds_comment(text: &str) -> bool {
    text.find("<!--")
        .is_some_and(|start| text[start + 4..].contains("-->"))
}

fn strip_once(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("<!--") {
        let Some(length) = rest[start + 4..].find("-->") else {
            break;
        };
        out.push_str(&rest[..start]);
        rest = &rest[start + 4 + length + 3..];
    }
    out.push_str(rest);
    out
}

/// `instruction_args` must name exactly one of the placeholders, once; `prompt_args` must name
/// [`PROMPT`] once. Checked when the catalog is read.
pub fn check_args(
    instruction_args: Option<&[String]>,
    prompt_args: Option<&[String]>,
) -> Result<(), &'static str> {
    let count = |args: &[String], names: &[&str]| -> usize {
        args.iter()
            .map(|arg| {
                names
                    .iter()
                    .map(|name| arg.matches(name).count())
                    .sum::<usize>()
            })
            .sum()
    };
    if instruction_args.is_some_and(|args| count(args, &INSTRUCTION_PLACEHOLDERS) != 1) {
        return Err("instruction_args needs exactly one {text}, {toml_text} or {file}");
    }
    if prompt_args.is_some_and(|args| count(args, &[PROMPT]) != 1) {
        return Err("prompt_args needs {prompt} exactly once");
    }
    Ok(())
}

/// `spec` with the instructions filled in. A spec that names the file comes once per file
/// (`--read global --read project`); one that carries the text comes once.
pub fn instruction_args(spec: &[String], instructions: &Instructions) -> Vec<String> {
    if !is_inline(spec) {
        return instructions
            .paths
            .iter()
            .flat_map(|path| {
                let file = path.to_string_lossy();
                spec.iter()
                    .map(|arg| fill(arg, &[(FILE, file.as_ref())]))
                    .collect::<Vec<_>>()
            })
            .collect();
    }
    let toml_text = toml::Value::String(instructions.text.clone()).to_string();
    let values = [
        (TOML_TEXT, toml_text.as_str()),
        (TEXT, instructions.text.as_str()),
    ];
    spec.iter().map(|arg| fill(arg, &values)).collect()
}

/// `agent_args` must name [`AGENT`] exactly once. Checked when the catalog is read.
pub fn check_agent_args(agent_args: Option<&[String]>) -> Result<(), &'static str> {
    let count = |args: &[String]| {
        args.iter()
            .map(|arg| arg.matches(AGENT).count())
            .sum::<usize>()
    };
    if agent_args.is_some_and(|args| count(args) != 1) {
        return Err("agent_args needs {agent} exactly once");
    }
    Ok(())
}

/// `spec` with the sub-agent's name filled in; the name was checked with
/// [`crate::agent_defs::valid_name`], so it passes a cmd.exe launcher as it is.
pub fn agent_args(spec: &[String], name: &str) -> Vec<String> {
    spec.iter().map(|arg| fill(arg, &[(AGENT, name)])).collect()
}

/// `spec` with the first prompt filled in.
pub fn prompt_args(spec: &[String], prompt: &str) -> Vec<String> {
    spec.iter()
        .map(|arg| fill(arg, &[(PROMPT, prompt)]))
        .collect()
}

/// `arg` with every placeholder replaced in one pass from left to right. A value is never
/// scanned again: `HANGAR.md` or a prompt that mentions `{file}` stays as written.
pub(crate) fn fill(arg: &str, values: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(arg.len());
    let mut rest = arg;
    while !rest.is_empty() {
        match values.iter().find(|(name, _)| rest.starts_with(name)) {
            Some((name, value)) => {
                out.push_str(value);
                rest = &rest[name.len()..];
            }
            None => {
                let mut chars = rest.chars();
                if let Some(c) = chars.next() {
                    out.push(c);
                }
                rest = chars.as_str();
            }
        }
    }
    out
}

/// The instructions of `HANGAR.md` (`file`, read from `path`) with Hangar's own `hint` after them,
/// such as the line on `hangar-send` for a project with partners (ADR 0012). The hint rides along
/// only where `HANGAR.md` is on (the caller passes nothing otherwise) and the program takes the
/// text inline: a program that reads the file (`{file}`) would not see it.
pub fn with_hint(
    file: Option<Instructions>,
    hint: Option<&str>,
    path: &Path,
    spec: &[String],
) -> Option<Instructions> {
    let Some(hint) = hint.filter(|_| is_inline(spec)) else {
        return file;
    };
    Some(match file {
        Some(file) => Instructions {
            text: format!("{}\n\n{hint}", file.text),
            paths: file.paths,
        },
        None => Instructions {
            text: hint.to_owned(),
            paths: vec![path.to_path_buf()],
        },
    })
}

/// `spec` hands over the file's text itself rather than its path.
fn is_inline(spec: &[String]) -> bool {
    spec.iter()
        .any(|arg| arg.contains(TEXT) || arg.contains(TOML_TEXT))
}

/// [`Skipped::Launcher`] when `program` runs through cmd.exe and the arguments cannot pass it
/// ([`crate::batch`]): always for a `spec` that carries the file's text (a Markdown file nearly
/// always holds line breaks or quotes, and whether one text passes must not decide from start to
/// start), otherwise when an argument holds a character cmd.exe would interpret. Such a start goes
/// on without these arguments instead of failing.
pub fn check_launcher(
    program: &Path,
    spec: &[String],
    args: Vec<String>,
) -> Result<Vec<String>, Skipped> {
    if crate::batch::is_batch(program)
        && (is_inline(spec) || !args.iter().all(|arg| crate::batch::argument_ok(arg)))
    {
        return Err(Skipped::Launcher);
    }
    Ok(args)
}

/// Whether `HANGAR.md` reaches a program, for Settings ([`crate::agent_catalog::ProfileView`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstructionsReach {
    /// The program takes no instructions from Hangar.
    None,
    /// It gets them (or would, once installed).
    Yes,
    /// It takes them, but the copy found is a cmd.exe launcher (npm's `codex.cmd`) that cannot
    /// carry the text ([`check_launcher`]).
    Launcher,
}

/// [`InstructionsReach`] of a program with the catalog's `spec`, started as `program` (`None`:
/// not installed).
pub fn reach(spec: Option<&[String]>, program: Option<&Path>) -> InstructionsReach {
    match spec {
        None => InstructionsReach::None,
        Some(spec) if program.is_some_and(crate::batch::is_batch) && is_inline(spec) => {
            InstructionsReach::Launcher
        }
        Some(_) => InstructionsReach::Yes,
    }
}

/// Length in UTF-16 units of the command line Windows builds from `program` and `args`, quoted the
/// way the C runtime parses it back (Rust's std and portable-pty quote the same way): an argument
/// with a blank, a tab or a quote, or an empty one, goes in quotes; a quote gets a backslash, and
/// the backslashes before a quote or the closing quote are doubled.
pub fn command_line_units(program: &str, args: &[String]) -> usize {
    std::iter::once(program)
        .chain(args.iter().map(String::as_str))
        .map(quoted_units)
        .sum::<usize>()
        // The blanks between the parts.
        + args.len()
}

fn quoted_units(arg: &str) -> usize {
    let plain = arg.encode_utf16().count();
    if !arg.is_empty() && !arg.contains([' ', '\t', '"']) {
        return plain;
    }
    let mut extra = 2;
    let mut backslashes = 0;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                extra += backslashes + 1;
                backslashes = 0;
            }
            _ => backslashes = 0,
        }
    }
    plain + extra + backslashes
}

/// [`Skipped::TooLong`] when the start's whole command line ([`command_line_units`]) would not fit
/// into [`COMMAND_LINE_MAX`].
pub fn check_length(program: &str, args: &[String]) -> Result<(), Skipped> {
    let units = command_line_units(program, args);
    if units > COMMAND_LINE_MAX {
        return Err(Skipped::TooLong(units));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    fn instructions(text: &str) -> Instructions {
        Instructions {
            text: text.to_owned(),
            paths: vec![PathBuf::from("/config/HANGAR.md")],
        }
    }

    #[test]
    fn agent_args_name_the_agent_once() {
        let spec = strings(&["--agent", "{agent}"]);
        assert_eq!(check_agent_args(Some(&spec)), Ok(()));
        assert_eq!(check_agent_args(None), Ok(()));
        assert!(check_agent_args(Some(&strings(&["--agent"]))).is_err());
        assert!(check_agent_args(Some(&strings(&["{agent}", "{agent}"]))).is_err());
        assert_eq!(
            agent_args(&spec, "backend"),
            strings(&["--agent", "backend"])
        );
        assert_eq!(
            agent_args(&strings(&["--agent={agent}"]), "code-reviewer"),
            strings(&["--agent=code-reviewer"])
        );
    }

    #[test]
    fn comments_are_left_out_and_an_unclosed_one_is_kept() {
        let strip = |text: &str| strip_comments(text).unwrap();
        assert_eq!(strip("a<!-- x -->b<!--y-->c"), "abc");
        assert_eq!(strip("a <!-- open"), "a <!-- open");
        assert_eq!(strip("no comment"), "no comment");
        assert_eq!(strip("<!--\nmulti\nline\n-->\nrule"), "\nrule");
        // A comment that only forms once another is gone is removed as well, and a second run
        // changes nothing.
        let nested = "Rules.<!<!-- a -->-- b -->";
        assert_eq!(strip(nested), "Rules.");
        let deep = "x<!<!<!-- a -->-- b -->-- c -->y";
        assert_eq!(strip(deep), "xy");
        for text in [nested, deep, "a <!-- open", "<!-- x -->-->"] {
            let once = strip(text);
            assert_eq!(strip(&once), once, "{text}");
        }
    }

    #[test]
    fn comments_nested_too_deep_hide_the_whole_text() {
        // Depth 8 is removed whole; one level more leaves a comment and the text is refused.
        let nested = |depth: usize| {
            format!(
                "Rules.{}<!-- a -->{}",
                "<!".repeat(depth - 1),
                "-- b -->".repeat(depth - 1)
            )
        };
        assert_eq!(
            strip_comments(&nested(MAX_COMMENT_ROUNDS)).as_deref(),
            Some("Rules.")
        );
        assert_eq!(strip_comments(&nested(MAX_COMMENT_ROUNDS + 1)), None);
        // A deep and long text stays quick: eight passes at most.
        let huge = nested(10_000);
        let started = std::time::Instant::now();
        assert_eq!(strip_comments(&huge), None);
        assert!(started.elapsed() < std::time::Duration::from_millis(100));
        // A global HANGAR.md like that is treated as missing.
        let tmp = TempDir::new("instructions-nested");
        let path = tmp.path().join(FILE_NAME);
        std::fs::write(&path, nested(MAX_COMMENT_ROUNDS + 1)).unwrap();
        assert_eq!(read(&path), None);
    }

    #[test]
    fn the_template_alone_adds_nothing() {
        let tmp = TempDir::new("instructions-template");
        let path = ensure_file(tmp.path()).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), DEFAULT_TEXT);
        assert_eq!(read(&path), None);
        // An edited file is never overwritten.
        std::fs::write(&path, "Use tabs.").unwrap();
        assert_eq!(ensure_file(tmp.path()).unwrap(), path);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "Use tabs.");
    }

    #[test]
    fn missing_empty_and_filled_files() {
        let tmp = TempDir::new("instructions-read");
        let path = tmp.path().join(FILE_NAME);
        assert_eq!(read(&path), None);
        std::fs::write(&path, "  \n\n").unwrap();
        assert_eq!(read(&path), None);
        std::fs::write(&path, "\u{feff}<!-- note -->\nUse tabs.\n").unwrap();
        assert_eq!(read(&path), Some(instructions_at("Use tabs.", &path)));
        std::fs::write(&path, vec![b'a'; 300 * 1024]).unwrap();
        assert_eq!(read(&path), None);
        std::fs::write(&path, [0xff, 0xfe, 0x41]).unwrap();
        assert_eq!(read(&path), None);
    }

    fn instructions_at(text: &str, path: &Path) -> Instructions {
        Instructions {
            text: text.to_owned(),
            paths: vec![path.to_path_buf()],
        }
    }

    #[test]
    fn only_the_project_root_file_counts() {
        let tmp = TempDir::new("instructions-project");
        let repo = tmp.path().join("repo");
        let deep = repo.join("src").join("ui");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        let global = tmp.path().join("config").join(FILE_NAME);
        assert_eq!(project_file(&deep, &global), None);
        // A file in a subfolder never counts: only the root's, the one the dialogs show.
        std::fs::write(repo.join("src").join(FILE_NAME), "Src rules.").unwrap();
        assert_eq!(project_file(&deep, &global), None);
        std::fs::write(repo.join(FILE_NAME), "Repo rules.").unwrap();
        assert_eq!(project_file(&deep, &global), Some(repo.join(FILE_NAME)));
        assert_eq!(project_file(&repo, &global), Some(repo.join(FILE_NAME)));
        // Above the repository root nothing counts.
        std::fs::write(tmp.path().join(FILE_NAME), "Stray.").unwrap();
        assert_eq!(project_file(&deep, &global), Some(repo.join(FILE_NAME)));
        std::fs::remove_file(repo.join(FILE_NAME)).unwrap();
        assert_eq!(project_file(&deep, &global), None);
        // Outside a repository only the folder itself (the test folders lie in Hangar's own
        // repository, so the root test is passed in here).
        let outside = Path::new("/home/me/plain/sub");
        assert_eq!(
            levels_until(outside, |_| false),
            vec![outside.to_path_buf()]
        );
        assert_eq!(
            levels_until(outside, |level| level.ends_with("plain")),
            vec![outside.to_path_buf(), PathBuf::from("/home/me/plain")]
        );
        // The global file is never read a second time as a project's.
        std::fs::write(repo.join(FILE_NAME), "Repo rules.").unwrap();
        assert_eq!(project_file(&repo, &repo.join(FILE_NAME)), None);
    }

    #[test]
    fn links_off_this_machine_are_neither_a_root_nor_a_file() {
        let tmp = TempDir::new("instructions-remote");
        let repo = tmp.path().join("repo");
        let deep = repo.join("src");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::write(repo.join(FILE_NAME), "Repo rules.").unwrap();
        let global = tmp.path().join("config").join(FILE_NAME);
        assert_eq!(project_levels(&deep), vec![deep.clone(), repo.clone()]);
        assert_eq!(project_file(&deep, &global), Some(repo.join(FILE_NAME)));
        crate::no_links::tests::pretend_remote(&repo.join(FILE_NAME));
        assert_eq!(project_file(&deep, &global), None);
        // Last, as the walk then goes on past the folder whose `.git` is refused, up to whatever
        // repository these test folders lie in.
        crate::no_links::tests::pretend_remote(&repo.join(".git"));
        assert_ne!(project_levels(&deep), vec![deep.clone(), repo.clone()]);
    }

    #[test]
    fn global_and_project_text_go_together() {
        let global = instructions_at("Global.", Path::new("/config/HANGAR.md"));
        let project = instructions_at("Project.", Path::new("/repo/HANGAR.md"));
        let both = combine(Some(global.clone()), Some(project.clone())).unwrap();
        assert_eq!(both.text, "Global.\n\nProject.");
        assert_eq!(
            instruction_args(&strings(&["--append-system-prompt", "{text}"]), &both),
            strings(&["--append-system-prompt", "Global.\n\nProject."])
        );
        // A program that reads files gets one spec per file, the global one first.
        assert_eq!(
            instruction_args(&strings(&["--read", "{file}"]), &both),
            strings(&["--read", "/config/HANGAR.md", "--read", "/repo/HANGAR.md"])
        );
        assert_eq!(combine(None, Some(project.clone())), Some(project));
        assert_eq!(combine(Some(global.clone()), None), Some(global));
        assert_eq!(combine(None, None), None);
    }

    #[test]
    fn placeholders_are_checked() {
        let ok = strings(&["--append-system-prompt", "{text}"]);
        assert_eq!(check_args(Some(&ok), Some(&strings(&["{prompt}"]))), Ok(()));
        assert_eq!(check_args(None, None), Ok(()));
        for bad in [
            strings(&["--x"]),
            strings(&["{text}", "{file}"]),
            strings(&["{text}{text}"]),
        ] {
            assert!(check_args(Some(&bad), None).is_err(), "{bad:?}");
        }
        assert!(check_args(None, Some(&strings(&["-m"]))).is_err());
        assert!(check_args(None, Some(&strings(&["{prompt}", "{prompt}"]))).is_err());
    }

    #[test]
    fn arguments_per_form() {
        let text = instructions("Say \"hi\".\nUse C:\\tools.");
        assert_eq!(
            instruction_args(&strings(&["--append-system-prompt={text}"]), &text),
            strings(&["--append-system-prompt=Say \"hi\".\nUse C:\\tools."])
        );
        assert_eq!(
            instruction_args(&strings(&["--read", "{file}"]), &text),
            strings(&["--read", "/config/HANGAR.md"])
        );
        // Codex parses the value of `-c key=value` as TOML: the text must come back unchanged.
        let codex = instruction_args(
            &strings(&["-c", "developer_instructions={toml_text}"]),
            &text,
        );
        assert_eq!(codex[0], "-c");
        let parsed: toml::Table = toml::from_str(&codex[1]).unwrap();
        assert_eq!(
            parsed["developer_instructions"].as_str(),
            Some(text.text.as_str())
        );
        assert_eq!(
            prompt_args(&strings(&["{prompt}"]), "Check upstream."),
            strings(&["Check upstream."])
        );
    }

    #[test]
    fn placeholders_inside_the_text_stay_as_they_are() {
        // HANGAR.md may itself mention a placeholder; it is text, never filled in a second time.
        let text = instructions("Write {file} and {text} and {toml_text} literally.");
        assert_eq!(
            instruction_args(&strings(&["--append-system-prompt={text}"]), &text),
            strings(&["--append-system-prompt=Write {file} and {text} and {toml_text} literally."])
        );
        let codex = instruction_args(&strings(&["developer_instructions={toml_text}"]), &text);
        let parsed: toml::Table = toml::from_str(&codex[0]).unwrap();
        assert_eq!(
            parsed["developer_instructions"].as_str(),
            Some(text.text.as_str())
        );
        let file = Instructions {
            text: String::new(),
            paths: vec![PathBuf::from("/config/{text}/HANGAR.md")],
        };
        assert_eq!(
            instruction_args(&strings(&["--read={file}"]), &file),
            strings(&["--read=/config/{text}/HANGAR.md"])
        );
        assert_eq!(
            prompt_args(&strings(&["{prompt}"]), "say {prompt} and {text}"),
            strings(&["say {prompt} and {text}"])
        );
    }

    #[test]
    fn the_quoted_command_line_is_measured() {
        // Plain parts, one blank between them.
        assert_eq!(command_line_units("a.exe", &strings(&["-x", "y"])), 10);
        // Blank: in quotes. Quote: a backslash. Backslashes before a quote and before the closing
        // quote double; others stay single.
        assert_eq!(quoted_units("a b"), 5);
        assert_eq!(quoted_units(""), 2);
        assert_eq!(quoted_units(r#"say "hi""#), 8 + 2 + 2);
        assert_eq!(quoted_units(r"C:\x y\"), 7 + 2 + 1);
        assert_eq!(quoted_units(r#"a\"b"#), 4 + 2 + 2);
        assert_eq!(quoted_units(r"C:\tools"), 8);
        // UTF-16 units, not bytes.
        assert_eq!(quoted_units("äö"), 2);
    }

    #[test]
    fn too_long_command_lines_are_refused() {
        let fits = vec!["x".repeat(COMMAND_LINE_MAX - 6)];
        assert_eq!(check_length("p.exe", &fits), Ok(()));
        let over = vec!["x".repeat(COMMAND_LINE_MAX - 5)];
        assert_eq!(
            check_length("p.exe", &over),
            Err(Skipped::TooLong(COMMAND_LINE_MAX + 1))
        );
        // Quotes count twice once quoted.
        let quotes = vec!["\"".repeat(COMMAND_LINE_MAX / 2)];
        assert!(check_length("p.exe", &quotes).is_err());
    }

    #[test]
    fn a_launcher_never_gets_the_text_and_a_safe_path_only() {
        let launcher = Path::new(r"C:\npm\codex.cmd");
        let exe = Path::new(r"C:\bin\claude.exe");
        let inline = strings(&["--append-system-prompt={text}"]);
        let one_line = strings(&["--append-system-prompt=Use tabs."]);
        assert_eq!(
            check_launcher(exe, &inline, one_line.clone()),
            Ok(one_line.clone())
        );
        let file_spec = strings(&["--read", "{file}"]);
        let safe = strings(&["--read", r"C:\config\HANGAR.md"]);
        assert_eq!(check_launcher(launcher, &file_spec, safe.clone()), Ok(safe));
        if cfg!(windows) {
            // Even a text that would pass: the outcome must not depend on what the file holds.
            assert_eq!(
                check_launcher(launcher, &inline, one_line),
                Err(Skipped::Launcher)
            );
            let unsafe_path = strings(&["--read", r"C:\100%\HANGAR.md"]);
            assert_eq!(
                check_launcher(launcher, &file_spec, unsafe_path),
                Err(Skipped::Launcher)
            );
        }
    }

    #[test]
    fn reach_per_program() {
        let inline = strings(&["-c", "developer_instructions={toml_text}"]);
        let file = strings(&["--read", "{file}"]);
        let shim = Path::new(r"C:\npm\codex.cmd");
        let exe = Path::new(r"C:\bin\codex.exe");
        assert_eq!(reach(None, Some(exe)), InstructionsReach::None);
        assert_eq!(reach(Some(&inline), Some(exe)), InstructionsReach::Yes);
        assert_eq!(reach(Some(&inline), None), InstructionsReach::Yes);
        assert_eq!(reach(Some(&file), Some(shim)), InstructionsReach::Yes);
        let expected = if cfg!(windows) {
            InstructionsReach::Launcher
        } else {
            InstructionsReach::Yes
        };
        assert_eq!(reach(Some(&inline), Some(shim)), expected);
    }

    #[test]
    fn start_prompts_by_name() {
        let prompts = StartPrompts {
            worktree: "Check.".into(),
            skill_create: "New in {dir}.".into(),
            skill_revise: "Revise {skill} in {dir}.".into(),
            skill_update: "Update {skill}.".into(),
        };
        assert_eq!(prompts.text(StartPrompt::Worktree), "Check.");
        assert_eq!(
            prompts.filled(StartPrompt::SkillRevise, "pdf-tools", "~/.claude/skills"),
            "Revise pdf-tools in ~/.claude/skills."
        );
        // A name is never scanned again for placeholders.
        assert_eq!(
            prompts.filled(StartPrompt::SkillUpdate, "{dir}", "x"),
            "Update {dir}."
        );
        assert!(StartPrompt::SkillCreate.is_skill() && !StartPrompt::Worktree.is_skill());
        let parsed: StartPrompt = serde_json::from_str("\"worktree\"").unwrap();
        assert_eq!(parsed, StartPrompt::Worktree);
    }
}
