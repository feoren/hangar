//! Whether the window is drawn without a graphics processor, for the power saving mode (evidence:
//! docs/wiki/pages/platforms/software-rendering.md).
//!
//! There every animation frame is painted by the processor: in a Linux VM without 3D acceleration
//! Hangar took 1.5 to 2 cores at rest, the desktop as much again, and 2 % without its animations.
//! The window asks once at start and then saves energy as on battery.
//!
//! - Linux: the DRM devices in `/sys/class/drm`. WebKitGTK masks the WebGL renderer name ("Apple
//!   GPU"), so the window cannot tell for itself. Software it is where at least one card is there
//!   and every card is a display-only driver (a VM's or firmware framebuffer, a virtio GPU without
//!   virgl), or where `LIBGL_ALWAYS_SOFTWARE` forces Mesa's rasterizer. No card at all says
//!   nothing, and a GPU node outside DRM wins over display-only cards: WSLg and a Hyper-V VM with
//!   GPU partitioning render on the host's GPU through `/dev/dxg`, NVIDIA's own driver without
//!   `nvidia_drm` leaves only the firmware framebuffer as a card.
//! - Windows and macOS: no answer here; WebView2 names its rasterizer to WebGL, and the window
//!   reads it there (src/renderer.ts).

use std::fs;
use std::path::Path;

/// Kernel DRM drivers that only scan out a framebuffer and give Mesa nothing to render with.
const DISPLAY_ONLY: &[&str] = &[
    "ast",
    "bochs",
    "bochs-drm",
    "cirrus",
    "cirrus-qemu",
    "gm12u320",
    "gud",
    "hyperv_drm",
    "mgag200",
    "qxl",
    "simple-framebuffer",
    "simpledrm",
    "udl",
    "vboxvideo",
    "vkms",
];

/// The virtio GPU driver; with the virgl feature it renders on the host's GPU, without it not.
const VIRTIO_GPU: &str = "virtio_gpu";

/// One DRM card: its kernel driver and, for a virtio GPU, whether the host offers virgl 3D.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DrmCard {
    pub driver: Option<String>,
    pub virgl: Option<bool>,
}

impl DrmCard {
    /// Whether this card gives Mesa no GPU to render with. An unknown driver counts as a GPU: a
    /// wrong yes would still the animations on a machine that draws them fine.
    fn display_only(&self) -> bool {
        match self.driver.as_deref() {
            Some(VIRTIO_GPU) => self.virgl == Some(false),
            Some(driver) => DISPLAY_ONLY.contains(&driver),
            None => false,
        }
    }
}

/// Device nodes of GPUs that render without a DRM card of their own: `/dev/dxg` (WSLg, Hyper-V GPU
/// partitioning) and NVIDIA's own driver.
#[cfg(target_os = "linux")]
const GPU_NODES: &[&str] = &["/dev/dxg", "/dev/nvidiactl", "/proc/driver/nvidia"];

/// Software rendering where Mesa is forced to it, or where cards are there, none is a GPU and no
/// GPU node outside DRM is there either.
pub fn classify(cards: &[DrmCard], forced_software: bool, gpu_node_present: bool) -> bool {
    forced_software
        || (!gpu_node_present && !cards.is_empty() && cards.iter().all(DrmCard::display_only))
}

/// The virgl bit of a virtio device's `features` file: one `0` or `1` per feature bit, bit 0
/// first, and `VIRTIO_GPU_F_VIRGL` is bit 0 (virtio spec, "GPU Device", feature bits).
pub fn virgl_from_features(features: &str) -> Option<bool> {
    match features.trim().chars().next() {
        Some('1') => Some(true),
        Some('0') => Some(false),
        _ => None,
    }
}

/// Whether Mesa's `LIBGL_ALWAYS_SOFTWARE` is set to a true value.
pub fn forced_by(value: Option<&str>) -> bool {
    matches!(value.map(str::trim), Some(v) if !v.is_empty() && v != "0" && !v.eq_ignore_ascii_case("false"))
}

/// The last part of the link at `path`, such as the driver behind `device/driver`.
fn link_name(path: &Path) -> Option<String> {
    let target = fs::read_link(path).ok()?;
    target.file_name()?.to_str().map(str::to_owned)
}

/// Reads one card folder of `/sys/class/drm`. A virtio GPU sits on a virtio device below its PCI
/// device (`device/virtio1`), whose own driver link and `features` file tell it apart.
fn read_card(card: &Path) -> DrmCard {
    let device = card.join("device");
    let virtio = fs::read_dir(&device).ok().and_then(|entries| {
        entries.flatten().map(|entry| entry.path()).find(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("virtio"))
        })
    });
    if let Some(virtio) = virtio {
        if let Some(driver) = link_name(&virtio.join("driver")) {
            let virgl = fs::read_to_string(virtio.join("features"))
                .ok()
                .and_then(|text| virgl_from_features(&text));
            return DrmCard {
                driver: Some(driver),
                virgl,
            };
        }
    }
    DrmCard {
        driver: link_name(&device.join("driver")),
        virgl: None,
    }
}

/// Every card of a `drm` class folder (`card0`, `card1`; not the connectors such as
/// `card0-Virtual-1`, nor the render nodes); an unreadable folder gives none.
pub fn read_cards(dir: &Path) -> Vec<DrmCard> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|entry| entry.file_name().to_str().map(str::to_owned))
        .filter(|name| {
            name.strip_prefix("card")
                .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()))
        })
        .collect();
    names.sort();
    names
        .iter()
        .map(|name| read_card(&dir.join(name)))
        .collect()
}

/// Whether the window is drawn without a graphics processor.
#[cfg(target_os = "linux")]
pub fn software_rendering() -> bool {
    let forced = std::env::var("LIBGL_ALWAYS_SOFTWARE").ok();
    classify(
        &read_cards(Path::new("/sys/class/drm")),
        forced_by(forced.as_deref()),
        GPU_NODES.iter().any(|node| Path::new(node).exists()),
    )
}

/// Whether the window is drawn without a graphics processor; the window tells for itself here.
#[cfg(not(target_os = "linux"))]
pub fn software_rendering() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(driver: &str, virgl: Option<bool>) -> DrmCard {
        DrmCard {
            driver: Some(driver.to_owned()),
            virgl,
        }
    }

    #[test]
    fn display_only_cards_mean_software() {
        assert!(classify(&[card("simpledrm", None)], false, false));
        assert!(classify(&[card("bochs-drm", None)], false, false));
        assert!(classify(&[card("hyperv_drm", None)], false, false));
        assert!(classify(&[card(VIRTIO_GPU, Some(false))], false, false));
        assert!(classify(
            &[card("simpledrm", None), card("qxl", None)],
            false,
            false
        ));
    }

    #[test]
    fn any_gpu_means_hardware() {
        for driver in [
            "i915", "xe", "amdgpu", "radeon", "nouveau", "nvidia", "vmwgfx",
        ] {
            assert!(!classify(&[card(driver, None)], false, false), "{driver}");
        }
        assert!(!classify(&[card(VIRTIO_GPU, Some(true))], false, false));
        // The firmware framebuffer next to a real GPU, as at early boot.
        assert!(!classify(
            &[card("simpledrm", None), card("amdgpu", None)],
            false,
            false
        ));
    }

    #[test]
    fn unknown_means_hardware() {
        // No card at all, as under WSLg, which draws on the host's GPU.
        assert!(!classify(&[], false, false));
        assert!(!classify(&[DrmCard::default()], false, false));
        // A virtio GPU whose features could not be read.
        assert!(!classify(&[card(VIRTIO_GPU, None)], false, false));
    }

    #[test]
    fn a_gpu_outside_drm_means_hardware() {
        // Hyper-V GPU partitioning renders through /dev/dxg next to hyperv_drm; NVIDIA's own
        // driver without nvidia_drm leaves only simpledrm as a card.
        assert!(!classify(&[card("hyperv_drm", None)], false, true));
        assert!(!classify(&[card("simpledrm", None)], false, true));
        assert!(classify(&[card("simpledrm", None)], true, true));
    }

    #[test]
    fn mesa_forced_to_software_wins() {
        assert!(classify(&[card("amdgpu", None)], true, false));
        assert!(classify(&[], true, false));
        assert!(forced_by(Some("1")));
        assert!(forced_by(Some("true")));
        assert!(!forced_by(Some("0")));
        assert!(!forced_by(Some("false")));
        assert!(!forced_by(Some("")));
        assert!(!forced_by(None));
    }

    #[test]
    fn the_virgl_bit_is_the_first_feature() {
        // Read in a QEMU VM with `-device virtio-vga` and no 3D.
        assert_eq!(
            virgl_from_features(
                "0100000000000000000000000000110010000000100000000000000000000000\n"
            ),
            Some(false)
        );
        assert_eq!(virgl_from_features("1100000000000000"), Some(true));
        assert_eq!(virgl_from_features(""), None);
        assert_eq!(virgl_from_features("x"), None);
    }

    #[test]
    fn a_missing_folder_has_no_cards() {
        let dir = crate::test_support::TempDir::new("graphics-none");
        assert!(read_cards(&dir.path().join("missing")).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn cards_are_read_from_sysfs_links() {
        use std::os::unix::fs::symlink;

        let dir = crate::test_support::TempDir::new("graphics-sysfs");
        let root = dir.path();
        let drivers = root.join("bus");
        for driver in ["virtio-pci", VIRTIO_GPU, "simpledrm"] {
            fs::create_dir_all(drivers.join(driver)).expect("driver folder");
        }
        let drm = root.join("drm");
        // card0: a virtio GPU on its PCI device, without virgl.
        let virtio = drm.join("card0/device/virtio1");
        fs::create_dir_all(&virtio).expect("virtio folder");
        symlink(drivers.join("virtio-pci"), drm.join("card0/device/driver")).expect("pci link");
        symlink(drivers.join(VIRTIO_GPU), virtio.join("driver")).expect("virtio link");
        fs::write(virtio.join("features"), "0100\n").expect("features");
        // card1: the firmware framebuffer.
        fs::create_dir_all(drm.join("card1/device")).expect("card1");
        symlink(drivers.join("simpledrm"), drm.join("card1/device/driver")).expect("link");
        // A connector and a render node are no cards.
        fs::create_dir_all(drm.join("card0-Virtual-1")).expect("connector");
        fs::create_dir_all(drm.join("renderD128")).expect("render node");

        let cards = read_cards(&drm);
        assert_eq!(
            cards,
            vec![card(VIRTIO_GPU, Some(false)), card("simpledrm", None)]
        );
        assert!(classify(&cards, false, false));
    }
}
