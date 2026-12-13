#!/bin/sh
# Optional Dev accelerator. Never compile code on an editor's first export.
set -eu
cd "$(dirname "$0")"
mkdir -p ../.dev
tmp=../.dev/camera-denoise.$$
trap 'rm -f "$tmp"' EXIT
flags=$(pkg-config --cflags --libs libavformat libavcodec libavutil)
clang++ -std=c++17 -O3 -fobjc-arc -framework Foundation -framework Metal camera-denoise.mm $flags -o "$tmp"
mv "$tmp" ../.dev/camera-denoise

cp "../.dev/camera-denoise" "../.dev/camera-denoise-lut"
clang++ -std=c++17 -O3 -fobjc-arc -framework Foundation -framework Metal -framework AVFoundation -framework CoreMedia -framework CoreVideo -framework CoreGraphics -Wno-deprecated-declarations grade-direct.mm -o "$tmp"
mv "$tmp" ../.dev/grade-direct
