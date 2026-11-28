#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")" && pwd -P)
scratch=$(mktemp -d "${TMPDIR:-/tmp}/commander-helper-diagnostics.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

cat > "$scratch/strings" <<'STUB'
#!/bin/sh
echo 'Injected strings failure.' >&2
exit 1
STUB
chmod +x "$scratch/strings"

status=0
PATH="$scratch:$PATH" bash "$root/test-build-helper.sh" >"$scratch/strings.log" 2>&1 || status=$?
if [[ "$status" != 1 ]] ||
   ! grep -Fxq 'Injected strings failure.' "$scratch/strings.log" ||
   ! grep -Fxq 'Could not inspect helper with strings.' "$scratch/strings.log"; then
  printf 'Expected strings failure to stop the build verification with exit 1. Got %s.\n' "$status" >&2
  tail -16 "$scratch/strings.log" >&2
  exit 1
fi

status=0
SDKROOT="$scratch/missing-sdk" bash "$root/build-helper.sh" >"$scratch/sdk.log" 2>&1 || status=$?
if [[ "$status" != 1 ]] ||
   ! grep -Fq '/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk' "$scratch/sdk.log"; then
  printf 'Expected missing SDK to report the Command Line Tools path with exit 1. Got %s.\n' "$status" >&2
  cat "$scratch/sdk.log" >&2
  exit 1
fi

printf 'Helper build diagnostics OK.\n'
