---
title: "Measurement: Hangar in a Linux VM without 3D acceleration"
type: source
tags: [linux, webkitgtk, performance, power, measurement]
sources: []
raw: raw/2026-12-18-software-rendering-measurement.md
url: https://docs.oasis-open.org/virtio/virtio/v1.2/virtio-v1.2.html
retrieved: 2026-12-18
created: 2026-12-18
updated: 2026-12-18
---

# Measurement: Hangar in a Linux VM without 3D acceleration

CPU of Hangar and the desktop in a QEMU VM on a virtio GPU without virgl, before and after the
power saving mode started on software rendering, plus what WebKitGTK tells about its renderer.

## Key points
- With the animations running, WebKit's web process took 238 % and gnome-shell 167 % of one core
  at rest; with them stilled 6 % and 4 %.
- WebKitGTK 2.52 masks the WebGL renderer: `RENDERER` is "WebKit WebGL" and the unmasked name of
  `WEBGL_debug_renderer_info` is "Apple GPU", even on Mesa's software rasterizer. The window cannot
  tell software rendering by itself on Linux.
- The DRM card's driver is `virtio-pci`; its virtio child `virtio1` has the driver `virtio_gpu` and
  a `features` file of bit characters, bit 0 first, where bit 0 (`VIRTIO_GPU_F_VIRGL`) was 0.

## Significance for Hangar
The backend decides from the DRM drivers ([[software-rendering]]).
