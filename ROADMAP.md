# Roadmap

## Now (v1)

- Static page that runs ffmpeg.wasm in the tab and checks loudness, true peak, clipping, noise
  floor, dead air, duration, file size, format and HDR. Nothing is uploaded.
- Platform presets for Actors Access, Casting Networks, Spotlight and WeAudition in
  `presets/platforms.yaml`, with sources, a "last verified" date and unconfirmed fields.
- Package button (desktop only): dead-air trim, two-pass loudnorm, scale to the recommended
  height, size-capped two-pass x264 with an 85% retry, and the platform's naming.
- Unit tests and Playwright tests on 1 good and 10 defective generated clips. Local CI and a
  GitHub workflow.
- Live on GitHub Pages at https://noelkhan.github.io/tapecheck/, deployed from the public copy.

## Next

1. Face framing and face exposure with MediaPipe's web face detector, using tape-qc's headroom
   and centring bands.
2. Re-check the presets every quarter and add a reminder when a preset's `verified` date passes
   90 days.
3. More platforms that publish specs, such as Backstage and Casting Frontier. Corrections from
   actors by pull request.
4. Slate card on the package (tape-qc draws one; the browser can draw it on a canvas).
5. Per-channel clipping, so one hot stereo channel is not hidden by the mono downmix.

## Later

- A custom domain (tapecheck.app) for the Pages site.

- Multi-threaded core where the host can send COOP/COEP headers (faster on big takes).
- Batch mode: check several takes and compare them (shared with tape-qc's roadmap).
- A link to the matching home-studio-app library topic from each failed check.
