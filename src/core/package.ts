// The Package button's plan: trim dead air, two-pass loudnorm (linear=true), scale to the
// platform's recommended height, and a size-capped two-pass x264 encode with one retry at 85%
// of the bitrate. Ported from tape-qc/src/tape_qc/package.py, minus the slate card (v2).
// Everything here only builds ffmpeg arguments, so it is unit-tested without ffmpeg.

export const AUDIO_KBPS = 128;
export const MAX_VIDEO_KBPS = 8000; // no point inflating a small take to fill the cap
export const RETRY_FACTOR = 0.85;
export const TARGET_LUFS = -16;
export const TARGET_TP = -1.5;
export const PAD_SECONDS = 0.4;

export function videoKbps(capMb: number, seconds: number, safety = 0.94): number {
  const total = (capMb * 1e6 * 8 * safety) / seconds / 1000;
  return Math.floor(Math.max(50, Math.min(MAX_VIDEO_KBPS, total - AUDIO_KBPS)));
}

export function trimWindow(
  speech: { start: number; end: number; silent: boolean },
  duration: number,
  pad = PAD_SECONDS,
): { ss: number; to: number } {
  if (speech.silent) return { ss: 0, to: duration };
  return { ss: Math.max(0, speech.start - pad), to: Math.min(duration, speech.end + pad) };
}

const f3 = (v: number) => v.toFixed(3);

export function measureArgs(input: string, w: { ss: number; to: number }): string[] {
  const af = `loudnorm=I=${TARGET_LUFS}:TP=${TARGET_TP}:LRA=11:print_format=json`;
  return ["-ss", f3(w.ss), "-to", f3(w.to), "-i", input, "-vn", "-af", af, "-f", "null", "-"];
}

export function loudnormFilter(m: Record<string, string>): string {
  for (const k of ["input_i", "input_tp", "input_lra", "input_thresh", "target_offset"])
    if (!(k in m)) throw new Error(`loudnorm measurement is missing ${k}`);
  return (
    `loudnorm=I=${TARGET_LUFS}:TP=${TARGET_TP}:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:` +
    `measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:` +
    `offset=${m.target_offset}:linear=true`
  );
}

export function videoFilter(height: number | null, srcHeight: number): string {
  const parts: string[] = [];
  if (height && srcHeight > height) parts.push(`scale=-2:${height}`);
  parts.push("format=yuv420p");
  return parts.join(",");
}

export interface EncodePlan {
  passes: string[][]; // ffmpeg argument lists, run in order
  kbps: number | null; // null = quality-based (no cap)
}

/** One attempt. With a cap: two x264 passes at a fixed bitrate. Without: a single CRF 20 pass. */
export function encodePlan(opts: {
  input: string;
  output: string;
  window: { ss: number; to: number };
  loudnorm: string;
  vf: string;
  kbps: number | null;
  passlog?: string;
}): EncodePlan {
  const { input, output, window, loudnorm, vf, kbps } = opts;
  const src = ["-ss", f3(window.ss), "-to", f3(window.to), "-i", input];
  // mbtree=0: ffmpeg.wasm 0.12 (ffmpeg 5.1) leaves pass 1's .mbtree file truncated, so pass 2
  // fails with "Incomplete MB-tree stats file". Plain two-pass rate control still hits the cap.
  const x264 = ["-c:v", "libx264", "-preset", "veryfast", "-x264-params", "mbtree=0", "-vf", vf];
  const audio = ["-af", `${loudnorm},aresample=48000`, "-c:a", "aac", "-b:a", `${AUDIO_KBPS}k`, "-ar", "48000"];
  const fin = ["-movflags", "+faststart", "-y", output];
  if (kbps === null) return { kbps, passes: [[...src, ...x264, "-crf", "20", ...audio, ...fin]] };
  const rate = ["-b:v", `${kbps}k`, "-maxrate", `${Math.floor(kbps * 1.5)}k`, "-bufsize", `${kbps * 2}k`];
  const log = opts.passlog ?? "x264pass";
  return {
    kbps,
    passes: [
      [...src, ...x264, ...rate, "-pass", "1", "-passlogfile", log, "-an", "-f", "null", "-"],
      [...src, ...x264, ...rate, "-pass", "2", "-passlogfile", log, ...audio, ...fin],
    ],
  };
}
