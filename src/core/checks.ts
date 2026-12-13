// Turn measurements into red/amber/green checks against the sound bands and a platform preset.

import { ADVICE, BANDS, bandText, inside, type Status } from "./bands.ts";
import type { Loudness, Probe } from "./measure.ts";
import type { Platform } from "./platforms.ts";

export interface Check {
  id: string;
  label: string;
  status: Status;
  value: number | string | null;
  unit: string;
  detail: string;
  band: string;
  why: string;
  fix: string;
  advice: [string, string][];
}

export interface Measurements {
  fileName: string;
  sizeBytes: number;
  probe: Probe;
  loudness: Loudness;
  clipEvents: number | null;
  noiseFloor: number | null;
  speech: { start: number; end: number; silent: boolean } | null;
}

export interface Brief {
  maxSeconds?: number | null; // from the casting brief; overrides the platform's
  minSeconds?: number | null;
  maxSizeMb?: number | null; // overrides the platform's cap
}

export function rate(id: string, value: number | null, detail = ""): Check {
  const b = BANDS[id];
  const common = {
    id,
    label: b.label,
    unit: b.unit,
    band: bandText(b),
    why: b.why,
    fix: b.fix,
    advice: ADVICE[b.advice] ?? [],
  };
  if (value === null || Number.isNaN(value))
    return { ...common, status: "skip", value: null, detail: detail || "not measured" };
  const status: Status = inside(value, b.green) ? "green" : inside(value, b.amber) ? "amber" : "red";
  return { ...common, status, value, detail };
}

const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

export function extension(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function evaluate(m: Measurements, platform: Platform, brief: Brief = {}): Check[] {
  const checks: Check[] = [];
  const dur = m.probe.duration ?? 0;
  const exportAdvice = ADVICE.export;

  // Audio track present at all.
  if (!m.probe.audio) {
    checks.push({
      id: "audio_track",
      label: "Audio track",
      status: "red",
      value: null,
      unit: "",
      detail: "this file has no sound",
      band: "a self-tape needs an audio track",
      why: "Casting watches with sound. A missing track usually means the wrong export setting or a screen recording.",
      fix: "Re-export from the camera or editor with audio included.",
      advice: exportAdvice,
    });
  } else {
    const silent = m.speech?.silent ?? false;
    const lufs = m.loudness.integrated;
    checks.push(
      rate(
        "loudness",
        lufs === null || !Number.isFinite(lufs) ? (silent ? -Infinity : null) : round(lufs),
        silent ? "no speech found: the take is silent" : "",
      ),
    );
    const tp = m.loudness.truePeak;
    checks.push(rate("true_peak", tp === null ? null : Number.isFinite(tp) ? round(tp) : -Infinity));
    checks.push(rate("clipping", m.clipEvents));
    checks.push(
      rate(
        "noise_floor",
        m.noiseFloor === null ? null : Number.isFinite(m.noiseFloor) ? round(m.noiseFloor) : -Infinity,
      ),
    );
    if (m.speech && !silent) {
      const head = m.speech.start;
      const tail = Math.max(0, dur - m.speech.end);
      checks.push(
        rate("dead_air", round(head + tail), `${round(head)}s before the first line, ${round(tail)}s after the last`),
      );
    } else {
      checks.push(rate("dead_air", null, silent ? "no speech to measure from" : ""));
    }
  }

  // Duration: the casting brief's limit wins over the platform's.
  const hi = brief.maxSeconds ?? platform.max_seconds;
  const lo = brief.minSeconds ?? null;
  const durCommon = {
    id: "duration",
    label: "Duration",
    unit: "s",
    value: round(dur),
    band: [lo ? `min ${lo}s` : "", hi ? `max ${hi}s` : ""].filter(Boolean).join(" / ") || "no limit set",
    why: "Length against the brief. Over the limit is the most common reason a tape is skipped.",
    fix: "Cut to the brief; the Package button trims dead air.",
    advice: exportAdvice,
  };
  if (hi && dur > hi) checks.push({ ...durCommon, status: "red", detail: `${round(dur - hi)}s over the ${hi}s limit` });
  else if (lo && dur < lo)
    checks.push({ ...durCommon, status: "amber", detail: `${round(lo - dur)}s short of the ${lo}s minimum` });
  else
    checks.push({
      ...durCommon,
      status: hi || lo ? "green" : "skip",
      detail: hi || lo ? "" : "enter the brief's limit to check length",
    });

  // File size against the upload cap.
  const cap = brief.maxSizeMb ?? platform.max_size_mb;
  const mb = m.sizeBytes / 1e6;
  const sizeCommon = {
    id: "size",
    label: "File size",
    unit: "MB",
    value: round(mb),
    band: cap ? `max ${cap} MB` : "no cap published",
    why: "Upload limits on casting platforms. An oversized file fails at the very end of the upload.",
    fix: "Press Package: it re-encodes under the cap.",
    advice: exportAdvice,
  };
  if (!cap) checks.push({ ...sizeCommon, status: "skip", detail: `${platform.name} publishes no size cap` });
  else
    checks.push({
      ...sizeCommon,
      status: mb <= cap ? "green" : "red",
      detail: mb <= cap ? "" : `${round(mb - cap)} MB over the cap`,
    });

  // Container format.
  const ext = extension(m.fileName);
  const { accepted, disputed } = platform.formats;
  const fmtCommon = {
    id: "format",
    label: "File format",
    unit: "",
    value: ext || "?",
    band: accepted.length ? `accepted: ${accepted.join(", ")}` : "no list published",
    why: "Platforms reject or mangle containers they do not list.",
    fix: "Press Package: it writes an H.264/AAC MP4, which every platform here accepts.",
    advice: exportAdvice,
  };
  if (!accepted.length)
    checks.push({ ...fmtCommon, status: "skip", detail: `${platform.name} publishes no format list` });
  else if (accepted.includes(ext)) checks.push({ ...fmtCommon, status: "green", detail: "" });
  else if (disputed.includes(ext))
    checks.push({
      ...fmtCommon,
      status: "amber",
      detail: `.${ext} is listed on some ${platform.name} help pages but not others`,
    });
  else checks.push({ ...fmtCommon, status: "red", detail: `.${ext} is not on ${platform.name}'s list` });

  // HDR, where the platform asks for it off.
  const hdr = m.probe.video && /smpte2084|arib-std-b67/.test(m.probe.video.transfer);
  if (platform.hdr === "avoid") {
    checks.push({
      id: "hdr",
      label: "HDR video",
      status: !m.probe.video ? "skip" : hdr ? "amber" : "green",
      value: m.probe.video?.transfer || null,
      unit: "",
      detail: hdr ? "HDR (HLG/PQ) footage often looks washed out after upload" : "",
      band: "SDR",
      why: `${platform.name} asks performers to switch HDR off.`,
      fix: "Turn off HDR video in the phone's camera settings, or export as SDR from your editor.",
      advice: exportAdvice,
    });
  }
  return checks;
}

export function overall(checks: Check[]): Status {
  const s = new Set(checks.map((c) => c.status));
  return s.has("red") ? "red" : s.has("amber") ? "amber" : "green";
}
