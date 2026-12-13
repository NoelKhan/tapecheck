// Browser tests: drop each generated fixture into the real page (ffmpeg.wasm in Chromium) and
// check the verdicts. Fixtures come from scripts/fixtures.sh (ci/run.sh makes them first).
import { expect, test, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const FIX = process.env.TAPECHECK_FIXTURES ?? ".data/fixtures";

interface Case {
  file: string;
  platform?: string;
  brief?: { "max-seconds"?: string; "max-size"?: string };
  overall: "green" | "amber" | "red";
  expect: Record<string, string>; // check id -> status
}

const CASES: Case[] = [
  {
    file: "good.mov",
    brief: { "max-seconds": "10" },
    overall: "green",
    expect: {
      loudness: "green",
      true_peak: "green",
      clipping: "green",
      noise_floor: "green",
      dead_air: "green",
      duration: "green",
      size: "green",
      format: "green",
    },
  },
  { file: "quiet.mov", overall: "red", expect: { loudness: "red" } },
  { file: "clipped.mov", overall: "red", expect: { clipping: "red", true_peak: "red" } },
  { file: "noisy.mov", overall: "red", expect: { noise_floor: "red", loudness: "green" } },
  { file: "hummy.mov", overall: "red", expect: { noise_floor: "red" } },
  { file: "silent.mov", overall: "red", expect: { loudness: "red", dead_air: "skip" } },
  { file: "long.mov", brief: { "max-seconds": "10" }, overall: "red", expect: { duration: "red", loudness: "green" } },
  { file: "deadair.mov", overall: "amber", expect: { dead_air: "amber", loudness: "green" } },
  { file: "noaudio.mp4", overall: "red", expect: { audio_track: "red" } },
  { file: "badformat.avi", platform: "casting-networks", overall: "red", expect: { format: "red", loudness: "green" } },
  { file: "oversize.mov", brief: { "max-size": "2" }, overall: "red", expect: { size: "red", loudness: "green" } },
];

async function open(page: Page, c: Pick<Case, "platform" | "brief">) {
  await page.goto("/");
  await expect(page.locator("body[data-ready='1']")).toBeAttached();
  if (c.platform) await page.selectOption("#platform", c.platform);
  await page.click("#setup summary"); // open the brief fields
  for (const [id, v] of Object.entries(c.brief ?? {})) await page.fill(`#${id}`, v);
}

async function drop(page: Page, file: string) {
  await page.setInputFiles("#file", join(FIX, file));
  await expect(page.locator("#results")).toBeVisible({ timeout: 120_000 });
}

test.beforeAll(() => {
  if (!existsSync(join(FIX, "good.mov"))) throw new Error(`fixtures missing in ${FIX}: run scripts/fixtures.sh first`);
});

for (const c of CASES) {
  test(`${c.file} -> ${c.overall}`, async ({ page }) => {
    const offsite: string[] = [];
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (!["127.0.0.1", ""].includes(u.hostname) && !["blob:", "data:"].includes(u.protocol)) offsite.push(r.url());
    });
    await open(page, c);
    await drop(page, c.file);
    await expect(page.locator("#overall")).toHaveAttribute("data-overall", c.overall);
    for (const [id, status] of Object.entries(c.expect)) {
      await expect(page.locator(`tr[data-check='${id}']`), id).toHaveAttribute("data-status", status);
    }
    expect(offsite, "nothing may leave the page").toEqual([]);
  });
}

test("platform card shows the verified date and sources", async ({ page }) => {
  await open(page, { platform: "spotlight" });
  await expect(page.locator("#platform-card [data-verified]")).toContainText("Last verified 20");
  await expect(page.locator("#platform-card a").first()).toHaveAttribute(
    "href",
    /^https:\/\/support\.spotlight\.com\//,
  );
});

test("package trims, normalises, renames and fits the size cap", async ({ page }) => {
  await open(page, { brief: { "max-size": "2" } });
  for (const [id, v] of Object.entries({ first: "Alex", last: "Rivera", role: "Sam" })) await page.fill(`#${id}`, v);
  await drop(page, "oversize.mov");
  await expect(page.locator("tr[data-check='size']")).toHaveAttribute("data-status", "red");
  await page.click("#package");
  const link = page.locator("#download");
  await expect(link).toBeVisible({ timeout: 170_000 });
  await expect(link).toHaveAttribute("download", "Rivera_Alex_Sam.mp4");
  const packaged = await page.evaluate(
    () => (window as unknown as { tapecheck: { packaged: { size: number } } }).tapecheck.packaged,
  );
  expect(packaged.size).toBeLessThanOrEqual(2e6);
  expect(packaged.size).toBeGreaterThan(50_000);

  // Check the downloaded file with the system's own ffmpeg: trimmed and normalised.
  const [dl] = await Promise.all([page.waitForEvent("download"), link.click()]);
  const path = test.info().outputPath("packaged.mp4");
  await dl.saveAs(path);
  // ffmpeg prints its report on stderr; spawnSync keeps it even though ffmpeg exits 0.
  const err = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-nostats", "-i", path, "-af", "ebur128=peak=true", "-f", "null", "-"],
    {
      encoding: "utf8",
    },
  ).stderr;
  const lufs = Number(/I:\s+(-?[\d.]+) LUFS/.exec(err.slice(err.lastIndexOf("Summary:")))?.[1]);
  const dur = /Duration: 00:00:(\d+\.\d+)/.exec(err)?.[1];
  expect(Math.abs(lufs - -16)).toBeLessThan(1.5); // two-pass loudnorm target
  expect(Number(dur)).toBeGreaterThan(4.4); // speech runs 1 s to 5 s, padded 0.4 s each side
  expect(Number(dur)).toBeLessThan(5.2);
  expect(err).toMatch(/Video: h264/);
  expect(err).toMatch(/Audio: aac/);
});
