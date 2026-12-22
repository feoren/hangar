//! Hangar's real gate endpoint and recipe for one agent program, for a measurement by hand.
//!
//! `HANGAR_E2E_SPEC` names a JSON file
//! `{ "agent", "cwd", "helper", "out", "stop", "worktrees"?, "env"?, "args"?, "claimed", "holdSeconds"? }`.
//! The test prepares one start of the catalog agent `agent` in `cwd` exactly as a team session
//! gets it, writes what to add to the program's command line and environment to `out`, then
//! answers every decision (deny for a path holding `denied`, allow otherwise) until the file
//! `stop` exists. A script runs the real program against a scripted model in between; how the
//! measurements were made: docs/wiki/pages/syntheses/agent-gate-adapters.md.
//!
//! Run with `cargo test --test gate_e2e -- --ignored`.

use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use hangar_lib::agent_catalog::{self, Agent};
use hangar_lib::claims::{ChangeKind, Claim, WorktreeClaims};
use hangar_lib::gate::{Answer, GateSnapshot};
use hangar_lib::gate_service::GateService;
use hangar_lib::manager::{GatePlan, LaunchGate};
use serde_json::{json, Value};

const WATCHED: u64 = 1;
const OTHER: u64 = 2;

#[test]
#[ignore = "drives a real agent program, see the module description"]
fn serve_one_session() {
    let spec_file = std::env::var("HANGAR_E2E_SPEC").expect("HANGAR_E2E_SPEC");
    let spec: Value = serde_json::from_str(&std::fs::read_to_string(spec_file).unwrap()).unwrap();
    let text = |key: &str| {
        spec[key]
            .as_str()
            .unwrap_or_else(|| panic!("{key}"))
            .to_owned()
    };
    let cwd = PathBuf::from(text("cwd"));
    let out = PathBuf::from(text("out"));
    let stop = PathBuf::from(text("stop"));
    let claimed: Vec<String> = serde_json::from_value(spec["claimed"].clone()).unwrap();
    let args: Vec<String> = serde_json::from_value(spec["args"].clone()).unwrap_or_default();
    let env: BTreeMap<String, String> =
        serde_json::from_value(spec["env"].clone()).unwrap_or_default();
    let hold = Duration::from_secs(spec["holdSeconds"].as_u64().unwrap_or(0));

    let mut catalog = agent_catalog::builtin()
        .unwrap()
        .into_iter()
        .find(|agent| agent.id == text("agent"))
        .expect("agent of the catalog");
    // What is measured here is what decides whether the catalog may say so.
    catalog.capabilities.measured = true;
    let mut agent = Agent::from_catalog(catalog);
    agent.profile.env = env;

    let root_key = hangar_lib::git::path_key(&cwd);
    let worktree = |root_key: String, session: u64, claims: Vec<Claim>| WorktreeClaims {
        repo: "repo".into(),
        root_key,
        name: "repo".into(),
        root_commit: None,
        base: Some("b".into()),
        sessions: vec![session],
        claims,
        truncated: false,
    };
    let claims = claimed
        .into_iter()
        .map(|path| Claim {
            path,
            kind: ChangeKind::Modified,
            whole_file: true,
            ranges: Vec::new(),
            area: None,
        })
        .collect();
    let worktrees = Arc::new(vec![
        worktree(root_key, WATCHED, Vec::new()),
        worktree("elsewhere/other".into(), OTHER, claims),
    ]);
    let (tx, rx) = mpsc::channel::<GateSnapshot>();
    let tx = Mutex::new(tx);
    let service = GateService::new(
        out.with_extension("hangar"),
        move || Arc::clone(&worktrees),
        || [(OTHER, "Other session".to_owned())].into_iter().collect(),
        move |snapshot: &GateSnapshot| {
            let _ = tx.lock().unwrap().send(snapshot.clone());
        },
    );
    service.configure(true);
    service.set_helper(PathBuf::from(text("helper")));
    if let Some(dir) = spec["worktrees"].as_str() {
        service.set_worktrees_dir(PathBuf::from(dir));
    }

    // The same order as the session manager's start.
    let program = PathBuf::from(&agent.profile.command);
    let repo = service.repo_status(WATCHED, &agent, &cwd, &args);
    let plan = match repo.filter(|status| status.refuses_gate()) {
        Some(status) => GatePlan::Unavailable(status),
        None => service.prepare(WATCHED, &agent, &program, &args, None, &cwd),
    };
    let described = match plan {
        GatePlan::Launch(launch) => json!({
            "prepend": launch.prepend,
            "args": launch.args,
            "env": launch.env.iter().map(|(k, v)| (k.clone(), v.to_string())).collect::<BTreeMap<_, _>>(),
        }),
        GatePlan::Unavailable(status) => json!({ "unavailable": status }),
        GatePlan::Skip => json!({ "unavailable": "skip" }),
    };
    let partial = out.with_extension("partial");
    std::fs::write(&partial, described.to_string()).unwrap();
    std::fs::rename(partial, &out).unwrap();

    let asked = out.with_extension("asked");
    let mut log = Vec::new();
    let mut seen = HashSet::new();
    let deadline = Instant::now() + Duration::from_secs(600);
    let mut waiting: Vec<(u64, Instant, Answer)> = Vec::new();
    while !stop.exists() && Instant::now() < deadline {
        if let Ok(snapshot) = rx.recv_timeout(Duration::from_millis(100)) {
            for pending in snapshot.pending {
                if seen.insert(pending.id) {
                    let answer = if pending.path.contains("denied") {
                        Answer::Deny
                    } else {
                        Answer::AllowOnce
                    };
                    log.push(json!({
                        "tool": pending.tool,
                        "path": pending.path,
                        "answerWithinSecs": pending.answer_within_secs,
                        "answer": if answer == Answer::Deny { "deny" } else { "allow" },
                    }));
                    std::fs::write(&asked, Value::from(log.clone()).to_string()).unwrap();
                    waiting.push((pending.id, Instant::now() + hold, answer));
                }
            }
        }
        waiting.retain(|(id, due, answer)| {
            let early = Instant::now() < *due;
            if !early {
                service.answer(*id, *answer);
            }
            early
        });
    }
    service.ended(WATCHED);
    service.stop();
}
