# Contributing to tapecheck

Thanks for helping. The most useful contribution is a correction to a platform's upload spec.

## Correcting a platform preset

Edit `presets/platforms.yaml`:

1. Change the value (for example `max_size_mb`).
2. Add or update the `sources` entry with the help page's URL, its title, and the date you read
   it (`read`).
3. Set `verified` to that date.
4. If the platform does not publish something, leave it `null` and list the field under
   `unconfirmed`. Please don't guess: a wrong limit costs someone an audition.

`npm run build` validates the file.

## Code

You need Node 22+ and, for the browser tests, ffmpeg.

```bash
npm ci
bash ci/run.sh --fast   # types, lint, format, shellcheck, unit tests
bash ci/run.sh          # plus the Playwright browser tests on generated clips
```

Sound thresholds come from tape-qc (`src/core/bands.ts` mirrors `tape-qc/src/tape_qc/checks.py`).
If you change one, change it in both tools, so an actor gets the same verdict from either.

Never commit real footage. Add a generated fixture to `scripts/fixtures.sh` instead.

## Where changes land

This project is developed inside a larger private monorepo and published as a copy. Pull
requests here are reviewed and applied upstream, then synced back, so the commit that lands may
look different from yours. You are credited as co-author.
