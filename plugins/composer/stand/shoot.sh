#!/bin/sh
# Renders the stand in headless Chromium: widths 960/1280/1600, dark/light, five states.
# Usage: stand/shoot.sh <out-dir>   (Chromium must run outside the sandbox)
set -e
OUT="${1:?out dir}"; mkdir -p "$OUT"
CHROME="$(ls -d "$HOME"/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-mac-arm64/chrome-headless-shell | tail -1)"
HERE="$(cd "$(dirname "$0")" && pwd)"
for w in 960 1280 1600; do for theme in dark light; do for state in plain plus menu shelf3 longbranch; do
  "$CHROME" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size=$w,760 \
    --virtual-time-budget=2500 --screenshot="$OUT/$theme-$w-$state.png" "file://$HERE/stand.html#$theme,$state" >/dev/null 2>&1
done; done; done
for state in plain plus menu; do "$CHROME" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size=960,760 \
  --virtual-time-budget=2500 --screenshot="$OUT/dark-960-$state-before.png" "file://$HERE/stand.html#dark,$state,off" >/dev/null 2>&1; done
# Same size as the reference (960x600) for the Compare block.
for state in plain plus menu; do "$CHROME" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --window-size=960,600 \
  --virtual-time-budget=2500 --screenshot="$OUT/ref-size-dark-$state.png" "file://$HERE/stand.html#dark,$state" >/dev/null 2>&1; done
