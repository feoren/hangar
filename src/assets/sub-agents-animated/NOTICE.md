# Sub-agent figures: idle loops

`<role>-<nn>.webp` are the calm idle loops of the still figures in
[`../sub-agents/`](../sub-agents/NOTICE.md) (animated WebP with alpha, 160 × 240, 80 frames at
16 fps, endless loop). The origin, license and trademark notes of the stills apply to them as well.
Statements below are limited to what the project's records show; anything else is marked "not
recorded".

## How they were made

The loops are AI-generated from the stills, one video per figure.

- **Video model:** Wan 2.2 image to video, 14B, run locally in ComfyUI as a first-last-frame
  workflow with the same master image as start and end frame (fp8 high-noise and low-noise
  models, the lightx2v 4-step LoRA, the Wan 2.1 VAE and the UMT5-XXL text encoder), at 480 × 832
  and 81 frames at 16 fps. Each figure has its own prompt describing a calm idle (hair, a short
  look at its prop, its smile); the prompts themselves are not recorded here.
- **Matting:** each frame was cut from its white background with BiRefNet (`BiRefNet_toonout`
  weights), smoothed over time, defringed, holes filled only where the still is opaque, and aligned
  to the still so a swap between still and loop does not move the figure.
- **`developer-02`:** rendered again with a stricter prompt; the prompt glyph on its screen is laid
  over each tracked frame so it keeps its shape.

## License

- **License of the video model, the LoRA and the matting weights:** not recorded.
- **License of these files:** Copyright (c) 2026 Feoren. All rights reserved, like the stills:
  the loops are not covered by the MIT License of the app.
