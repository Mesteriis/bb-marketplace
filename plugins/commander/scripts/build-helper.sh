#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$root/helper"

target=aarch64-apple-darwin
sdk_version=26.5
# The SDK version is recorded in the Mach-O load commands.
if [[ -z "${SDKROOT:-}" ]]; then
  SDKROOT=$(xcrun --sdk "macosx$sdk_version" --show-sdk-path 2>/dev/null || true)
fi
if [[ ! -f "${SDKROOT:-}/SDKSettings.json" ]] ||
   [[ $(node -p 'require(process.argv[1]).Version' "$SDKROOT/SDKSettings.json") != "$sdk_version" ]]; then
  printf 'Set SDKROOT to the macOS %s SDK directory.\n' "$sdk_version" >&2
  printf 'If installed via Command Line Tools, use SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX%s.sdk.\n' "$sdk_version" >&2
  exit 1
fi
export SDKROOT
target_dir="$PWD/target"
cargo_home=${CARGO_HOME:-"$HOME/.cargo"}
mkdir -p "$cargo_home"
export CARGO_HOME
CARGO_HOME=$(cd -- "$cargo_home" && pwd -P)

# Honor the repository pin even if the caller has a rustup override.
toolchain=$(sed -n 's/^channel = "\([^"]*\)"$/\1/p' rust-toolchain.toml)
unset RUSTFLAGS RUSTC RUSTC_WRAPPER RUSTC_WORKSPACE_WRAPPER
export SOURCE_DATE_EPOCH=1783382400 # 2026-07-07 UTC, the pinned rustc build date.
export MACOSX_DEPLOYMENT_TARGET=11.0
sysroot=$(rustc "+$toolchain" --print sysroot)

# Cargo splits RUSTFLAGS on spaces. The encoded form keeps paths with spaces intact.
flags=(
  "--remap-path-prefix=$PWD=/commander/helper"
  "--remap-path-prefix=$CARGO_HOME/registry=/cargo/registry"
  "--remap-path-prefix=$target_dir=/commander/target"
  "--remap-path-prefix=$sysroot=/rust-toolchain"
  # Apple ld embeds a path-dependent Mach-O UUID. Use the pinned Rust toolchain’s LLD.
  "-Clink-arg=--ld-path=$sysroot/lib/rustlib/$target/bin/gcc-ld/ld64.lld"
  # Omit the debug map before LLD hashes the executable for LC_UUID.
  "-Clink-arg=-Wl,-S,-final_output,commander-archive-helper"
)
export CARGO_ENCODED_RUSTFLAGS
CARGO_ENCODED_RUSTFLAGS=$(IFS=$'\x1f'; printf '%s' "${flags[*]}")

# Resolve from the local cache (or a configured vendor directory) first.
if ! cargo "+$toolchain" fetch --locked --offline --target "$target" 2>/dev/null; then
  cargo "+$toolchain" fetch --locked --target "$target"
fi
cargo "+$toolchain" build --release --locked --offline --target "$target" --target-dir "$target_dir"

mkdir -p "$root/bin"
install -m 755 "$target_dir/$target/release/commander-archive-helper" "$root/bin/commander-archive-helper"
node "$root/scripts/helper-sums.mjs"
