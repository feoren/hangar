//! The output of a short system tool (`pmset`, `ioreg` on macOS) within a time limit: a tool that
//! hangs must not hold up the power thread or a GPU reading. Started as an argument list, stdin
//! and stderr closed; past the limit the tool and everything it started is killed (a shim such as
//! npm's `.cmd` files runs the real program as a child) and nothing is returned.

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use crate::proctree::ProcTree;

/// How long the system tools get.
pub const TOOL_LIMIT: Duration = Duration::from_secs(2);
/// Output read at most; a tool that prints more is cut off and runs into the time limit.
const MAX_OUTPUT: u64 = 4 * 1024 * 1024;
const POLL: Duration = Duration::from_millis(10);

/// Standard output of `program` with `args` when it ends successfully within `limit`; `None`
/// when it cannot start, fails, or takes longer (then it is killed).
pub fn output_within(program: &str, args: &[&str], limit: Duration) -> Option<Vec<u8>> {
    let mut command = Command::new(program);
    command.args(args);
    output_of(command, limit)
}

/// [`output_within`] for a command that needs its own folder or environment.
pub fn output_of(mut command: Command, limit: Duration) -> Option<Vec<u8>> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Own process group, so ProcTree (killpg) hits exactly this tree.
        command.process_group(0);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    // A tool that has already ended cannot join a job any more; it has no tree left to end.
    let tree = ProcTree::attach(child.id()).ok();
    let end = |child: &mut std::process::Child| {
        if let Some(tree) = &tree {
            let _ = tree.terminate();
        }
        let _ = child.kill();
        let _ = child.wait();
    };
    let deadline = Instant::now() + limit;
    let (sender, receiver) = mpsc::channel();
    // Read on a thread of its own, so a tool that fills the pipe cannot block while this one
    // waits for it to end.
    let reader = child.stdout.take().and_then(|stdout| {
        thread::Builder::new()
            .name("tool-output".into())
            .spawn(move || {
                let mut output = Vec::new();
                let read = stdout.take(MAX_OUTPUT).read_to_end(&mut output);
                let _ = sender.send(read.map(|_| output));
            })
            .ok()
    });
    if reader.is_none() {
        end(&mut child);
        return None;
    }
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return None;
                }
                // The tool has ended; its output follows at once unless a process it started
                // still holds the pipe.
                let left = deadline.saturating_duration_since(Instant::now());
                let output = receiver.recv_timeout(left.max(POLL));
                if output.is_err() {
                    end(&mut child);
                }
                return output.ok()?.ok();
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(POLL),
            _ => {
                end(&mut child);
                return None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_quick_tool_gives_its_output() {
        let output = if cfg!(windows) {
            output_within("cmd", &["/C", "echo hangar-marker"], TOOL_LIMIT)
        } else {
            output_within("/bin/echo", &["hangar-marker"], TOOL_LIMIT)
        };
        let text = String::from_utf8(output.expect("output")).unwrap();
        assert!(text.contains("hangar-marker"), "{text}");
    }

    #[test]
    fn a_failing_or_missing_tool_gives_nothing() {
        let failed = if cfg!(windows) {
            output_within("cmd", &["/C", "exit 3"], TOOL_LIMIT)
        } else {
            output_within("/bin/sh", &["-c", "exit 3"], TOOL_LIMIT)
        };
        assert_eq!(failed, None);
        assert_eq!(output_within("hangar-no-such-tool", &[], TOOL_LIMIT), None);
    }

    #[test]
    fn a_slow_tool_is_killed_at_the_limit() {
        let started = Instant::now();
        let output = if cfg!(windows) {
            output_within(
                "ping",
                &["-n", "10", "127.0.0.1"],
                Duration::from_millis(300),
            )
        } else {
            output_within("/bin/sleep", &["10"], Duration::from_millis(300))
        };
        assert_eq!(output, None);
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "{:?}",
            started.elapsed()
        );
    }

    #[test]
    fn what_a_slow_tool_started_is_killed_with_it() {
        // As npm's shims do: the program that does the work is a child of the one started. It
        // leaves a mark every second for far longer than the limit, so a busy computer that wakes
        // this thread late still finds it running.
        let dir = crate::test_support::TempDir::new("bounded-tree");
        let marks = dir.path().join("marks.txt");
        let mut command;
        if cfg!(windows) {
            // Named in full: cargo's PATH can pass 8191 characters, and cmd then finds nothing in it.
            let inner =
                "@for /L %%i in (1,1,30) do @(echo x>>marks.txt& %SystemRoot%\\System32\\ping.exe -n 2 127.0.0.1 >nul)\r\n";
            std::fs::write(dir.path().join("inner.cmd"), inner).unwrap();
            command = Command::new("cmd");
            command.args(["/C", r"cmd /C .\inner.cmd"]);
        } else {
            command = Command::new("/bin/sh");
            let inner = "for i in $(seq 30); do echo x >> marks.txt; sleep 1; done";
            command.args(["-c", &format!("/bin/sh -c '{inner}'; true")]);
        }
        command.current_dir(dir.path());
        assert_eq!(output_of(command, Duration::from_secs(3)), None);
        let written = || std::fs::metadata(&marks).map_or(0, |file| file.len());
        let at_the_limit = written();
        assert_ne!(at_the_limit, 0, "the child never ran");
        thread::sleep(Duration::from_secs(3));
        assert_eq!(written(), at_the_limit, "the child outlived the time limit");
    }
}
