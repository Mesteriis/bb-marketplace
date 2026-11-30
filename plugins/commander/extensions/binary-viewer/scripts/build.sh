#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
mkdir -p "${1:-$root/dist}"
package=$(cd -- "${1:-$root/dist}" && pwd -P)
cd "$root"
target=aarch64-apple-darwin
binary=commander-binary-viewer
sdk_version=26.5
if [[ -z "${SDKROOT:-}" ]]; then
  clt="/Library/Developer/CommandLineTools/SDKs/MacOSX$sdk_version.sdk"
  if [[ -f "$clt/SDKSettings.json" ]]; then
    SDKROOT="$clt"
  else
    SDKROOT=$(xcrun --sdk "macosx$sdk_version" --show-sdk-path 2>/dev/null || true)
  fi
fi
if [[ ! -f "${SDKROOT:-}/SDKSettings.json" ]] ||
   [[ $(node -p 'require(process.argv[1]).Version' "$SDKROOT/SDKSettings.json") != "$sdk_version" ]]; then
  printf 'Укажите SDKROOT с macOS SDK %s.\n' "$sdk_version" >&2
  exit 1
fi
export SDKROOT MACOSX_DEPLOYMENT_TARGET=11.0
export SOURCE_DATE_EPOCH=1783382400 # Дата сборки rustc 1.97.0.
target_dir=${CARGO_TARGET_DIR:-"$root/target"}
cargo_home=${CARGO_HOME:-"$HOME/.cargo"}
mkdir -p "$target_dir" "$cargo_home"
target_dir=$(cd -- "$target_dir" && pwd -P)
CARGO_HOME=$(cd -- "$cargo_home" && pwd -P)
export CARGO_HOME

toolchain=$(sed -n 's/^channel = "\([^"]*\)"$/\1/p' rust-toolchain.toml)
unset RUSTFLAGS RUSTC RUSTC_WRAPPER RUSTC_WORKSPACE_WRAPPER
sysroot=$(rustc "+$toolchain" --print sysroot)
flags=(
  "--remap-path-prefix=$root=/commander/binary-viewer"
  "--remap-path-prefix=$CARGO_HOME/registry=/cargo/registry"
  "--remap-path-prefix=$target_dir=/commander/target"
  "--remap-path-prefix=$sysroot=/rust-toolchain"
  # The pinned LLD omits the path-dependent UUID of Apple ld.
  "-Clink-arg=--ld-path=$sysroot/lib/rustlib/$target/bin/gcc-ld/ld64.lld"
  "-Clink-arg=-Wl,-S,-final_output,$binary"
)
export CARGO_ENCODED_RUSTFLAGS
CARGO_ENCODED_RUSTFLAGS=$(IFS=$'\x1f'; printf '%s' "${flags[*]}")

if ! cargo "+$toolchain" fetch --locked --offline 2>/dev/null; then
  cargo "+$toolchain" fetch --locked
fi
cargo "+$toolchain" build --release --locked --offline --target "$target" --target-dir "$target_dir"

mkdir -p "$package/bin"
install -m 755 "$target_dir/$target/release/$binary" "$package/bin/$binary"
install -m 644 commander-extension.json "$package/commander-extension.json"
cargo "+$toolchain" metadata --locked --offline --format-version 1 |
  node scripts/notices.mjs "$package/THIRD_PARTY_NOTICES"
(cd "$package/bin" && shasum -a 256 "$binary" > SHA256SUMS)
