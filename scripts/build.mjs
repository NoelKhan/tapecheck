// Build the static site into dist/: app.js (esbuild), presets.json (from YAML), the page, and
// the ffmpeg.wasm files copied from node_modules (never committed).
import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { validatePlatforms } from "../src/core/platforms.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "vendor"), { recursive: true });

const platforms = validatePlatforms(parse(readFileSync(join(root, "presets/platforms.yaml"), "utf8")));
writeFileSync(join(out, "presets.json"), JSON.stringify(platforms, null, 2) + "\n");

await build({
  entryPoints: [join(root, "src/web/app.ts")],
  outfile: join(out, "app.js"),
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: true,
  logLevel: "warning",
  plugins: [
    {
      name: "ffmpeg-vendor",
      setup(b) {
        // @ffmpeg/ffmpeg starts its worker from a URL relative to its own module, so it is
        // served as-is from vendor/ rather than bundled.
        b.onResolve({ filter: /^@ffmpeg\/ffmpeg$/ }, () => ({ path: "./vendor/ffmpeg/index.js", external: true }));
      },
    },
  ],
});

for (const f of ["index.html", "style.css"]) cpSync(join(root, "web", f), join(out, f));
cpSync(join(root, "node_modules/@ffmpeg/ffmpeg/dist/esm"), join(out, "vendor/ffmpeg"), { recursive: true });
cpSync(join(root, "node_modules/@ffmpeg/core/dist/esm"), join(out, "vendor/core"), { recursive: true });
writeFileSync(join(out, ".nojekyll"), "");
console.log(`built ${out} (${Object.keys(platforms).length} platform presets)`);
