#!/bin/bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-"$here/../.dev"}
[ "${2:-$(uname -m)}" = arm64 ] || exit 0
mkdir -p "$out"
tmp=$(mktemp -d "$out/.mac-export.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
/usr/bin/clang++ -std=c++17 -arch arm64 -mmacosx-version-min=13.0 -O3 -fobjc-arc -Wno-deprecated-declarations \
  -framework Foundation -framework AVFoundation -framework VideoToolbox -framework CoreMedia \
  -framework CoreVideo -framework Metal -framework ImageIO -framework CoreGraphics \
  "$here/mac-export.mm" -o "$tmp/mac-export"
mv "$tmp/mac-export" "$out/mac-export"
