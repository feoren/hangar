//! How much of the computer all sessions together may use (ADR 0053, contract:
//! docs/wiki/pages/syntheses/session-resources-and-phone-push.md).
//!
//! - CPU: a hard cap on the process trees of all sessions together
//!   ([`crate::proctree::LimitGroup`]). Windows only; elsewhere the window does not offer it.
//! - Memory: only a warning. A hard limit makes allocations fail, which aborts builds and agents
//!   halfway. One thread sums the sessions' memory every [`CHECK_INTERVAL`] while a limit is set
//!   and emits [`EVENT`] only when the sum crosses it.
//!
//! The limits live in their own file in the local app data folder, not in `localStorage`: they
//! belong to this computer, must apply before the first session starts, and a compromised viewer
//! window must not be able to throttle the agents.

use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize, Serializer};

use crate::lock;
use crate::main_store::{self, MainStoreError};

/// Event with the new [`MemoryState`], sent only when the sum crosses the limit.
pub const EVENT: &str = "session-memory-changed";
pub const FILE_NAME: &str = "resource-limits.json";
/// How often the sessions' memory is summed while a limit is set.
pub const CHECK_INTERVAL: Duration = Duration::from_secs(10);
/// Bounds of the CPU limit in percent of the whole machine, as the window offers them
/// (`resourceLimits.ts`). Less would slow an agent so far that an answer of
/// the approval hook could come too late (ADR 0053); 100 % is no limit.
pub const CPU_PERCENT: std::ops::RangeInclusive<u8> = 10..=99;
/// Bounds of the memory limit in MiB: 512 MiB to 16 TiB.
pub const MEMORY_MB: std::ops::RangeInclusive<u32> = 512..=16 * 1024 * 1024;
/// The warning ends only once the sum fell below this share of the limit, so a sum that hovers
/// around it does not warn again and again.
const CALM_PERCENT: u64 = 90;
const MAX_FILE_BYTES: usize = 1024;

#[derive(Debug, thiserror::Error)]
pub enum LimitsError {
    #[error(transparent)]
    Store(#[from] MainStoreError),
    #[error("Invalid limit: {0}")]
    Invalid(&'static str),
    #[error("The CPU limit cannot be set: {0}")]
    Cpu(#[source] io::Error),
}

impl Serialize for LimitsError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// `None`: no limit.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResourceLimits {
    /// Percent of the whole machine (all processors) for all sessions together.
    pub cpu_percent: Option<u8>,
    /// Memory of all sessions together from which Hangar warns, in MiB.
    pub memory_mb: Option<u32>,
}

impl ResourceLimits {
    pub fn validate(self) -> Result<Self, LimitsError> {
        if self
            .cpu_percent
            .is_some_and(|percent| !CPU_PERCENT.contains(&percent))
        {
            return Err(LimitsError::Invalid("CPU"));
        }
        if self.memory_mb.is_some_and(|mb| !MEMORY_MB.contains(&mb)) {
            return Err(LimitsError::Invalid("memory"));
        }
        Ok(self)
    }

    fn memory_bytes(self) -> Option<u64> {
        self.memory_mb.map(|mb| u64::from(mb) * 1024 * 1024)
    }
}

/// What the window needs to offer the limits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitsView {
    pub limits: ResourceLimits,
    /// Whether this computer can cap the CPU at all; otherwise the window hides that limit.
    pub cpu_supported: bool,
    /// Physical memory in bytes; `None` where the platform gives none.
    pub memory_total: Option<u64>,
}

/// The sessions' memory against the limit, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryState {
    pub over: bool,
    pub used: u64,
    pub limit: u64,
}

/// Whether the warning stands. `None` from [`Self::step`]: nothing to tell.
#[derive(Debug, Default)]
struct MemoryWatch {
    /// The limit the standing warning was about.
    warned: Option<u64>,
}

impl MemoryWatch {
    fn step(&mut self, used: u64, limit: Option<u64>) -> Option<MemoryState> {
        match (self.warned, limit) {
            (Some(warned), limit) if limit != Some(warned) => {
                // The limit changed or went: a warning about the old one no longer holds.
                self.warned = None;
                self.step(used, limit).or(Some(MemoryState {
                    over: false,
                    used,
                    limit: limit.unwrap_or(warned),
                }))
            }
            (None, Some(limit)) if used > limit => {
                self.warned = Some(limit);
                Some(MemoryState {
                    over: true,
                    used,
                    limit,
                })
            }
            (Some(limit), _) if used < limit / 100 * CALM_PERCENT => {
                self.warned = None;
                Some(MemoryState {
                    over: false,
                    used,
                    limit,
                })
            }
            _ => None,
        }
    }
}

/// The limits in force, their file and the thread that watches the memory.
pub struct LimitsService {
    path: PathBuf,
    current: Arc<Mutex<ResourceLimits>>,
    /// Held over applying and storing, so two saves cannot leave the file and the cap apart.
    saving: Mutex<()>,
    stop: Arc<AtomicBool>,
}

impl LimitsService {
    /// Reads the stored limits; a missing, damaged or invalid file means none.
    pub fn load(dir: &std::path::Path) -> Self {
        let path = dir.join(FILE_NAME);
        let limits = main_store::load::<ResourceLimits>(&path, MAX_FILE_BYTES)
            .flatten()
            .and_then(|limits| limits.validate().ok())
            .unwrap_or_default();
        Self {
            path,
            current: Arc::new(Mutex::new(limits)),
            saving: Mutex::default(),
            stop: Arc::default(),
        }
    }

    pub fn current(&self) -> ResourceLimits {
        *lock(&self.current)
    }

    /// Applies the CPU limit through `apply`, then stores both. A limit that cannot be stored is
    /// taken back, so what runs is always what the next start brings.
    pub fn save(
        &self,
        limits: ResourceLimits,
        apply: impl Fn(Option<u8>) -> io::Result<()>,
    ) -> Result<(), LimitsError> {
        let limits = limits.validate()?;
        let _saving = lock(&self.saving);
        let before = self.current();
        // A set limit is applied again even when unchanged: the start may have failed to apply it.
        let applies = limits.cpu_percent.is_some() || before.cpu_percent.is_some();
        if applies {
            apply(limits.cpu_percent).map_err(LimitsError::Cpu)?;
        }
        if let Err(error) = main_store::save(&self.path, &limits) {
            if applies {
                if let Err(error) = apply(before.cpu_percent) {
                    eprintln!("hangar: the previous CPU limit is not back: {error}");
                }
            }
            return Err(error.into());
        }
        *lock(&self.current) = limits;
        Ok(())
    }

    /// Starts the thread that sums the sessions' memory with `read` every [`CHECK_INTERVAL`],
    /// only while a limit is set, and hands every crossing to `emit`.
    pub fn watch(
        &self,
        read: impl Fn() -> u64 + Send + 'static,
        emit: impl Fn(MemoryState) + Send + 'static,
    ) -> io::Result<()> {
        let current = Arc::clone(&self.current);
        let stop = Arc::clone(&self.stop);
        thread::Builder::new()
            .name("session-memory".into())
            .spawn(move || {
                let mut watch = MemoryWatch::default();
                loop {
                    thread::sleep(CHECK_INTERVAL);
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    let limit = lock(&current).memory_bytes();
                    if limit.is_none() && watch.warned.is_none() {
                        continue;
                    }
                    if let Some(state) = watch.step(read(), limit) {
                        emit(state);
                    }
                }
            })
            .map(drop)
    }

    /// Ends the thread after its current sleep.
    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;
    use std::cell::RefCell;

    const GB: u64 = 1024 * 1024 * 1024;

    fn limits(cpu_percent: Option<u8>, memory_mb: Option<u32>) -> ResourceLimits {
        ResourceLimits {
            cpu_percent,
            memory_mb,
        }
    }

    #[test]
    fn limits_round_trip_and_start_unset() {
        let tmp = TempDir::new("resource-limits");
        let service = LimitsService::load(tmp.path());
        assert_eq!(service.current(), ResourceLimits::default());
        let chosen = limits(Some(50), Some(8192));
        service.save(chosen, |_| Ok(())).unwrap();
        assert_eq!(service.current(), chosen);
        assert_eq!(LimitsService::load(tmp.path()).current(), chosen);
        assert_eq!(
            serde_json::to_value(chosen).unwrap(),
            serde_json::json!({ "cpuPercent": 50, "memoryMb": 8192 })
        );
    }

    #[test]
    fn a_damaged_or_out_of_range_file_means_no_limit() {
        let tmp = TempDir::new("resource-limits-damaged");
        for text in [
            "{",
            r#"{"cpuPercent":0,"memoryMb":null}"#,
            r#"{"cpuPercent":100,"memoryMb":null}"#,
            r#"{"cpuPercent":null,"memoryMb":1}"#,
            r#"{"cpuPercent":50,"memoryMb":null,"more":1}"#,
        ] {
            std::fs::write(tmp.path().join(FILE_NAME), text).unwrap();
            assert_eq!(
                LimitsService::load(tmp.path()).current(),
                ResourceLimits::default(),
                "{text}"
            );
        }
    }

    #[test]
    fn a_set_cpu_limit_is_always_applied_and_a_refused_one_is_not_stored() {
        let tmp = TempDir::new("resource-limits-apply");
        let service = LimitsService::load(tmp.path());
        let applied = RefCell::new(Vec::new());
        let apply = |percent| {
            applied.borrow_mut().push(percent);
            Ok(())
        };
        service.save(limits(Some(50), None), apply).unwrap();
        service.save(limits(Some(50), Some(4096)), apply).unwrap();
        service.save(limits(None, Some(4096)), apply).unwrap();
        service.save(limits(None, Some(2048)), apply).unwrap();
        service.save(limits(None, Some(4096)), apply).unwrap();
        assert_eq!(*applied.borrow(), [Some(50), Some(50), None]);

        let refused = service.save(limits(Some(25), None), |_| {
            Err(io::Error::from(io::ErrorKind::Unsupported))
        });
        assert!(matches!(refused, Err(LimitsError::Cpu(_))));
        assert_eq!(service.current(), limits(None, Some(4096)));
        assert!(matches!(
            service.save(limits(Some(9), None), |_| Ok(())),
            Err(LimitsError::Invalid(_))
        ));
    }

    #[test]
    fn a_limit_that_cannot_be_stored_is_taken_back() {
        let tmp = TempDir::new("resource-limits-unstored");
        let service = LimitsService::load(tmp.path());
        // A folder in the file's place: the write fails.
        std::fs::create_dir_all(tmp.path().join(FILE_NAME).join("x")).unwrap();
        let applied = RefCell::new(Vec::new());
        let result = service.save(limits(Some(50), None), |percent| {
            applied.borrow_mut().push(percent);
            Ok(())
        });
        assert!(matches!(result, Err(LimitsError::Store(_))));
        assert_eq!(*applied.borrow(), [Some(50), None]);
        assert_eq!(service.current(), ResourceLimits::default());
    }

    #[test]
    fn memory_warns_once_until_it_fell_well_below_the_limit() {
        let mut watch = MemoryWatch::default();
        let limit = Some(10 * GB);
        assert_eq!(watch.step(10 * GB, limit), None, "at the limit is fine");
        let state = watch.step(11 * GB, limit).expect("crossed");
        assert_eq!((state.over, state.used), (true, 11 * GB));
        assert_eq!(watch.step(12 * GB, limit), None, "still over");
        assert_eq!(watch.step(19 * GB / 2, limit), None, "95 % is not calm");
        assert!(!watch.step(8 * GB, limit).expect("calm again").over);
        assert!(watch.step(11 * GB, limit).expect("crossed again").over);
    }

    #[test]
    fn a_changed_limit_ends_or_renews_the_warning() {
        let mut watch = MemoryWatch::default();
        assert!(watch.step(11 * GB, Some(10 * GB)).unwrap().over);
        let renewed = watch.step(11 * GB, Some(9 * GB)).unwrap();
        assert_eq!((renewed.over, renewed.limit), (true, 9 * GB));
        assert!(!watch.step(11 * GB, Some(20 * GB)).unwrap().over);
        assert!(watch.step(21 * GB, Some(20 * GB)).unwrap().over);
        assert!(!watch.step(21 * GB, None).unwrap().over);
        assert_eq!(watch.step(21 * GB, None), None);
    }
}
