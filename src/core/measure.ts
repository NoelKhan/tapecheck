// Pure measurement helpers: parse ffmpeg logs and analyse decoded PCM.
// The algorithms follow tape-qc/src/tape_qc/audio.py so both tools agree.

export const AUDIO_RATE = 48000;
export const CLIP_LEVEL = 0.989; // about -0.1 dBFS
export const SILENCE_DB = -45;
export const SILENCE_MIN_S = 0.5;

export interface Loudness {
  integrated: number | null; // LUFS
  lra: number | null; // LU
  truePeak: number | null; // dBTP
}

export interface Probe {
  duration: number | null; // seconds
  formatName: string; // ffprobe format_name, e.g. "mov,mp4,m4a,3gp,3g2,mj2"
  video: { codec: string; width: number; height: number; transfer: string } | null;
  audio: { codec: string; channels: number; rate: number } | null;
}

export function db(x: number): number {
  return x > 0 ? 20 * Math.log10(x) : -Infinity;
}

const NUM = String.raw`(-?inf|-?nan|-?\d+(?:\.\d+)?)`;

function lastNumber(re: RegExp, text: string): number | null {
  let v: string | null = null;
  for (const m of text.matchAll(re)) v = m[1];
  if (v === null) return null;
  const s = v.trim().toLowerCase();
  if (s.includes("nan")) return null;
  if (s.includes("inf")) return s.startsWith("-") ? -Infinity : Infinity;
  return Number(s);
}

/** Parse the Summary block that `-af ebur128=peak=true` prints at the end. */
export function parseEbur128(log: string): Loudness {
  const i = log.lastIndexOf("Summary:");
  const s = i >= 0 ? log.slice(i) : log;
  return {
    integrated: lastNumber(new RegExp(String.raw`I:\s+${NUM} LUFS`, "g"), s),
    lra: lastNumber(new RegExp(String.raw`LRA:\s+${NUM} LU\b`, "g"), s),
    truePeak: lastNumber(new RegExp(String.raw`Peak:\s+${NUM} dBFS`, "g"), s),
  };
}

/** silencedetect intervals; an open interval (silence to the end) has end = null. */
export function parseSilences(log: string): [number, number | null][] {
  const out: [number, number | null][] = [];
  for (const m of log.matchAll(/silence_(start|end): (-?\d+(?:\.\d+)?)/g)) {
    const v = Number(m[2]);
    if (m[1] === "start") out.push([Math.max(0, v), null]);
    else if (out.length && out[out.length - 1][1] === null) out[out.length - 1][1] = v;
  }
  return out;
}

/** [first sound, last sound] in seconds. All silence gives [0, duration] and silent = true. */
export function speechBounds(
  silences: [number, number | null][],
  duration: number,
): { start: number; end: number; silent: boolean } {
  let start = 0;
  let end = duration;
  for (const [s, e0] of silences) {
    const e = e0 === null ? duration : e0;
    if (s <= 0.05) start = Math.max(start, e);
    if (e >= duration - 0.05) end = Math.min(end, s);
  }
  if (end <= start) return { start: 0, end: duration, silent: true };
  return { start, end, silent: false };
}

/** [clipped events, fraction of samples at or over -0.1 dBFS]. An event is a run of 2+ samples. */
export function clipping(x: Float32Array): [number, number] {
  let events = 0;
  let hot = 0;
  let run = 0;
  for (let i = 0; i <= x.length; i++) {
    const h = i < x.length && Math.abs(x[i]) >= CLIP_LEVEL;
    if (h) {
      hot++;
      run++;
    } else {
      if (run >= 2) events++;
      run = 0;
    }
  }
  return [events, x.length ? hot / x.length : 0];
}

/** 10th percentile of 50 ms RMS levels, in dBFS RMS: what the room sounds like between lines. */
export function noiseFloor(x: Float32Array, rate = AUDIO_RATE, window = 0.05): number {
  const n = Math.round(rate * window);
  const k = Math.floor(x.length / n);
  if (k === 0) return -Infinity;
  const rms = new Float64Array(k);
  for (let j = 0; j < k; j++) {
    let acc = 0;
    for (let i = j * n; i < (j + 1) * n; i++) acc += x[i] * x[i];
    rms[j] = Math.sqrt(acc / n);
  }
  rms.sort();
  // numpy's default percentile: linear interpolation between closest ranks
  const pos = 0.1 * (k - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, k - 1);
  return db(rms[lo] + (rms[hi] - rms[lo]) * (pos - lo));
}

/** Parse `ffprobe -show_format -show_streams -of json` output. */
export function parseProbe(json: string): Probe {
  const p = JSON.parse(json) as {
    format?: { duration?: string; format_name?: string };
    streams?: Record<string, unknown>[];
  };
  const streams = p.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && !(s.disposition as Record<string, number>)?.attached_pic);
  const a = streams.find((s) => s.codec_type === "audio");
  const dur = Number(p.format?.duration);
  return {
    duration: Number.isFinite(dur) ? dur : null,
    formatName: p.format?.format_name ?? "",
    video: v
      ? {
          codec: String(v.codec_name ?? ""),
          width: Number(v.width ?? 0),
          height: Number(v.height ?? 0),
          transfer: String(v.color_transfer ?? ""),
        }
      : null,
    audio: a
      ? { codec: String(a.codec_name ?? ""), channels: Number(a.channels ?? 0), rate: Number(a.sample_rate ?? 0) }
      : null,
  };
}

/** loudnorm's first-pass JSON (print_format=json), the last {...} block in the log. */
export function parseLoudnormJson(log: string): Record<string, string> {
  const a = log.lastIndexOf("{");
  const b = log.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("loudnorm printed no measurement");
  return JSON.parse(log.slice(a, b + 1)) as Record<string, string>;
}

/**
 * Parse the input header ffmpeg prints for `-i file` (Input/Duration/Stream lines). Used in the
 * browser instead of ffprobe, which leaves the single-threaded ffmpeg.wasm core unusable.
 */
export function parseHeader(log: string): Probe {
  const fmt = /Input #0, (.+?), from /.exec(log);
  const d = /Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(log);
  const duration = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null;
  let video: Probe["video"] = null;
  let audio: Probe["audio"] = null;
  for (const line of log.split("\n")) {
    const v = /Stream #0:\d+.*?: Video: (\w+)(.*)$/.exec(line);
    if (v && !video && !/attached pic/.test(line)) {
      const size = /, (\d{2,5})x(\d{2,5})/.exec(v[2]);
      const pix = /, \w+\(([^)]*)\)/.exec(v[2]);
      const transfer =
        pix?.[1]
          .split(",")
          .map((s) => s.trim())
          .find((s) => s.includes("/"))
          ?.split("/")
          .at(-1) ?? "";
      video = { codec: v[1], width: size ? Number(size[1]) : 0, height: size ? Number(size[2]) : 0, transfer };
    }
    const a = /Stream #0:\d+.*?: Audio: (\w+)(.*)$/.exec(line);
    if (a && !audio) {
      const rate = /(\d+) Hz/.exec(a[2]);
      const ch = /Hz, ([^,]+)/.exec(a[2])?.[1].trim() ?? "";
      const channels = ch === "mono" ? 1 : ch === "stereo" ? 2 : Number(/^(\d+) channels/.exec(ch)?.[1] ?? 0) || 0;
      audio = { codec: a[1], channels, rate: rate ? Number(rate[1]) : 0 };
    }
  }
  return { duration, formatName: fmt?.[1] ?? "", video, audio };
}
