#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p bin
tmpdir=$(mktemp -d "${TMPDIR:-/tmp}/calendar-eventkit.XXXXXX")
trap 'rm -rf "$tmpdir"' EXIT HUP INT TERM
for arch in arm64 x86_64; do
  swiftc -O -target "$arch-apple-macos12.0" native/eventkit-helper.swift \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/Info.plist \
    -o "$tmpdir/eventkit-$arch"
done
lipo -create "$tmpdir/eventkit-arm64" "$tmpdir/eventkit-x86_64" -output bin/eventkit-helper
codesign --force --sign - --identifier app.getbb.makosh.calendar.eventkit --options runtime bin/eventkit-helper
codesign --verify --all-architectures --strict bin/eventkit-helper
