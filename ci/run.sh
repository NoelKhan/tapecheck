#!/usr/bin/env bash
# shellcheck disable=SC2329  # stage_* functions are called indirectly
# tapecheck local CI. Usage: ci/run.sh [--fast]   (STAGES=a,b to pick stages)
#   full : preflight, static, unit, e2e (generated fixtures in headless Chromium via Playwright)
#   fast : preflight, static, unit; no browser, no fixtures, no local port
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
ROOT=$PWD
FAST=0
for a in "$@"; do
  case "$a" in
    --fast) FAST=1 ;;
    -h|--help) sed -n 2,5p "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 64 ;;
  esac
done
if [ -n "${STAGES:-}" ]; then
  IFS=',' read -r -a RUN_STAGES <<<"$STAGES"
elif [ "$FAST" = 1 ]; then
  RUN_STAGES=(preflight static unit)
else
  RUN_STAGES=(preflight static unit e2e)
fi

RUN_ID="$(date +%Y%m%d-%H%M%S)"
OUT="$ROOT/.data/ci/$RUN_ID"
mkdir -p "$OUT"
export npm_config_cache="$ROOT/.data/npm-cache"
export npm_config_update_notifier=false
# Playwright's browsers: inside Self-made, share .local-ci/tools/ms-playwright across worktrees;
# standalone (the public copy, GitHub Actions), keep them in .data/.
if [ -z "${PLAYWRIGHT_BROWSERS_PATH:-}" ]; then
  common="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  if [ -n "$common" ] && [ -d "$(dirname "$common")/.local-ci/tools" ]; then
    PLAYWRIGHT_BROWSERS_PATH="$(dirname "$common")/.local-ci/tools/ms-playwright"
  else
    PLAYWRIGHT_BROWSERS_PATH="$ROOT/.data/ms-playwright"
  fi
  export PLAYWRIGHT_BROWSERS_PATH
fi
BIN="$ROOT/node_modules/.bin"
RESULTS=()
FAILED=0

stage_preflight() {
  node -e 'const [a]=process.versions.node.split(".").map(Number); if (a < 22) { console.error("need Node >= 22, have " + process.version); process.exit(1) } console.log("node " + process.version)' || return 1
  if [ ! -x "$BIN/tsc" ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
    npm ci --no-audit --no-fund || return 1
  fi
  if command -v ffmpeg >/dev/null; then ffmpeg -hide_banner -version | head -1; else echo "ffmpeg not found (needed by e2e only)"; fi
}

stage_static() {
  "$BIN/tsc" --noEmit -p . || return 1
  "$BIN/eslint" . || return 1
  "$BIN/prettier" --check . || return 1
  if command -v shellcheck >/dev/null; then shellcheck ci/*.sh scripts/*.sh || return 1; else echo "shellcheck not installed; skipped"; fi
  npm run -s build || return 1 # also validates presets/platforms.yaml
}

stage_unit() {
  npm test
}

stage_e2e() {
  command -v ffmpeg >/dev/null || { echo "e2e needs ffmpeg to generate fixtures" >&2; return 1; }
  [ -d dist ] || npm run -s build || return 1
  export TAPECHECK_FIXTURES="$ROOT/.data/fixtures"
  bash scripts/fixtures.sh "$TAPECHECK_FIXTURES" || return 1
  "$BIN/playwright" install chromium --only-shell || return 1
  # Binds 127.0.0.1:${TAPECHECK_PORT:-8787}; in the Claude Code sandbox run this stage unsandboxed.
  "$BIN/playwright" test
}

for s in "${RUN_STAGES[@]}"; do
  if ! declare -F "stage_$s" >/dev/null; then echo "unknown stage: $s" >&2; exit 64; fi
  printf '== %s\n' "$s"
  start=$(date +%s)
  stage_"$s" >"$OUT/$s.log" 2>&1
  rc=$?
  dur=$(( $(date +%s) - start ))
  status=pass
  if [ $rc -eq 0 ] && grep -q '^SKIP:' "$OUT/$s.log"; then status=skip; fi
  if [ $rc -ne 0 ]; then status=fail; FAILED=1; fi
  tail -n 3 "$OUT/$s.log" | sed 's/^/   /'
  printf '   -> %s (%ss)\n' "$status" "$dur"
  RESULTS+=("$s|$status|$dur")
  [ $rc -ne 0 ] && break
done

{
  echo "# tapecheck CI $RUN_ID"
  echo
  echo "| stage | result | seconds |"
  echo "|---|---|---|"
  for r in "${RESULTS[@]}"; do IFS='|' read -r n st d <<<"$r"; echo "| $n | $st | $d |"; done
} >"$OUT/report.md"
{
  printf '{"run":"%s","ok":%s,"stages":[' "$RUN_ID" "$([ $FAILED = 0 ] && echo true || echo false)"
  sep=""
  for r in "${RESULTS[@]}"; do IFS='|' read -r n st d <<<"$r"; printf '%s{"name":"%s","result":"%s","seconds":%s}' "$sep" "$n" "$st" "$d"; sep=","; done
  printf ']}\n'
} >"$OUT/report.json"
echo "report: $OUT/report.md"
exit $FAILED
