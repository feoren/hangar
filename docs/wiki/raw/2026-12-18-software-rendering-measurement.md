# Measurement: Hangar in a Linux VM without 3D acceleration (2026-12-18)

Platform: QEMU/KVM VM (`-device virtio-vga`, no virgl), Ubuntu 24.04, GNOME on Wayland,
WebKitGTK 2.52.6 (`libwebkit2gtk-4.1-0 2.52.6-0ubuntu0.24.04.2`), Mesa 25.2.8. Hangar 0.23.0 debug
build (`cargo build --features tauri/custom-protocol`), window visible, one idle login shell.

CPU share over 10 s (100 % = one core), `/proc/<pid>/stat` utime + stime:

| Build | WebKitWebProcess | gnome-shell |
| --- | --- | --- |
| before (animations running) | 238 % | 167 % |
| after (power saving from software rendering) | 6 % | 4 % |

DRM devices in the VM:

```
/sys/class/drm/card0/device/driver -> ../../../bus/pci/drivers/virtio-pci
/sys/class/drm/card0/device/virtio1/driver -> ../../../../bus/virtio/drivers/virtio_gpu
/sys/class/drm/card0/device/virtio1/features
0100000000000000000000000000110010000000100000000000000000000000
```

Bit 0 (`VIRTIO_GPU_F_VIRGL`) is 0, bit 1 (`VIRTIO_GPU_F_EDID`) is 1.

WebGL renderer as WebKitGTK reports it (a Python GTK window with a `WebKit2.WebView`, 4.1 API):

```
webgl2:plain=WebKit WebGL unmasked=Apple GPU | webgl:plain=WebKit WebGL unmasked=Apple GPU
hardware acceleration policy: WEBKIT_HARDWARE_ACCELERATION_POLICY_ALWAYS
MESA: error: ZINK: failed to choose pdev
libEGL warning: DRI2: failed to create screen
```
