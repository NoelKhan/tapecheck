# tapecheck

**Try it: https://noelkhan.github.io/tapecheck/**

Drop a self-tape into a web page and find out whether it will pass the casting platform's upload
spec: loudness, true peak, clipping, room noise, dead air, length, file size and format. Then
press one button to trim the dead air, normalise the sound, rename the file and re-encode it
under the size cap.

**Nothing is uploaded.** The page is static. ffmpeg runs inside your browser tab as WebAssembly
([ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm), single-threaded core), and the file is
read in place from your disk. There is no server and no analytics. The browser tests check that
the page makes no request beyond its own origin.

## Why

Self-taping actors usually find out that a file is too big or too quiet only after an upload
fails, often close to a deadline. The self-tape apps record and upload your take. None of them
measures the file against the platform's spec without sending it somewhere. tapecheck is the
browser version of [tape-qc](https://github.com/NoelKhan/tape-qc) (a command-line preflight) for actors who will never
open a terminal.

## Quick start

```bash
npm ci
npm run build                # dist/: the page, app.js, presets.json and the ffmpeg.wasm files
npm run serve                # http://127.0.0.1:8787
```

Open the page, pick the platform, optionally enter the brief's length limit and your name, and
drop a video.

```bash
bash ci/run.sh               # full local CI: types, lint, format, shellcheck, unit, browser tests
bash ci/run.sh --fast        # no browser
npm run fixtures             # the 11 generated test clips in .data/fixtures
```

You need Node 22+. Only the browser tests need ffmpeg, which generates the fixtures and checks
the packaged output. They also bind a local port, so in the Claude Code sandbox run them
unsandboxed.

## What it checks

| Check                  | Green           | Amber                 | Red           | Source                               |
| ---------------------- | --------------- | --------------------- | ------------- | ------------------------------------ |
| Loudness (EBU R128)    | -26 to -14 LUFS | -32 to -11 LUFS       | outside amber | tape-qc bands                        |
| True peak              | ≤ -1 dBTP       | ≤ 0 dBTP              | > 0 dBTP      | tape-qc bands                        |
| Clipping               | 0 events        | ≤ 3 events            | > 3 events    | tape-qc bands                        |
| Noise floor            | ≤ -55 dBFS      | ≤ -45 dBFS            | louder        | tape-qc bands                        |
| Dead air (head + tail) | ≤ 3 s           | more                  | never         | tape-qc bands                        |
| Duration               | within brief    | under the brief's min | over the max  | the brief you type in                |
| File size              | under the cap   |                       | over the cap  | platform preset, or a stricter brief |
| Format                 | listed          | listed on some pages  | not listed    | platform preset                      |
| HDR (Spotlight only)   | SDR             | HLG/PQ                |               | platform preset                      |
| Audio track            |                 |                       | missing       |                                      |

The bands are copied from `tape-qc/src/tape_qc/checks.py`, so both tools give the same verdict.
Each row in the page explains why the check matters and how to fix it.

## Platform presets

`presets/platforms.yaml` holds the upload specs for Actors Access (Eco Cast), Casting Networks,
Spotlight and WeAudition. It is shared data: tape-qc can read the same file (see
`tape-qc/ROADMAP.md`). Every preset cites the help pages it came from and the date they were read
(the page shows that "last verified" date). Anything a platform does not publish is `null` and is
listed under `unconfirmed`, so it is never guessed. Where a platform's own pages disagree, the
preset uses the stricter value and records the conflict.

As read on 2026-12-13:

| Platform         | Size cap               | Formats                           | Recommended | Notes                                              |
| ---------------- | ---------------------- | --------------------------------- | ----------- | -------------------------------------------------- |
| Actors Access    | 500 MB (1 GB for reps) | not listed ("many formats")       | not stated  | tapecheck treats MP4/MOV/M4V as safe               |
| Casting Networks | 300 MB                 | mp4, mov (+ m4v, mkv on one page) | 720p        |                                                    |
| Spotlight        | none published         | mp4, mov, webm, mkv, avi, mpeg, … | 720p        | asks for HDR off; names: performer, project, scene |
| WeAudition       | unpublished            | unpublished                       | unpublished | sound and length checks only                       |

To correct one, change the value, the source URL and the `verified` date together and open a pull
request. The build (`npm run build`) fails if a preset has no source, has a bad date, or leaves a
limit `null` without listing it under `unconfirmed`.

## The Package button

On desktop browsers it:

1. trims the silence before the first line and after the last, keeping 0.4 s either side
   (`silencedetect` at -45 dB, like tape-qc)
2. measures with `loudnorm` and normalises to -16 LUFS / -1.5 dBTP in a second pass with
   `linear=true`
3. scales down to the platform's recommended height (720p for Casting Networks and Spotlight)
4. encodes H.264/AAC MP4. With a size cap it uses two-pass x264 at a bitrate worked out from the
   cap (94% safety, video capped at 8 Mb/s) and retries once at 85% if the file still comes out
   too big. Without a cap it uses CRF 20.
5. names the file from the platform's template, by default `{last}_{first}_{role}.mp4`

The x264 MB-tree is off (`mbtree=0`), because ffmpeg.wasm 0.12 truncates the pass-1 MB-tree file.
Phones get the checks only. Re-encoding a long 1080p take can run a phone out of memory.

## Architecture

```
presets/platforms.yaml ──build──▶ dist/presets.json
src/core/*.ts   pure TypeScript: bands, log parsers, PCM stats, checks, naming, ffmpeg arg plans
src/web/app.ts  the page: mounts the File into the ffmpeg worker (WORKERFS, no copy), runs
                1. ffmpeg -i (header: duration, streams, HDR transfer)
                2. silencedetect + ebur128 in one decode, writing mono 48 kHz f32 PCM
                   → clipping and noise floor computed in JS
                then evaluate() → red/amber/green table
dist/vendor/    @ffmpeg/ffmpeg (worker) and @ffmpeg/core (~32 MB wasm), copied from node_modules
```

ffprobe is not used, because in ffmpeg.wasm 0.12 it leaves the core unusable for the next call.
The input header from `ffmpeg -i` gives the same facts.

Tests:

- `tests/unit`: Node's test runner covers the parsers, the band edges, the presets and the
  packaging plan, with no ffmpeg needed.
- `tests/e2e`: Playwright drives Chromium. It drops the 1 good clip and 10 defect clips from
  `scripts/fixtures.sh`, generated with ffmpeg (no real footage is ever committed), and asserts
  every verdict. It packages an oversized take and checks the download with the system ffmpeg:
  it must be under the cap, about -16 LUFS, trimmed, and H.264/AAC.

## Use it

Live at **https://noelkhan.github.io/tapecheck/**. Open it, pick your casting platform and drop
in a take.

## Deploying

It is a static site, so any static host works. The public copy deploys itself to GitHub Pages:
`.github/workflows/pages.yml` runs `npm ci && npm run build` and publishes `dist/` (it includes
`.nojekyll`) with `actions/upload-pages-artifact` and `actions/deploy-pages` on every push to
`main`. To host it elsewhere, build it the same way and serve `dist/`. A custom domain such as
`tapecheck.app` would need a `CNAME` file in `dist/` plus DNS.

No COOP/COEP headers are needed because the single-threaded core does not use
SharedArrayBuffer. The page sets a strict Content-Security-Policy, and every script and wasm file
is same-origin.

## Honest limits

- Platform limits change without notice. Each preset shows when it was last verified and links to
  its sources. WeAudition publishes no limits at all.
- Framing, face exposure and eyeline are not checked yet. tape-qc checks them on the command line.
- The checks are measurements, not taste. Green means the file is technically sound, not that
  the take is good.
- ffmpeg in the browser is several times slower than native, and the core download is about
  30 MB the first time. A 4-minute 1080p take can take minutes to package.
- Packaging is desktop-only and re-encodes once. If you export carefully from an editor, use
  tapecheck as a check only.
- The tests use generated clips, so the thresholds have not yet been tested on real phone tapes.
- Downmixing to mono for the clipping and noise checks can hide clipping on a single stereo
  channel.

## License

MIT. See [LICENSE](LICENSE).
