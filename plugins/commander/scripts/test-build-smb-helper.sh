#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
scratch=$(mktemp -d "${TMPDIR:-/tmp}/commander-smb-helper-test.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
scratch=$(cd -- "$scratch" && pwd -P)
export RUSTUP_HOME=${RUSTUP_HOME:-"$HOME/.rustup"}
registry=${CARGO_HOME:-"$HOME/.cargo"}/registry
helper=commander-smb-helper

for variant in first 'second checkout'; do
  export HOME="$scratch/$variant home"
  export CARGO_HOME="$HOME/.cargo"
  checkout="$scratch/$variant"
  mkdir -p "$checkout/smb-helper" "$checkout/bin" "$checkout/scripts" "$CARGO_HOME/registry"
  # Share the initial downloads via copy-on-write, keeping registry paths distinct.
  for directory in cache index; do
    if [[ -d "$registry/$directory" ]]; then
      cp -cR "$registry/$directory" "$CARGO_HOME/registry/"
    fi
  done
  (cd "$root/smb-helper" && tar --exclude './target' -cf - .) | (cd "$checkout/smb-helper" && tar -xf -)
  cp "$root/package.json" "$checkout/"
  cp "$root/scripts/helper-sums.mjs" "$checkout/scripts/"
  cp "$root/scripts/build-smb-helper.sh" "$checkout/scripts/"
  (cd "$checkout" && npm run build:smb-helper)
  if ! binary_strings=$(strings "$checkout/bin/$helper"); then
    printf 'Could not inspect SMB helper with strings.\n' >&2
    exit 1
  fi
  if grep -Eq '/Users/|/private/var/|/Library/Developer/' <<< "$binary_strings"; then
    printf 'SMB helper contains a local build path.\n' >&2
    exit 1
  fi
done

first=$(cd "$scratch/first/bin" && shasum -a 256 "$helper")
second=$(cd "$scratch/second checkout/bin" && shasum -a 256 "$helper")
if [[ "$first" != "$second" ]]; then
  printf 'SMB helper hashes differ:\n%s\n%s\n' "$first" "$second" >&2
  exit 1
fi
# bin/SHA256SUMS lists every helper; this build made one of them.
grep -E "  $helper\$" "$root/bin/SHA256SUMS" | (cd "$scratch/first/bin" && shasum -a 256 -c -)
printf '%s\n' "$first"
