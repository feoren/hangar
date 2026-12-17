---
title: Software rendering per platform
type: platform
tags: [power, linux, windows, webkitgtk, webview2, performance, contract]
sources: ["[[software-rendering-measurement]]"]
created: 2026-12-18
updated: 2026-12-18
---

# Software rendering per platform

Without a graphics processor the web view paints every animation frame on the processor; in a VM
Hangar then took more than two cores at rest and the desktop almost two more
([[software-rendering-measurement]]). Where Hangar sees that, it saves energy as on battery
([[power-detection]]): from the start, whatever the power source and the setting (which a machine
without a battery is not offered at all). The leaf at the end of the system bar names the reason
in its tooltip.

## Contract

- `src/renderer.ts` asks a throwaway WebGL context once for its renderer name and counts
  `llvmpipe`, `softpipe`, `swrast`, `SwiftShader`, `Software` and `Microsoft Basic Render Driver`
  as software. No context, or no readable name, counts as hardware.
- Command `software_rendering` (`src-tauri/src/graphics.rs`) answers for the backend; the window
  saves where either says yes.

## Linux

WebKitGTK masks the renderer as "Apple GPU" ([[software-rendering-measurement]]), so the backend
reads `/sys/class/drm/card<n>`:

- the driver behind `device/driver`, or for a virtio GPU the one behind `device/virtio<n>/driver`
  with the virgl bit (bit 0, the first character) of `device/virtio<n>/features`;
- software where at least one card is there and every card is display-only (`simpledrm`,
  `bochs-drm`, `cirrus`, `qxl`, `hyperv_drm`, `vboxvideo`, `mgag200`, `ast`, `udl`, `vkms` and the
  like, or `virtio_gpu` without virgl), or where `LIBGL_ALWAYS_SOFTWARE` is set to a true value;
- no card at all says nothing, and a GPU node outside DRM (`/dev/dxg`, `/dev/nvidiactl`,
  `/proc/driver/nvidia`) wins over display-only cards: WSLg and a Hyper-V VM with GPU partitioning
  render through `/dev/dxg`, and NVIDIA's own driver without `nvidia_drm` leaves only the firmware
  framebuffer as a card.

> [!question] Unverified
> That WSLg has no `/dev/dri/card*`, the GPU nodes named above, and that `vmwgfx` (VMware, VirtualBox SVGA) always renders
> with 3D; an unknown driver counts as a GPU, so a wrong guess keeps today's behavior.

## Windows and macOS

> [!question] Unverified
> WebView2 (Chromium, ANGLE) names its rasterizer in the unmasked renderer, such as "Microsoft
> Basic Render Driver" or "SwiftShader"; not measured on a machine without a GPU. WKWebView masks
> the name as WebKitGTK does, so on macOS nothing is detected.
