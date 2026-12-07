//! The memory of this computer that decides whether a local model runs ([`crate::model_fit`]):
//! physical memory and the largest dedicated video memory (VRAM), read once and kept, because
//! neither changes while Hangar runs. Totals only, never the free part: what is free now says
//! nothing about what a model may use after other programs close.
//!
//! - Windows: DXGI's `DedicatedVideoMemory` of every hardware adapter (the largest counts, a
//!   hybrid laptop's discrete card, not its integrated one); software adapters are skipped.
//! - Linux: amdgpu's `mem_info_vram_total` and NVIDIA's `memory.total` from `nvidia-smi`, the
//!   largest of all. No card found (an integrated GPU, a driver without these figures) reads as
//!   0: such a model needs main memory, which the light then says. A loaded NVIDIA driver whose
//!   `nvidia-smi` is missing or gives no figure is unknown, never 0: the card is there.
//! - macOS on Apple Silicon: one shared memory; the GPU's share is `iogpu.wired_limit_mb` when
//!   that is above 0, else [`APPLE_GPU_SHARE_PERCENT`] of `hw.memsize` (an estimate; macOS may
//!   allow more or less). Intel Macs: unknown.
//! - Anything the platform does not give: `None`, and the light stays grey.

use std::sync::OnceLock;

use crate::model_fit::Hardware;

/// The share of the shared memory an Apple GPU may wire by default, in percent.
pub const APPLE_GPU_SHARE_PERCENT: u64 = 75;

const MIB: u64 = 1 << 20;

/// The hardware of this computer, read on the first call; `None` when physical memory or, on
/// Windows, the adapter list cannot be read.
pub fn detect() -> Option<Hardware> {
    static HARDWARE: OnceLock<Option<Hardware>> = OnceLock::new();
    *HARDWARE.get_or_init(platform::read)
}

/// The largest figure of a list of adapters' memory, 0 for none.
pub fn largest(totals: impl IntoIterator<Item = u64>) -> u64 {
    totals.into_iter().max().unwrap_or(0)
}

/// Memory in bytes of every device from `nvidia-smi --query-gpu=memory.total
/// --format=csv,noheader,nounits`: one line per device with the figure in MiB. A line that is no
/// number (`[N/A]`) is skipped.
pub fn parse_nvidia_total(text: &str) -> Vec<u64> {
    text.lines()
        .filter_map(|line| line.trim().parse::<u64>().ok())
        .map(|mib| mib.saturating_mul(MIB))
        .collect()
}

/// A number in a sysfs file (`mem_info_vram_total`), in bytes.
pub fn parse_sysfs_bytes(text: &str) -> Option<u64> {
    text.trim().parse().ok()
}

/// The memory an Apple GPU may use: `wired_limit_mb` (the `iogpu.wired_limit_mb` setting) in
/// MiB when it is above 0, else [`APPLE_GPU_SHARE_PERCENT`] of the physical memory. Never more
/// than the memory itself.
pub fn apple_gpu_budget(memsize: u64, wired_limit_mb: Option<u64>) -> u64 {
    let budget = match wired_limit_mb {
        Some(mb) if mb > 0 => mb.saturating_mul(MIB),
        _ => {
            (memsize / 100) * APPLE_GPU_SHARE_PERCENT
                + (memsize % 100) * APPLE_GPU_SHARE_PERCENT / 100
        }
    };
    budget.min(memsize)
}

#[cfg(windows)]
mod platform {
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE,
    };

    use super::{largest, Hardware};

    pub fn read() -> Option<Hardware> {
        let ram = crate::system_usage::total_memory()?;
        // SAFETY: CreateDXGIFactory1 has no preconditions; the interface is released on drop.
        let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1() }.ok()?;
        let mut dedicated = Vec::new();
        for index in 0.. {
            // SAFETY: A live factory; an index past the last adapter returns an error.
            let Ok(adapter) = (unsafe { factory.EnumAdapters1(index) }) else {
                break;
            };
            // SAFETY: A live adapter; the description is returned by value.
            let Ok(desc) = (unsafe { adapter.GetDesc1() }) else {
                continue;
            };
            if desc.Flags & (DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32) == 0 {
                dedicated.push(desc.DedicatedVideoMemory as u64);
            }
        }
        Some(Hardware {
            ram,
            vram: largest(dedicated),
            unified: false,
        })
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::fs;

    use crate::bounded_output::{output_within, TOOL_LIMIT};

    use super::{largest, parse_nvidia_total, parse_sysfs_bytes, Hardware};

    const NVIDIA_SMI: &str = "/usr/bin/nvidia-smi";
    /// Present while NVIDIA's own kernel driver is loaded.
    const NVIDIA_DRIVER: &str = "/proc/driver/nvidia";

    pub fn read() -> Option<Hardware> {
        let ram = crate::system_usage::total_memory()?;
        let mut totals = amdgpu_totals();
        let nvidia = if std::path::Path::new(NVIDIA_SMI).is_file() {
            output_within(
                NVIDIA_SMI,
                &["--query-gpu=memory.total", "--format=csv,noheader,nounits"],
                TOOL_LIMIT,
            )
            .map(|output| parse_nvidia_total(&String::from_utf8_lossy(&output)))
            .unwrap_or_default()
        } else {
            Vec::new()
        };
        // A card whose memory could not be read must not count as no card.
        if nvidia.is_empty() && std::path::Path::new(NVIDIA_DRIVER).exists() {
            return None;
        }
        totals.extend(nvidia);
        Some(Hardware {
            ram,
            vram: largest(totals),
            unified: false,
        })
    }

    /// `mem_info_vram_total` of every amdgpu card; other drivers have no such file.
    fn amdgpu_totals() -> Vec<u64> {
        let Ok(entries) = fs::read_dir("/sys/class/drm") else {
            return Vec::new();
        };
        entries
            .flatten()
            .filter(|entry| {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                name.strip_prefix("card")
                    .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            })
            .filter_map(|entry| {
                parse_sysfs_bytes(
                    &fs::read_to_string(entry.path().join("device/mem_info_vram_total")).ok()?,
                )
            })
            .collect()
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{apple_gpu_budget, Hardware};

    /// An integer sysctl of 4 or 8 bytes; `None` when the name is unknown.
    fn sysctl_number(name: &std::ffi::CStr) -> Option<u64> {
        let mut buffer = [0u8; 8];
        let mut size = buffer.len();
        // SAFETY: `buffer` is writable for `size` bytes and `name` is NUL-terminated; the call
        // writes at most `size` bytes and sets `size` to the length it wrote.
        let status = unsafe {
            libc::sysctlbyname(
                name.as_ptr(),
                buffer.as_mut_ptr().cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };
        match (status, size) {
            (0, 4) => Some(u64::from(u32::from_ne_bytes(buffer[..4].try_into().ok()?))),
            (0, 8) => Some(u64::from_ne_bytes(buffer)),
            _ => None,
        }
    }

    pub fn read() -> Option<Hardware> {
        // Intel Macs may carry a discrete GPU Hangar does not read: unknown rather than a guess.
        if !cfg!(target_arch = "aarch64") {
            return None;
        }
        let ram = sysctl_number(c"hw.memsize")?;
        Some(Hardware {
            ram,
            vram: apple_gpu_budget(ram, sysctl_number(c"iogpu.wired_limit_mb")),
            unified: true,
        })
    }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
mod platform {
    use super::Hardware;

    pub fn read() -> Option<Hardware> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1 << 30;

    #[test]
    fn nvidia_totals_come_in_mib_per_device() {
        // A hybrid laptop with two NVIDIA devices, a missing figure and an empty line.
        let text = "12288\n4096\n[N/A]\n\n  8192  \n";
        assert_eq!(parse_nvidia_total(text), [12 * GIB, 4 * GIB, 8 * GIB]);
        assert!(parse_nvidia_total("").is_empty());
        assert!(parse_nvidia_total("No devices were found").is_empty());
    }

    #[test]
    fn sysfs_totals_are_plain_numbers() {
        assert_eq!(parse_sysfs_bytes("17163091968\n"), Some(17_163_091_968));
        assert_eq!(parse_sysfs_bytes("n/a"), None);
        assert_eq!(parse_sysfs_bytes(""), None);
    }

    #[test]
    fn the_adapter_with_the_most_dedicated_memory_counts() {
        assert_eq!(largest([2 * GIB, 12 * GIB, 512 << 20]), 12 * GIB);
        assert_eq!(largest([]), 0);
    }

    #[test]
    fn apple_takes_the_wired_limit_or_three_quarters() {
        let memsize = 64 * GIB;
        // 0 and missing both mean "the default".
        assert_eq!(apple_gpu_budget(memsize, Some(0)), 48 * GIB);
        assert_eq!(apple_gpu_budget(memsize, None), 48 * GIB);
        // A limit set by the user wins, in MiB (56 GiB).
        assert_eq!(apple_gpu_budget(memsize, Some(57_344)), 56 * GIB);
        // A limit above the memory is capped at the memory.
        assert_eq!(apple_gpu_budget(memsize, Some(1_000_000)), memsize);
    }

    #[test]
    fn this_machine_reads_without_panicking() {
        // Nothing is asserted about the numbers: the CI machines differ.
        if let Some(hardware) = detect() {
            assert!(hardware.ram > 0);
            assert_eq!(detect(), Some(hardware));
        }
    }
}
