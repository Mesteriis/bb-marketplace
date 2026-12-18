#!/bin/sh
# Builds the popover stand into <out-dir>, which must be outside the repository and either new,
# empty, or a directory this script made before (it holds a .pepel-stand marker); anything else is
# refused untouched.
#   <out-dir>/pepel/       a copy of the plugin (package.json edited, node_modules linked)
#   <out-dir>/runtime.js   the stand's SDK stub and shared libraries, bundled by esbuild
#   <out-dir>/index.html   the page; <out-dir>/states.mjs is not needed there (it is inside runtime.js)
# Usage: stand/build.sh <out-dir>
# esbuild is not a dependency of the plugin: set ESBUILD to a binary, or have one on PATH
# or in an npx cache. The plugin's node_modules must be installed.
set -eu
OUT_ARG="${1:?out dir}"
HERE="$(cd "$(dirname "$0")" && pwd)"
PLUGIN="$(cd "$HERE/.." && pwd)"
. "$HERE/out-dir.sh"
OUT="$(resolve_out_dir "$OUT_ARG")" || exit 2
if [ -e "$OUT" ] && [ ! -f "$OUT/.pepel-stand" ] && [ -n "$(ls -A "$OUT")" ]; then
  echo "refusing $OUT_ARG: it exists, is not empty and was not made by this script (no .pepel-stand marker)" >&2
  exit 2
fi
[ -d "$PLUGIN/node_modules" ] || { echo "install the plugin's dependencies first (npm ci)" >&2; exit 2; }

ESBUILD="${ESBUILD:-}"
[ -n "$ESBUILD" ] || ESBUILD="$(command -v esbuild 2>/dev/null || true)"
[ -n "$ESBUILD" ] || ESBUILD="$(ls "$HOME"/.npm/_npx/*/node_modules/.bin/esbuild 2>/dev/null | head -1 || true)"
if [ -z "$ESBUILD" ] || [ ! -x "$ESBUILD" ]; then
  echo "esbuild not found: set ESBUILD=/path/to/esbuild (run 'npx esbuild --version' once to fetch one into the npx cache)" >&2
  exit 2
fi

mkdir -p "$OUT"
touch "$OUT/.pepel-stand"
COPY="$OUT/pepel"
rm -rf "$COPY"
mkdir -p "$COPY"
(cd "$PLUGIN" && tar --exclude=./node_modules --exclude=./dist --exclude=./stand --exclude=./test -cf - .) | (cd "$COPY" && tar -xf -)
ln -s "$PLUGIN/node_modules" "$COPY/node_modules"
cp "$HERE/stand.tsx" "$HERE/runtime-shim.mjs" "$HERE/freeze-clock.mjs" "$HERE/states.mjs" "$COPY/"

# The copy's package.json points the app at the stand; the real one is not touched.
node -e '
const fs = require("node:fs");
const file = process.argv[1];
const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
pkg.bb.app = "./stand.tsx";
fs.writeFileSync(file, JSON.stringify(pkg, null, 2));
' "$COPY/package.json"

(cd "$COPY" && bb plugin build .)
(cd "$COPY" && "$ESBUILD" runtime-shim.mjs --bundle --format=iife --platform=browser --jsx=automatic \
  --define:process.env.NODE_ENV='"development"' --log-level=warning --outfile="$OUT/runtime.js")
cp "$HERE/index.html" "$OUT/index.html"
echo "built: $OUT/index.html"
