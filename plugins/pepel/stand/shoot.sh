#!/bin/sh
# Renders every stand state at widths 1440, 1024 and 390, light theme, to <shots-dir>/<state>-<width>.png;
# dark theme at 1440 and 390 as <state>-<width>-dark.png.
# Usage: stand/shoot.sh <built-dir> <shots-dir> [state ...]
# The page's clock is frozen (runtime-shim.mjs) and Chromium runs with TZ=UTC and --lang=en-US,
# so the same build gives byte-identical PNGs.
# Chromium has to run outside the command sandbox.
# Exits 1 when a state rendered the stand's error marker, did not mount, or showed overlapping sections (stand-overlap, printed with the pairs). CHROME overrides the browser.
set -eu
BUILT="${1:?built dir (from build.sh)}"
SHOTS_ARG="${2:?shots dir}"
shift 2
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/out-dir.sh"
SHOTS="$(resolve_out_dir "$SHOTS_ARG")" || exit 2
[ -f "$BUILT/index.html" ] || { echo "no $BUILT/index.html: run build.sh first" >&2; exit 2; }
CHROME="${CHROME:-}"
[ -n "$CHROME" ] || CHROME="$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-mac-*/chrome-headless-shell 2>/dev/null | tail -1 || true)"
if [ -z "$CHROME" ] || [ ! -x "$CHROME" ]; then
  echo "chrome-headless-shell not found: set CHROME=/path/to/chrome-headless-shell (Playwright's cache holds one under ~/Library/Caches/ms-playwright)" >&2
  exit 2
fi
mkdir -p "$SHOTS"
STATES="$*"
[ -n "$STATES" ] || STATES="$(node --input-type=module -e "import { NAMES } from '$HERE/states.mjs'; console.log(NAMES.join(' '))")"

shoot() { # state width theme file
  TZ=UTC LANG=en_US.UTF-8 "$CHROME" --headless --lang=en-US --disable-gpu --hide-scrollbars --allow-file-access-from-files --force-device-scale-factor=2 \
    --window-size="$2",900 --virtual-time-budget=3000 --screenshot="$SHOTS/$4" "file://$BUILT/index.html#$1,$3" >/dev/null 2>&1
}
BAD=""
for state in $STATES; do
  # The page's own verdict: the <pre id="stand-error"> index.html writes on failure, or no popover mounted.
  DOM="$(TZ=UTC "$CHROME" --headless --lang=en-US --disable-gpu --allow-file-access-from-files --virtual-time-budget=3000 \
    --dump-dom "file://$BUILT/index.html#$state,light" 2>/dev/null || true)"
  case "$DOM" in *'id="stand-error"'*) BAD="$BAD $state(error)";; *'id="pop"'*|*'id="makosh-pepel-cleanup"'*) ;; *) BAD="$BAD $state(not mounted)";; esac
  # The layout check (index.html): sections that overlap or draw outside their box, at each width.
  for width in 1440 1024 390; do
    LAYOUT="$(TZ=UTC "$CHROME" --headless --lang=en-US --disable-gpu --allow-file-access-from-files --window-size="$width",900 --virtual-time-budget=3000 \
      --dump-dom "file://$BUILT/index.html#$state,light" 2>/dev/null | tr '\n' ' ' || true)"
    case "$LAYOUT" in
      *'id="stand-overlap"'*)
        PAIRS="$(printf '%s' "$LAYOUT" | sed -n 's/.*id="stand-overlap">\([^<]*\)<.*/\1/p')"
        echo "layout: $state at $width: $PAIRS" >&2
        BAD="$BAD $state(overlap@$width)";;
    esac
  done
  for width in 1440 1024 390; do shoot "$state" "$width" light "$state-$width.png"; done
  for width in 1440 390; do shoot "$state" "$width" dark "$state-$width-dark.png"; done
done
ls "$SHOTS" | wc -l | xargs echo "shots written:"
[ -z "$BAD" ] || { echo "stand page failed for:$BAD" >&2; exit 1; }
