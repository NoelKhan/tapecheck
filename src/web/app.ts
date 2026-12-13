// tapecheck page: wire the form to ffmpeg.wasm and the pure checks in src/core.
// The file is mounted read-only into the ffmpeg worker (WORKERFS) and never sent anywhere.

import { FFmpeg, type FFFSType } from "@ffmpeg/ffmpeg";
import { evaluate, overall, type Brief, type Check, type Measurements } from "../core/checks.ts";
import {
  AUDIO_RATE,
  clipping,
  noiseFloor,
  parseEbur128,
  parseLoudnormJson,
  parseHeader,
  parseSilences,
  SILENCE_DB,
  SILENCE_MIN_S,
  speechBounds,
  type Probe,
} from "../core/measure.ts";
import {
  encodePlan,
  loudnormFilter,
  measureArgs,
  RETRY_FACTOR,
  trimWindow,
  videoFilter,
  videoKbps,
} from "../core/package.ts";
import { fileName, type NameFields, type Platform, type Platforms } from "../core/platforms.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = (tag: string, attrs: Record<string, string> = {}, text = "") => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text) e.textContent = text;
  return e;
};

interface State {
  platforms: Platforms;
  file: File | null;
  probe: Probe | null;
  speech: { start: number; end: number; silent: boolean } | null;
  measurements: Measurements | null;
  checks: Check[];
  overall: string | null;
  packaged: { name: string; size: number; kbps: number | null; attempts: number } | null;
  busy: boolean;
  error: string | null;
  log: string;
}

const state: State = {
  platforms: {},
  file: null,
  probe: null,
  speech: null,
  measurements: null,
  checks: [],
  overall: null,
  packaged: null,
  busy: false,
  error: null,
  log: "",
};
// Read-only view for the browser tests and for anyone curious in devtools.
(window as unknown as { tapecheck: State }).tapecheck = state;

let ffmpeg: FFmpeg | null = null;
let logBuf: string[] = [];

async function getFFmpeg(): Promise<FFmpeg> {
  if (ffmpeg) return ffmpeg;
  setStatus("Loading the analyser (about 30 MB, once; your browser caches it)…");
  const f = new FFmpeg();
  f.on("log", ({ message }) => logBuf.push(message));
  f.on("progress", ({ progress }) => {
    const p = $<HTMLProgressElement>("progress");
    p.value = Math.max(0, Math.min(1, progress));
  });
  const base = new URL("vendor/core/", location.href).href;
  await f.load({ coreURL: base + "ffmpeg-core.js", wasmURL: base + "ffmpeg-core.wasm" });
  ffmpeg = f;
  return f;
}

async function run(args: string[]): Promise<string> {
  const f = await getFFmpeg();
  logBuf = [];
  const rc = await f.exec(args);
  const log = logBuf.join("\n");
  if (rc !== 0) {
    state.log = log;
    const errs = logBuf.filter((l) => /error|invalid|cannot|could not|failed|no such/i.test(l));
    const tail = (errs.length ? errs : logBuf.filter((l) => !/^(size|frame)=|Aborted\(\)/.test(l.trim()))).slice(-8);
    throw new Error(`ffmpeg exited ${rc}: ${tail.join(" | ")}`);
  }
  return log;
}

function setStatus(text: string) {
  $("status").textContent = text;
}

function platform(): Platform {
  return state.platforms[$<HTMLSelectElement>("platform").value];
}

function num(id: string): number | null {
  const v = $<HTMLInputElement>(id).value.trim();
  return v === "" ? null : Number(v);
}

function brief(): Brief {
  return { maxSeconds: num("max-seconds"), minSeconds: num("min-seconds"), maxSizeMb: num("max-size") };
}

function names(): NameFields {
  const v = (id: string) => $<HTMLInputElement>(id).value;
  return { first: v("first"), last: v("last"), role: v("role"), project: v("project"), scene: v("scene") };
}

function isMobile(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod|Android/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

// ---- platform card ----

function renderPlatform() {
  const p = platform();
  const card = $("platform-card");
  card.replaceChildren();
  const facts = [
    `Size cap: ${p.max_size_mb ? p.max_size_mb + " MB" : "none published"}`,
    `Formats: ${p.formats.accepted.length ? p.formats.accepted.join(", ") : "no list published"}`,
    `Recommended: ${p.recommended.height ? p.recommended.height + "p" : "not stated"}`,
    `File name: ${p.naming} (${p.naming_source})`,
  ];
  card.append(el("p", { "data-verified": p.verified }, `Last verified ${p.verified} against ${p.name}'s help pages.`));
  const ul = el("ul");
  for (const f of facts) ul.append(el("li", {}, f));
  card.append(ul);
  if (p.notes) card.append(el("p", { class: "note" }, p.notes));
  if (p.unconfirmed.length)
    card.append(
      el("p", { class: "note" }, `Unconfirmed (not checked): ${p.unconfirmed.join(", ").replaceAll("_", " ")}.`),
    );
  for (const c of p.conflicts) card.append(el("p", { class: "note" }, `Sources disagree: ${c}`));
  const src = el("p", { class: "note" }, "Sources: ");
  p.sources.forEach((s, i) => {
    if (i) src.append(", ");
    const a = el("a", { href: s.url, rel: "noopener noreferrer", target: "_blank" }, s.title);
    src.append(a);
  });
  card.append(src);
  updateName();
}

function updateName() {
  $("out-name").textContent = fileName(platform().naming, names());
}

// ---- analysis ----

async function analyse(file: File) {
  if (state.busy) return;
  Object.assign(state, {
    file,
    probe: null,
    speech: null,
    measurements: null,
    checks: [],
    overall: null,
    packaged: null,
    error: null,
    busy: true,
  });
  $("results").hidden = true;
  $("download").hidden = true;
  const prog = $<HTMLProgressElement>("progress");
  prog.hidden = false;
  prog.value = 0;
  try {
    const f = await getFFmpeg();
    const input = await mountInput(f, file);
    setStatus(`Reading ${file.name}…`);
    logBuf = [];
    await f.exec(["-hide_banner", "-i", input]); // exits 1 (no output); the header is what we want
    const probe = parseHeader(logBuf.join("\n"));
    if (!probe.video && !probe.audio) throw new Error("no audio or video stream found");
    state.probe = probe;
    const m: Measurements = {
      fileName: file.name,
      sizeBytes: file.size,
      probe,
      loudness: { integrated: null, lra: null, truePeak: null },
      clipEvents: null,
      noiseFloor: null,
      speech: null,
    };
    if (probe.audio) {
      setStatus("Measuring loudness, peaks, noise and silences…");
      const af = `silencedetect=n=${SILENCE_DB}dB:d=${SILENCE_MIN_S},ebur128=peak=true`;
      const log = await run([
        "-i",
        input,
        "-vn",
        "-af",
        af,
        "-ac",
        "1",
        "-ar",
        String(AUDIO_RATE),
        "-f",
        "f32le",
        "/pcm.raw",
      ]);
      m.loudness = parseEbur128(log);
      state.log = log;
      const raw = (await f.readFile("/pcm.raw")) as Uint8Array;
      await f.deleteFile("/pcm.raw");
      const pcm = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
      m.clipEvents = clipping(pcm)[0];
      m.noiseFloor = noiseFloor(pcm);
      m.speech = speechBounds(parseSilences(log), probe.duration ?? pcm.length / AUDIO_RATE);
      state.speech = m.speech;
    }
    state.measurements = m;
    reevaluate();
    setStatus(`Checked ${file.name}.`);
  } catch (e) {
    state.error = String((e as Error).message ?? e);
    setStatus(`Could not read this file: ${state.error}`);
  } finally {
    state.busy = false;
    prog.hidden = true;
  }
}

async function mountInput(f: FFmpeg, file: File): Promise<string> {
  // WORKERFS reads the File lazily, so a 500 MB take is not copied into wasm memory.
  try {
    await f.unmount("/input");
  } catch {
    /* nothing mounted yet */
  }
  try {
    await f.createDir("/input");
  } catch {
    /* exists */
  }
  try {
    await f.mount("WORKERFS" as FFFSType, { files: [file] }, "/input");
    return `/input/${file.name}`;
  } catch {
    const name = "/in." + (file.name.split(".").pop() || "mov");
    await f.writeFile(name, new Uint8Array(await file.arrayBuffer()));
    return name;
  }
}

function renderResults() {
  const tbody = $("checks");
  tbody.replaceChildren();
  for (const c of state.checks) {
    const tr = el("tr", { "data-check": c.id, "data-status": c.status });
    const name = el("td");
    name.append(el("div", {}, c.label));
    const why = el("details", { class: "why" });
    why.append(el("summary", {}, "why and how to fix"));
    why.append(el("p", {}, c.why));
    why.append(el("p", {}, "Fix: " + c.fix));
    name.append(why);
    const res = el("td");
    res.append(el("span", { class: "dot" }, c.status === "skip" ? "not checked" : c.status));
    if (c.detail) res.append(el("div", { class: "detail" }, c.detail));
    const val =
      c.value === null
        ? "—"
        : typeof c.value === "number" && !Number.isFinite(c.value)
          ? "silent"
          : `${c.value} ${c.unit}`;
    tr.append(name, res, el("td", {}, val), el("td", { class: "detail" }, c.band));
    tbody.append(tr);
  }
  const o = $("overall");
  o.dataset.overall = state.overall ?? "";
  o.textContent =
    state.overall === "green"
      ? `Ready for ${platform().name}.`
      : state.overall === "amber"
        ? "Worth a look before you send it."
        : "Fix the red items before you send it.";
  const btn = $<HTMLButtonElement>("package");
  const note = $("package-note");
  if (isMobile()) {
    btn.disabled = true;
    note.textContent = "Packaging runs on desktop browsers only: phones can run out of memory re-encoding video.";
  } else if (!state.probe?.audio || !state.probe.video) {
    btn.disabled = true;
    note.textContent = "Packaging needs a video with sound.";
  } else {
    btn.disabled = false;
    note.textContent = "Runs in this tab; expect roughly the take's length or longer.";
  }
  updateName();
  $("results").hidden = false;
}

function reevaluate() {
  if (!state.measurements) return;
  state.checks = evaluate(state.measurements, platform(), brief());
  state.overall = overall(state.checks);
  renderResults();
}

// ---- packaging ----

async function packageTake() {
  const file = state.file;
  const probe = state.probe;
  if (!file || !probe?.video || !probe.audio || !state.speech || state.busy) return;
  state.busy = true;
  const btn = $<HTMLButtonElement>("package");
  btn.disabled = true;
  const prog = $<HTMLProgressElement>("progress");
  prog.hidden = false;
  try {
    const f = await getFFmpeg();
    const input = await mountInput(f, file);
    const duration = probe.duration ?? 0;
    const w = trimWindow(state.speech, duration);
    setStatus("Measuring loudness for normalisation (pass 1 of loudnorm)…");
    const ln = loudnormFilter(parseLoudnormJson(await run(measureArgs(input, w))));
    const p = platform();
    const cap = brief().maxSizeMb ?? p.max_size_mb;
    const vf = videoFilter(p.recommended.height, probe.video.height);
    let kbps = cap ? videoKbps(cap, w.to - w.ss) : null;
    const out = "/out.mp4";
    let size = 0;
    let attempts = 0;
    for (; attempts < 2;) {
      attempts++;
      const plan = encodePlan({ input, output: out, window: w, loudnorm: ln, vf, kbps, passlog: "/x264" });
      for (const [i, args] of plan.passes.entries()) {
        setStatus(`Encoding (${plan.passes.length > 1 ? `pass ${i + 1} of 2, ` : ""}attempt ${attempts})…`);
        prog.value = 0;
        await run(args);
      }
      const data = (await f.readFile(out)) as Uint8Array;
      size = data.byteLength;
      if (!cap || size <= cap * 1e6 || attempts === 2) {
        const name = fileName(p.naming, names());
        const a = $<HTMLAnchorElement>("download");
        if (a.href) URL.revokeObjectURL(a.href);
        a.href = URL.createObjectURL(new Blob([data.slice()], { type: "video/mp4" }));
        a.download = name;
        a.textContent = `Download ${name} (${(size / 1e6).toFixed(1)} MB)`;
        a.hidden = false;
        state.packaged = { name, size, kbps, attempts };
        break;
      }
      kbps = Math.floor((kbps as number) * RETRY_FACTOR);
    }
    await f.deleteFile(out);
    const over = cap && size > cap * 1e6;
    setStatus(
      over
        ? `Packaged, but still ${(size / 1e6).toFixed(1)} MB: over the ${cap} MB cap. Trim the take or lower the resolution.`
        : "Packaged. Check the result plays before you upload it.",
    );
  } catch (e) {
    state.error = String((e as Error).message ?? e);
    setStatus(`Packaging failed: ${state.error}`);
  } finally {
    state.busy = false;
    btn.disabled = false;
    prog.hidden = true;
  }
}

// ---- wiring ----

async function main() {
  state.platforms = (await (await fetch("presets.json")).json()) as Platforms;
  const sel = $<HTMLSelectElement>("platform");
  for (const [id, p] of Object.entries(state.platforms)) sel.append(el("option", { value: id }, p.name));
  sel.addEventListener("change", () => {
    renderPlatform();
    reevaluate();
  });
  for (const id of ["first", "last", "role", "project", "scene"]) $(id).addEventListener("input", updateName);
  for (const id of ["max-seconds", "min-seconds", "max-size"]) $(id).addEventListener("input", reevaluate);
  renderPlatform();

  const input = $<HTMLInputElement>("file");
  input.addEventListener("change", () => input.files?.[0] && void analyse(input.files[0]));
  const drop = $("drop");
  drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    drop.classList.add("over");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    const f = e.dataTransfer?.files?.[0];
    if (f) void analyse(f);
  });
  $("package").addEventListener("click", () => void packageTake());
  document.body.dataset.ready = "1";
}

void main();
