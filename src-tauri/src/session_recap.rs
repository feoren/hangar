//! "Where was I?" in `workspace.json` (ADR 0030): what a session row recalls after a restart.
//! The last task (the user's last prompt worth showing, cut), whether a question was open at the
//! last save, and the newest test run the window found in the output (`src/testRuns.ts`).
//!
//! The window builds and checks it (`src/sessionRecap.ts`); the backend checks it again on every
//! save and load, part by part: a broken part is dropped, the others and the session stay. A task
//! whose text the secret guard ([`crate::secret_scan`]) recognizes is stored only as hidden, so no
//! key a prompt carried reaches the file, whatever the window sent.

use serde::{Deserialize, Deserializer, Serialize};

/// Characters (Unicode scalar values) of the last task: `RECAP_TASK_MAX` in `sessionRecap.ts`,
/// which counts code points the same way.
pub const MAX_RECAP_TASK_CHARS: usize = 200;
/// Largest count of tests that is stored; more is no real run.
const MAX_TEST_COUNT: u32 = 1_000_000_000;
/// Largest time in ms that JavaScript holds exactly (`Number.MAX_SAFE_INTEGER`).
const MAX_SAFE_MS: u64 = (1 << 53) - 1;
/// Upper bound of one stored recap in pretty JSON: the task with every character escaped as a
/// surrogate pair (`\uXXXX\uXXXX`, twelve bytes), plus the fixed parts and their indentation.
pub const MAX_RECAP_BYTES: usize = MAX_RECAP_TASK_CHARS * 12 + 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRecap {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<RecapTask>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<OpenQuestion>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tests: Option<SavedTestRun>,
}

/// The last task: its text, or only that there was one that looked like a secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RecapTask {
    Shown { text: String },
    Hidden,
}

/// What the program asked when the workspace was saved.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OpenQuestion {
    Question,
    Permission,
    Decision,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TestTool {
    Cargo,
    Nextest,
    Vitest,
    Jest,
    Pytest,
    Go,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TestVerdict {
    Passed,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedTestRun {
    pub tool: TestTool,
    pub verdict: TestVerdict,
    pub failed: u32,
    /// Left out when the runner did not say (`go test` without `-v`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub passed: Option<u32>,
    /// When the run's last summary line arrived, in ms since the epoch.
    pub at: u64,
}

impl RecapTask {
    /// A shown task as it may be stored: not blank, not too long, no control characters, and
    /// hidden when it looks like it holds a secret. `None` for a text the window never stores.
    fn checked(self) -> Option<Self> {
        match self {
            Self::Hidden => Some(Self::Hidden),
            Self::Shown { text } => {
                if text.trim().is_empty()
                    || text.chars().count() > MAX_RECAP_TASK_CHARS
                    || text.chars().any(char::is_control)
                {
                    None
                } else if crate::secret_scan::scan(&text).is_empty() {
                    Some(Self::Shown { text })
                } else {
                    Some(Self::Hidden)
                }
            }
        }
    }
}

impl SavedTestRun {
    /// Counts in range, a time JavaScript holds exactly, and a verdict that agrees with the
    /// count, so a red dot always has a number.
    fn valid(&self) -> bool {
        let verdict = if self.failed > 0 {
            TestVerdict::Failed
        } else {
            TestVerdict::Passed
        };
        self.failed <= MAX_TEST_COUNT
            && self.passed.is_none_or(|passed| passed <= MAX_TEST_COUNT)
            && self.at > 0
            && self.at <= MAX_SAFE_MS
            && self.verdict == verdict
    }
}

impl SavedRecap {
    /// The recap with every broken part dropped and a secret-looking task hidden; `None` when
    /// nothing is left.
    pub fn checked(self) -> Option<Self> {
        let recap = Self {
            task: self.task.and_then(RecapTask::checked),
            question: self.question,
            tests: self.tests.filter(SavedTestRun::valid),
        };
        let empty = recap.task.is_none() && recap.question.is_none() && recap.tests.is_none();
        (!empty).then_some(recap)
    }

    /// Whether the recap is stored as it is ([`checked`](Self::checked) changes nothing).
    pub fn is_stored_form(&self) -> bool {
        self.clone().checked().as_ref() == Some(self)
    }
}

/// Reads a stored recap part by part: a part that does not parse or check is dropped, so a
/// broken recap never costs the session (or, through [`crate::persist::validate`], the whole
/// workspace). Used for the file and for the window's `save_workspace` alike.
pub fn lenient_stored<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<SavedRecap>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    let serde_json::Value::Object(map) = value else {
        return Ok(None);
    };
    let part = |name: &str| map.get(name).cloned().unwrap_or(serde_json::Value::Null);
    let recap = SavedRecap {
        task: serde_json::from_value(part("task")).unwrap_or(None),
        question: serde_json::from_value(part("question")).unwrap_or(None),
        tests: serde_json::from_value(part("tests")).unwrap_or(None),
    };
    Ok(recap.checked())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, Deserialize)]
    struct Stored {
        #[serde(default, deserialize_with = "lenient_stored")]
        recap: Option<SavedRecap>,
    }

    fn read(json: &str) -> Option<SavedRecap> {
        serde_json::from_str::<Stored>(json).unwrap().recap
    }

    /// A made-up token in a shape the secret guard knows, joined at run time like its shared
    /// vectors, so no complete key shape stands in the source.
    fn fake_key() -> String {
        ["ghp", "_", "MarkerFakeTokenForTestsOnly0123456789"].concat()
    }

    fn run(failed: u32, passed: Option<u32>) -> SavedTestRun {
        SavedTestRun {
            tool: TestTool::Cargo,
            verdict: if failed > 0 {
                TestVerdict::Failed
            } else {
                TestVerdict::Passed
            },
            failed,
            passed,
            at: 1_764_000_000_000,
        }
    }

    #[test]
    fn reads_what_the_window_stores() {
        let json = r#"{"recap":{"task":{"kind":"shown","text":"fix the marker"},
            "question":"permission",
            "tests":{"tool":"vitest","verdict":"failed","failed":1,"passed":9,"at":1764000000000}}}"#;
        assert_eq!(
            read(json),
            Some(SavedRecap {
                task: Some(RecapTask::Shown {
                    text: "fix the marker".into()
                }),
                question: Some(OpenQuestion::Permission),
                tests: Some(SavedTestRun {
                    tool: TestTool::Vitest,
                    ..run(1, Some(9))
                }),
            })
        );
        assert_eq!(read(r#"{}"#), None);
        assert_eq!(read(r#"{"recap":null}"#), None);
        assert_eq!(read(r#"{"recap":"where"}"#), None);
    }

    #[test]
    fn drops_a_broken_part_and_keeps_the_others() {
        let tests = r#""tests":{"tool":"cargo","verdict":"passed","failed":0,"at":1764000000000}"#;
        let kept = Some(SavedRecap {
            task: None,
            question: None,
            tests: Some(run(0, None)),
        });
        for task in [
            r#"{"kind":"shown","text":"   "}"#,
            r#"{"kind":"shown","text":"bell \u0007 inside"}"#,
            r#"{"kind":"shown","text":3}"#,
            r#"{"kind":"draft"}"#,
            r#""fix it""#,
        ] {
            assert_eq!(
                read(&format!(r#"{{"recap":{{"task":{task},{tests}}}}}"#)),
                kept,
                "{task}"
            );
        }
        let long = "a".repeat(MAX_RECAP_TASK_CHARS + 1);
        let json = format!(r#"{{"recap":{{"task":{{"kind":"shown","text":"{long}"}},{tests}}}}}"#);
        assert_eq!(read(&json), kept);
        for broken in [
            r#"{"tool":"mocha","verdict":"passed","failed":0,"at":1}"#,
            r#"{"tool":"cargo","verdict":"passed","failed":2,"at":1}"#,
            r#"{"tool":"cargo","verdict":"failed","failed":0,"at":1}"#,
            r#"{"tool":"cargo","verdict":"passed","failed":0,"at":0}"#,
            r#"{"tool":"cargo","verdict":"passed","failed":0,"at":9007199254740992}"#,
            r#"{"tool":"cargo","verdict":"failed","failed":-1,"at":1}"#,
            r#"{"tool":"cargo","verdict":"passed","failed":0,"passed":1000000001,"at":1}"#,
        ] {
            let json = format!(r#"{{"recap":{{"question":"question","tests":{broken}}}}}"#);
            assert_eq!(
                read(&json),
                Some(SavedRecap {
                    task: None,
                    question: Some(OpenQuestion::Question),
                    tests: None,
                }),
                "{broken}"
            );
        }
        assert_eq!(read(r#"{"recap":{"question":"maybe"}}"#), None);
    }

    #[test]
    fn keeps_a_task_of_the_longest_length_whole() {
        let text = "\u{1F680}".repeat(MAX_RECAP_TASK_CHARS);
        let recap = SavedRecap {
            task: Some(RecapTask::Shown { text }),
            question: None,
            tests: None,
        };
        assert!(recap.is_stored_form());
    }

    #[test]
    fn hides_a_task_that_looks_like_a_secret() {
        let json = format!(
            r#"{{"recap":{{"task":{{"kind":"shown","text":"use {} now"}}}}}}"#,
            fake_key()
        );
        assert_eq!(
            read(&json),
            Some(SavedRecap {
                task: Some(RecapTask::Hidden),
                question: None,
                tests: None,
            })
        );
        let shown = SavedRecap {
            task: Some(RecapTask::Shown {
                text: format!("use {} now", fake_key()),
            }),
            question: None,
            tests: None,
        };
        assert!(!shown.is_stored_form());
    }

    #[test]
    fn writes_only_the_parts_there_are() {
        let recap = SavedRecap {
            task: Some(RecapTask::Hidden),
            question: None,
            tests: Some(run(0, None)),
        };
        assert_eq!(
            serde_json::to_value(&recap).unwrap(),
            serde_json::json!({
                "task": { "kind": "hidden" },
                "tests": { "tool": "cargo", "verdict": "passed", "failed": 0, "at": 1_764_000_000_000u64 }
            })
        );
    }
}
