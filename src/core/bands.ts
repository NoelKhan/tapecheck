// Red/amber/green bands, ported from tape-qc (tape-qc/src/tape_qc/checks.py, BASE).
// Only the checks tapecheck v1 measures are here. Keep the numbers in step with tape-qc:
// an actor should get the same verdict from both tools.

export type Range = [number | null, number | null];
export type Status = "green" | "amber" | "red" | "skip";

export interface Band {
  label: string;
  unit: string;
  green: Range;
  amber: Range;
  why: string;
  fix: string;
  advice: string;
}

// home-studio-app library topics (src/content/library.json), linked by slug.
export const ADVICE: Record<string, [string, string][]> = {
  audio: [
    ["video-audio", "Video Audio"],
    ["audio-recording", "Audio Recording"],
  ],
  room: [["audio-recording", "Audio Recording"]],
  export: [["video-export", "Video Export"]],
};

export const BANDS: Record<string, Band> = {
  loudness: {
    label: "Loudness (integrated)",
    unit: "LUFS",
    green: [-26, -14],
    amber: [-32, -11],
    why:
      "How loud the take feels overall (EBU R128). Casting sites play files at whatever volume " +
      "they arrive; very quiet tapes make readers lean in, very loud ones get turned down.",
    fix: "Move the mic closer or raise input gain. The Package button normalises the rest.",
    advice: "audio",
  },
  true_peak: {
    label: "True peak",
    unit: "dBTP",
    green: [null, -1.0],
    amber: [null, 0.0],
    why:
      "The highest inter-sample peak. Above 0 dBTP it will distort after the casting site " +
      "re-encodes; -1 dBTP leaves headroom.",
    fix: "Lower input gain for the loudest moments. The Package button limits peaks.",
    advice: "audio",
  },
  clipping: {
    label: "Audio clipping",
    unit: "events",
    green: [null, 0],
    amber: [null, 3],
    why:
      "Runs of samples stuck at full scale. Clipping is baked in: normalising afterwards cannot " +
      "remove the distortion.",
    fix: "Re-record with lower gain, or with the mic further back for shouted lines.",
    advice: "audio",
  },
  noise_floor: {
    label: "Noise floor",
    unit: "dBFS",
    green: [null, -55],
    amber: [null, -45],
    why:
      "What the room sounds like between lines (10th percentile of 50 ms levels). Fans, " +
      "traffic, fridges and mains hum become obvious once the take is normalised up.",
    fix: "Switch off fans and fridges, add soft furnishings, get the mic closer.",
    advice: "room",
  },
  dead_air: {
    label: "Dead air (head + tail)",
    unit: "s",
    green: [null, 3],
    amber: [null, null],
    why: "Silence before the first line and after the last. The Package button trims it.",
    fix: "Press Package, or trim in an editor.",
    advice: "export",
  },
};

export function inside(v: number, [lo, hi]: Range): boolean {
  return (lo === null || v >= lo) && (hi === null || v <= hi);
}

export function bandText(b: Band): string {
  const fmt = ([lo, hi]: Range): string => {
    if (lo === null && hi === null) return "any";
    if (lo === null) return `≤ ${hi}`;
    if (hi === null) return `≥ ${lo}`;
    return `${lo} to ${hi}`;
  };
  return `green ${fmt(b.green)}, amber ${fmt(b.amber)} ${b.unit}`;
}
