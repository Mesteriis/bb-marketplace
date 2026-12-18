#!/bin/sh
# Renders every stand state at widths 1440, 1024 and 390, light theme, to <shots-dir>/<state>-<width>.png;
# dark theme at 1440 and 390 as <state>-<width>-dark.png.
# Usage: stand/shoot.sh <built-dir> <shots-dir> [state ...]
# The page's clock is frozen (runtime-shim.mjs) and Chromium runs with TZ=UTC and --lang=en-US,
# so the same build gives byte-identical PNGs.
# Chromium has to run outside the command sandbox.
set -eu
BUILT="${1:?built dir (from build.sh)}"
SHOTS="${2:?shots dir}"
shift 2
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$SHOTS"
[ -f "$BUILT/index.html" ] || { echo "no $BUILT/index.html: run build.sh first" >&2; exit 2; }
CHROME="$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-mac-arm64/chrome-headless-shell | tail -1)"
STATES="$*"
[ -n "$STATES" ] || STATES="$(node --input-type=module -e "import { NAMES } from '$HERE/states.mjs'; console.log(NAMES.join(' '))")"

shoot() { # state width theme file
  TZ=UTC LANG=en_US.UTF-8 "$CHROME" --headless --lang=en-US --disable-gpu --hide-scrollbars --allow-file-access-from-files --force-device-scale-factor=2 \
    --window-size="$2",900 --virtual-time-budget=3000 --screenshot="$SHOTS/$4" "file://$BUILT/index.html#$1,$3" >/dev/null 2>&1
}
for state in $STATES; do
  for width in 1440 1024 390; do shoot "$state" "$width" light "$state-$width.png"; done
  for width in 1440 390; do shoot "$state" "$width" dark "$state-$width-dark.png"; done
done
ls "$SHOTS" | wc -l | xargs echo "shots written:"
