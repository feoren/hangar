//! Whether a local model runs on this computer: the traffic light next to each model of a local
//! server (ADR 0022, wiki page `local-model-fit`).
//!
//! Pure arithmetic on three numbers, so it is tested without hardware: what the model needs,
//! the video memory (VRAM) and the main memory (RAM) of the machine. Nothing here is measured at
//! run time; the result is an estimate and the window says so.
//!
//! The need is the model file plus a buffer for the key/value cache of a conversation and the
//! runtime: [`BUFFER_PERCENT`] of the file, at least [`BUFFER_MIN`]. None of the list endpoints
//! Hangar reads gives a model's layers and heads, so the exact cache is not computed. Both
//! figures are assumptions, not measurements.
//!
//! - Discrete memory (Windows, Linux, Intel Macs): green when the need fits into the largest
//!   dedicated VRAM of any adapter (the total, not the free part), yellow when it fits into VRAM
//!   plus RAM (layers spill to the CPU and it runs far slower), else red.
//! - Shared memory (Apple Silicon): the GPU may use only a share of the one memory, so there is
//!   no yellow: green or red.
//!
//! With the light goes the expected [`Split`]: where the need would lie. The estimate fills the
//! video memory first and puts the rest into RAM, which is what llama.cpp's servers do on their
//! own; a server that places a model otherwise gets no estimated split
//! ([`crate::local_llm::rate_models`]). What a server reports about a loaded model is a
//! [`Memory`], never an estimate.

use serde::Serialize;

/// Share of the file added as a buffer for the cache and the runtime, in percent; sized for a
/// context of about 16k tokens, enough for an agent session.
pub const BUFFER_PERCENT: u64 = 15;
/// Least buffer added, for small files.
pub const BUFFER_MIN: u64 = 1 << 30;

/// What the machine offers, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hardware {
    /// Physical memory in total.
    pub ram: u64,
    /// The largest dedicated video memory of any adapter; 0 when none was found. With
    /// [`Self::unified`] the share of the shared memory the GPU may use.
    pub vram: u64,
    /// One memory shared by CPU and GPU (Apple Silicon).
    pub unified: bool,
}

/// What a model of `size` bytes needs: the file plus the buffer.
pub fn required_bytes(size: u64) -> u64 {
    let buffer = (size / 100).saturating_mul(BUFFER_PERCENT).max(BUFFER_MIN);
    size.saturating_add(buffer)
}

/// The three stops of the light, or none.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FitLevel {
    /// Fits into the video memory: runs smoothly.
    Green,
    /// Needs video and main memory: runs much slower.
    Yellow,
    /// Larger than both together: runs not at all or barely.
    Red,
    /// The model's size or the hardware is unknown: no statement.
    #[default]
    Unknown,
}

/// The largest whole number the window reads exactly (2^53 - 1). A server or tool that names more
/// bytes is wrong: such a figure counts as none.
pub const MAX_BYTES: u64 = (1 << 53) - 1;

/// A number of bytes another program reports: whole, not negative, at most [`MAX_BYTES`].
pub fn bytes_of(value: &serde_json::Value) -> Option<u64> {
    value.as_u64().filter(|bytes| *bytes <= MAX_BYTES)
}

/// Where the bytes of a model lie: they add up to what it needs.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Split {
    /// Video memory; with shared memory everything held in memory.
    pub vram: u64,
    pub ram: u64,
    /// Read from the model file while it runs.
    pub disk: u64,
}

impl Split {
    /// All parts together; `None` when they pass [`MAX_BYTES`].
    pub fn total(self) -> Option<u64> {
        self.vram
            .checked_add(self.ram)?
            .checked_add(self.disk)
            .filter(|total| *total <= MAX_BYTES)
    }

    /// The same bytes on a machine with one shared memory, which has no RAM of its own.
    pub fn unified(self) -> Self {
        Self {
            vram: self.vram.saturating_add(self.ram),
            ram: 0,
            disk: self.disk,
        }
    }
}

/// Where a loaded model lies, as its server reports it. Never filled from an estimate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    #[serde(flatten)]
    pub split: Split,
    /// The context length it was loaded with, in tokens.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context: Option<u64>,
}

/// The light and the numbers behind it, as the window shows them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fit {
    pub level: FitLevel,
    /// What the model needs; with [`FitLevel::Unknown`] absent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub need: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vram: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ram: Option<u64>,
    /// Shared memory: `vram` is the GPU's share, there is no yellow.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unified: bool,
    /// Where [`Self::need`] is expected to lie; absent when nothing honest can be said.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub split: Option<Split>,
}

/// Fills the video memory first; the rest goes to RAM. Nothing for a model that does not fit.
fn vram_first(level: FitLevel, need: u64, vram: u64) -> Option<Split> {
    let vram = match level {
        FitLevel::Green => need,
        FitLevel::Yellow => vram,
        FitLevel::Red | FitLevel::Unknown => return None,
    };
    Some(Split {
        vram,
        ram: need.checked_sub(vram)?,
        disk: 0,
    })
}

/// The light for a model of `size` bytes on `hardware`; unknown when either is missing or the
/// size is 0 (a size of nothing is no size).
pub fn assess(hardware: Option<Hardware>, size: Option<u64>) -> Fit {
    let (Some(hardware), Some(size)) = (hardware, size.filter(|size| *size > 0)) else {
        return Fit::default();
    };
    let need = required_bytes(size);
    let level = if need <= hardware.vram {
        FitLevel::Green
    } else if hardware.unified || need > hardware.vram.saturating_add(hardware.ram) {
        FitLevel::Red
    } else {
        FitLevel::Yellow
    };
    Fit {
        level,
        need: Some(need),
        vram: Some(hardware.vram),
        ram: Some(hardware.ram),
        unified: hardware.unified,
        split: vram_first(level, need, hardware.vram),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1 << 30;

    fn pc(vram_gib: u64, ram_gib: u64) -> Option<Hardware> {
        Some(Hardware {
            ram: ram_gib * GIB,
            vram: vram_gib * GIB,
            unified: false,
        })
    }

    #[test]
    fn the_buffer_is_a_share_of_the_file_with_a_minimum() {
        // 15 percent of 10 GB is 1.5 GB, more than the minimum.
        assert_eq!(required_bytes(10_000_000_000), 11_500_000_000);
        // A small file gets the minimum of 1 GiB.
        assert_eq!(required_bytes(2 * GIB), 3 * GIB);
        // A size near the top saturates instead of overflowing.
        assert_eq!(required_bytes(u64::MAX), u64::MAX);
    }

    #[test]
    fn three_stops_on_a_pc() {
        // 9 GB file + 1.35 GB buffer fits 12 GiB of video memory.
        let green = assess(pc(12, 32), Some(9_000_000_000));
        assert_eq!(green.level, FitLevel::Green);
        assert_eq!(green.need, Some(10_350_000_000));
        assert_eq!(green.vram, Some(12 * GIB));
        // 20 GB does not fit 12 GiB but fits with 32 GiB of RAM.
        assert_eq!(
            assess(pc(12, 32), Some(20_000_000_000)).level,
            FitLevel::Yellow
        );
        // 60 GB fits neither alone nor together.
        assert_eq!(
            assess(pc(12, 32), Some(60_000_000_000)).level,
            FitLevel::Red
        );
    }

    #[test]
    fn the_edges_count_as_fitting() {
        let hardware = pc(8, 16).unwrap();
        // Need exactly the VRAM: green. One byte more: yellow.
        let size = 8 * GIB - BUFFER_MIN;
        // The buffer of a file this large is 15 percent, so build the edge from the need itself.
        let need = required_bytes(size);
        let at = Hardware {
            vram: need,
            ..hardware
        };
        assert_eq!(assess(Some(at), Some(size)).level, FitLevel::Green);
        let below = Hardware {
            vram: need - 1,
            ..hardware
        };
        assert_eq!(assess(Some(below), Some(size)).level, FitLevel::Yellow);
        let tight = Hardware {
            vram: need - 1,
            ram: 1,
            unified: false,
        };
        assert_eq!(assess(Some(tight), Some(size)).level, FitLevel::Yellow);
        let over = Hardware {
            vram: need - 2,
            ram: 1,
            unified: false,
        };
        assert_eq!(assess(Some(over), Some(size)).level, FitLevel::Red);
    }

    #[test]
    fn no_graphics_card_means_yellow_or_red() {
        assert_eq!(
            assess(pc(0, 16), Some(4_000_000_000)).level,
            FitLevel::Yellow
        );
        assert_eq!(assess(pc(0, 16), Some(40_000_000_000)).level, FitLevel::Red);
    }

    #[test]
    fn shared_memory_has_no_yellow() {
        // 64 GiB machine, GPU share 48 GiB.
        let mac = Some(Hardware {
            ram: 64 * GIB,
            vram: 48 * GIB,
            unified: true,
        });
        let green = assess(mac, Some(20_000_000_000));
        assert_eq!(green.level, FitLevel::Green);
        assert!(green.unified);
        // Fits the whole memory but not the GPU's share: red, never yellow.
        assert_eq!(assess(mac, Some(55 * GIB)).level, FitLevel::Red);
    }

    #[test]
    fn unknown_size_or_hardware_makes_no_statement() {
        assert_eq!(assess(pc(12, 32), None), Fit::default());
        assert_eq!(assess(pc(12, 32), Some(0)), Fit::default());
        assert_eq!(assess(None, Some(GIB)), Fit::default());
        assert_eq!(Fit::default().level, FitLevel::Unknown);
        assert_eq!(Fit::default().need, None);
    }

    #[test]
    fn the_light_serializes_without_empty_fields() {
        let unknown = serde_json::to_value(Fit::default()).unwrap();
        assert_eq!(unknown, serde_json::json!({ "level": "unknown" }));
        let known = serde_json::to_value(assess(pc(12, 32), Some(9_000_000_000))).unwrap();
        assert_eq!(
            known,
            serde_json::json!({
                "level": "green",
                "need": 10_350_000_000u64,
                "vram": 12 * GIB,
                "ram": 32 * GIB,
                "split": { "vram": 10_350_000_000u64, "ram": 0, "disk": 0 },
            })
        );
    }

    #[test]
    fn the_split_fills_the_video_memory_first_and_adds_up() {
        let fit = assess(pc(12, 32), Some(20_000_000_000));
        let split = fit.split.unwrap();
        assert_eq!(split.vram, 12 * GIB);
        assert_eq!(split.ram, 23_000_000_000 - 12 * GIB);
        for size in [1, GIB, 9_000_000_000, 11 * GIB, 20_000_000_000, 38 * GIB] {
            for hardware in [pc(12, 32), pc(0, 64), pc(24, 24)] {
                let fit = assess(hardware, Some(size));
                assert_eq!(
                    fit.split.and_then(Split::total),
                    fit.split.and(fit.need),
                    "{size}"
                );
                assert_eq!(
                    fit.split.is_some(),
                    matches!(fit.level, FitLevel::Green | FitLevel::Yellow)
                );
            }
        }
        // Without a graphics card everything lies in RAM.
        let split = assess(pc(0, 16), Some(4_000_000_000)).split.unwrap();
        assert_eq!((split.vram, split.ram), (0, 4_000_000_000 + GIB));
    }

    #[test]
    fn a_model_that_does_not_fit_has_no_split() {
        assert_eq!(assess(pc(12, 32), Some(60_000_000_000)).split, None);
        assert_eq!(assess(pc(12, 32), None).split, None);
    }

    #[test]
    fn shared_memory_is_all_video_memory() {
        let mac = Some(Hardware {
            ram: 64 * GIB,
            vram: 48 * GIB,
            unified: true,
        });
        let fit = assess(mac, Some(20_000_000_000));
        assert_eq!(
            fit.split,
            Some(Split {
                vram: fit.need.unwrap(),
                ram: 0,
                disk: 0
            })
        );
        assert_eq!(assess(mac, Some(55 * GIB)).split, None);
        let folded = Split {
            vram: 1,
            ram: 2,
            disk: 3,
        }
        .unified();
        assert_eq!((folded.vram, folded.ram, folded.disk), (3, 0, 3));
    }

    #[test]
    fn a_reported_memory_serializes_flat() {
        let memory = Memory {
            split: Split {
                vram: 1,
                ram: 2,
                disk: 3,
            },
            context: None,
        };
        assert_eq!(
            serde_json::to_value(memory).unwrap(),
            serde_json::json!({ "vram": 1, "ram": 2, "disk": 3 })
        );
    }
}
