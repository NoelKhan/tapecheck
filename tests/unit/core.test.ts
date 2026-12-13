// Unit tests for the pure core: no ffmpeg, no browser, no network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { evaluate, overall, type Measurements } from "../../src/core/checks.ts";
import {
  clipping,
  noiseFloor,
  parseEbur128,
  parseHeader,
  parseLoudnormJson,
  parseSilences,
  speechBounds,
} from "../../src/core/measure.ts";
import { encodePlan, loudnormFilter, trimWindow, videoFilter, videoKbps } from "../../src/core/package.ts";
import { fileName, validatePlatforms, type Platform } from "../../src/core/platforms.ts";

const EBUR = `
[Parsed_ebur128_1 @ 0x1] t: 5.9   TARGET:-23 LUFS    M: -21.0 S: -21.2     I: -21.3 LUFS       LRA:   2.0 LU  TPK: -9.6 -9.6 dBFS
[Parsed_ebur128_1 @ 0xe008b0] Summary:

  Integrated loudness:
    I:         -21.2 LUFS
    Threshold: -31.5 LUFS

  Loudness range:
    LRA:         2.0 LU
    Threshold: -42.0 LUFS

  True peak:
    Peak:       -9.5 dBFS
`;

const HEADER = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from '/input/take.mov':
  Duration: 00:02:05.48, start: 0.000000, bitrate: 775 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67), 1920x1080, 9000 kb/s, 30 fps (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 160 kb/s (default)
At least one output file must be specified`;

const platforms = validatePlatforms(
  parse(readFileSync(new URL("../../presets/platforms.yaml", import.meta.url), "utf8")),
);

function measurements(over: Partial<Measurements> = {}): Measurements {
  return {
    fileName: "take.mp4",
    sizeBytes: 50e6,
    probe: {
      duration: 60,
      formatName: "mov,mp4",
      video: { codec: "h264", width: 1920, height: 1080, transfer: "bt709" },
      audio: { codec: "aac", channels: 2, rate: 48000 },
    },
    loudness: { integrated: -20, lra: 4, truePeak: -3 },
    clipEvents: 0,
    noiseFloor: -65,
    speech: { start: 1, end: 59, silent: false },
    ...over,
  };
}

const status = (checks: ReturnType<typeof evaluate>, id: string) => checks.find((c) => c.id === id)?.status;

test("parseEbur128 reads the summary, not the running lines", () => {
  assert.deepEqual(parseEbur128(EBUR), { integrated: -21.2, lra: 2, truePeak: -9.5 });
  assert.deepEqual(parseEbur128("nothing"), { integrated: null, lra: null, truePeak: null });
  assert.equal(parseEbur128("Summary:\n I: -inf LUFS\n Peak: -inf dBFS").truePeak, -Infinity);
});

test("parseHeader reads duration, streams and HDR transfer", () => {
  const p = parseHeader(HEADER);
  assert.equal(p.duration, 125.48);
  assert.equal(p.formatName, "mov,mp4,m4a,3gp,3g2,mj2");
  assert.deepEqual(p.video, { codec: "hevc", width: 1920, height: 1080, transfer: "arib-std-b67" });
  assert.deepEqual(p.audio, { codec: "aac", channels: 2, rate: 44100 });
  const silent = parseHeader(
    "Input #0, avi, from 'x.avi':\n  Duration: 00:00:06.00, start\n  Stream #0:0: Video: mpeg4 (Simple Profile), yuv420p, 640x360",
  );
  assert.equal(silent.audio, null);
  assert.equal(silent.video?.height, 360);
});

test("silences and speech bounds follow tape-qc", () => {
  const log = "silence_start: 0\nsilence_end: 1.2 | x\nsilence_start: 3\nsilence_end: 3.6\nsilence_start: 8.5";
  const s = parseSilences(log);
  assert.deepEqual(s, [
    [0, 1.2],
    [3, 3.6],
    [8.5, null],
  ]);
  assert.deepEqual(speechBounds(s, 10), { start: 1.2, end: 8.5, silent: false });
  assert.deepEqual(speechBounds([[0, null]], 6), { start: 0, end: 6, silent: true });
});

test("clipping counts runs of 2+ full-scale samples", () => {
  const x = new Float32Array([0, 1, 1, 0, -1, 0, 0.999, -0.995, 0.5]);
  const [events, frac] = clipping(x);
  assert.equal(events, 2); // [1,1] and [0.999,-0.995]; the lone -1 is not an event
  assert.ok(Math.abs(frac - 5 / 9) < 1e-9);
});

test("noise floor is the 10th percentile of 50 ms RMS", () => {
  const rate = 1000; // 50-sample windows
  const x = new Float32Array(rate * 2);
  for (let i = 0; i < x.length; i++) x[i] = (i % 2 ? 1 : -1) * (i < rate ? 0.001 : 0.5);
  assert.ok(Math.abs(noiseFloor(x, rate) - -60) < 0.01);
  assert.equal(noiseFloor(new Float32Array(10), rate), -Infinity);
});

test("parseLoudnormJson takes the last JSON block", () => {
  const m = parseLoudnormJson('[Parsed_loudnorm_0 @ 0x1]\n{\n "input_i" : "-21.20",\n "input_tp" : "-9.50"\n}\n');
  assert.equal(m.input_i, "-21.20");
  assert.throws(() => parseLoudnormJson("no json"));
});

test("a clean take on Actors Access is green", () => {
  const checks = evaluate(measurements(), platforms["actors-access"], { maxSeconds: 120 });
  assert.equal(overall(checks), "green");
  assert.equal(status(checks, "size"), "green");
  assert.equal(status(checks, "format"), "green");
});

test("bands match tape-qc's edges", () => {
  const p = platforms["actors-access"];
  const lo = (v: number) =>
    status(evaluate(measurements({ loudness: { integrated: v, lra: 1, truePeak: -3 } }), p), "loudness");
  assert.equal(lo(-26), "green");
  assert.equal(lo(-27), "amber");
  assert.equal(lo(-33), "red");
  assert.equal(lo(-10), "red");
  const tp = (v: number) =>
    status(evaluate(measurements({ loudness: { integrated: -20, lra: 1, truePeak: v } }), p), "true_peak");
  assert.deepEqual([tp(-1), tp(-0.5), tp(0.1)], ["green", "amber", "red"]);
  const nf = (v: number) => status(evaluate(measurements({ noiseFloor: v }), p), "noise_floor");
  assert.deepEqual([nf(-56), nf(-50), nf(-40)], ["green", "amber", "red"]);
  const cl = (v: number) => status(evaluate(measurements({ clipEvents: v }), p), "clipping");
  assert.deepEqual([cl(0), cl(3), cl(4)], ["green", "amber", "red"]);
});

test("size, format, duration and HDR follow the platform and brief", () => {
  const cn = platforms["casting-networks"];
  const big = evaluate(measurements({ sizeBytes: 301e6, fileName: "take.mkv" }), cn);
  assert.equal(status(big, "size"), "red");
  assert.equal(status(big, "format"), "amber"); // mkv is on one CN page only
  assert.equal(status(evaluate(measurements({ fileName: "take.avi" }), cn), "format"), "red");
  assert.equal(status(evaluate(measurements(), cn, { maxSizeMb: 10 }), "size"), "red");
  assert.equal(status(evaluate(measurements(), cn, { maxSeconds: 30 }), "duration"), "red");
  assert.equal(status(evaluate(measurements(), cn, { minSeconds: 90 }), "duration"), "amber");
  assert.equal(status(evaluate(measurements(), cn), "duration"), "skip");
  const sp = platforms.spotlight;
  const hdr = measurements();
  hdr.probe = { ...hdr.probe, video: { codec: "hevc", width: 1920, height: 1080, transfer: "smpte2084" } };
  assert.equal(status(evaluate(hdr, sp), "hdr"), "amber");
  assert.equal(status(evaluate(measurements(), sp), "size"), "skip"); // Spotlight publishes no cap
  assert.equal(status(evaluate(measurements(), platforms.weaudition), "format"), "skip");
});

test("silent and audio-less takes are red", () => {
  const p = platforms["actors-access"];
  const silent = evaluate(
    measurements({ loudness: { integrated: -70, lra: 0, truePeak: -76 }, speech: { start: 0, end: 6, silent: true } }),
    p,
  );
  assert.equal(status(silent, "loudness"), "red");
  assert.equal(status(silent, "dead_air"), "skip");
  const m = measurements();
  m.probe = { ...m.probe, audio: null };
  assert.equal(status(evaluate(m, p), "audio_track"), "red");
  assert.equal(overall(evaluate(m, p)), "red");
});

test("every platform preset is sourced and dated", () => {
  assert.deepEqual(Object.keys(platforms).sort(), ["actors-access", "casting-networks", "spotlight", "weaudition"]);
  for (const [id, p] of Object.entries(platforms) as [string, Platform][]) {
    assert.match(p.verified, /^\d{4}-\d{2}-\d{2}$/, id);
    assert.ok(p.sources.length > 0, id);
    for (const s of p.sources) assert.match(s.read, /^\d{4}-\d{2}-\d{2}$/, `${id} ${s.url}`);
  }
  assert.throws(
    () =>
      validatePlatforms({
        platforms: {
          x: {
            name: "X",
            verified: "2026-01-01",
            max_size_mb: null,
            max_seconds: 5,
            formats: {},
            naming: "",
            sources: [],
          },
        },
      }),
    /unconfirmed|source/,
  );
});

test("file names follow the platform template", () => {
  assert.equal(
    fileName("{last}_{first}_{role}", { first: "Zoë", last: "O'Brien", role: "Lady Macbeth" }),
    "OBrien_Zoe_Lady-Macbeth.mp4",
  );
  assert.equal(
    fileName("{first}_{last}_{project}_{role}_{scene}", { first: "Alex", last: "Rivera", role: "Sam" }),
    "Alex_Rivera_Sam.mp4",
  );
  assert.equal(fileName("{last}_{first}_{role}", {}), "self-tape.mp4");
});

test("package plan: trim, loudnorm, bitrate, retry", () => {
  assert.deepEqual(trimWindow({ start: 2, end: 50, silent: false }, 60), { ss: 1.6, to: 50.4 });
  assert.deepEqual(trimWindow({ start: 0.1, end: 59.9, silent: false }, 60), { ss: 0, to: 60 });
  assert.equal(videoKbps(300, 120), 8000); // capped: no point filling 300 MB
  assert.equal(videoKbps(50, 300), Math.floor((50e6 * 8 * 0.94) / 300 / 1000 - 128));
  assert.equal(videoKbps(1, 3600), 50);
  const ln = loudnormFilter({
    input_i: "-21",
    input_tp: "-9",
    input_lra: "2",
    input_thresh: "-31",
    target_offset: "0.1",
  });
  assert.match(ln, /linear=true/);
  assert.match(ln, /measured_I=-21/);
  assert.throws(() => loudnormFilter({ input_i: "-21" }));
  assert.equal(videoFilter(720, 1080), "scale=-2:720,format=yuv420p");
  assert.equal(videoFilter(720, 360), "format=yuv420p");
  const two = encodePlan({
    input: "in",
    output: "out.mp4",
    window: { ss: 1, to: 5 },
    loudnorm: ln,
    vf: "format=yuv420p",
    kbps: 1000,
  });
  assert.equal(two.passes.length, 2);
  assert.ok(two.passes[0].includes("-an") && two.passes[0].includes("null"));
  assert.equal(two.passes[1].at(-1), "out.mp4");
  const one = encodePlan({
    input: "in",
    output: "out.mp4",
    window: { ss: 1, to: 5 },
    loudnorm: ln,
    vf: "format=yuv420p",
    kbps: null,
  });
  assert.equal(one.passes.length, 1);
  assert.ok(one.passes[0].includes("-crf"));
});
