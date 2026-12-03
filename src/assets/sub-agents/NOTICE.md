# Sub-agent figures: origin

`<role>-<nn>.webp` are the still figures Hangar's own sub-agents wear (240 × 360, WebP with
alpha). Their idle loops are in [`../sub-agents-animated/`](../sub-agents-animated/NOTICE.md).
Statements below are limited to what the files and the project's records show; anything else is
marked "not recorded".

## How they were made

The figures are AI-generated images, not drawings by hand.

- **Generator:** 34 of the 41 master images carry C2PA content credentials signed by OpenAI. The
  manifests name the software agent `ChatGPT`, version `gpt-image`, and the IPTC digital source
  type `trainedAlgorithmicMedia`, and record creation between 2026-11-15 and 2026-11-21. The exact
  model version behind `gpt-image` is not recorded.
- **Without credentials:** the masters of `backend-02`, `developer-03`, `frontend-03`,
  `manager-03`, `researcher-03`, `security-03` and `tester-02` carry no content credentials. Their
  generator is not recorded.
- **Prompts:** not recorded.
- **Processing:** the masters (1254 × 1254 PNG with alpha, kept outside the repository) were
  cropped to the figure and scaled onto the portrait canvas by `tools/figures.py`. The bundled WebP
  files keep no metadata, so the content credentials are not in them.

## License

- **License of these files:** Copyright (c) 2026 Feoren. All rights reserved. The figures were
  made privately for Hangar and are not covered by the MIT License of the app. Using, copying or
  changing them outside Hangar needs the owner's written permission.
- **Generator's license or terms for its output:** not recorded.

## Trademarks

Some figures carry emblems that resemble third-party marks: `backend-03` shows a whale like
Docker's, a helm wheel like Kubernetes' and a penguin like Tux, and `n8n-01`, `n8n-02`, `n8n-03`
and `comfyui-01` carry node-chain emblems in the style of n8n's logo. They were drawn by the
generator, not taken from logo files. These marks belong to their owners, and their appearance does not imply that any owner
endorses or is affiliated with Hangar.
