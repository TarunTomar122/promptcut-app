#!/bin/bash
# Build the NUT pipe helper with relocatable libraries, independent of Homebrew.
set -eu
cd "$(dirname "$0")"
out=$1
arch=$2
[ "$arch" = arm64 ] || exit 0
[ "$(uname -m)" = arm64 ] || { echo "Build the camera helper on Apple silicon" >&2; exit 1; }
version=9.0.1
sha=cf38e0e28c7e5605942c4a77755349b0145804a397af37eb1fb4c77cb237f635
file=ffmpeg-$version.tar.xz
cache="${PROMPTCUT_CAMERA_CACHE:-$HOME/Library/Caches/Promptcut/camera}"
mkdir -p "$cache" "$out"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
if ! test -f "$cache/$file"; then
  curl -fsSL --retry 2 --max-time 120 "https://ffmpeg.org/releases/$file" -o "$tmp/$file"
  ( cd "$tmp"; echo "$sha  $file" | shasum -a 256 -c - )
  mv "$tmp/$file" "$cache/$file"
fi
( cd "$cache"; echo "$sha  $file" | shasum -a 256 -c - )
tar -xf "$cache/$file" -C "$tmp"
src="$tmp/ffmpeg-$version"
export MACOSX_DEPLOYMENT_TARGET=13.0
(
  cd "$src"
  ./configure --prefix="$src/installed" --disable-everything --disable-autodetect --disable-network --disable-programs \
    --disable-doc --disable-debug --disable-avdevice --disable-avfilter --disable-swscale --disable-swresample \
    --disable-static --enable-shared --install-name-dir=@loader_path --enable-decoder=rawvideo --enable-encoder=rawvideo \
    --enable-demuxer=nut --enable-muxer=nut --enable-protocol=pipe --extra-cflags=-mmacosx-version-min=13.0 --extra-ldflags=-mmacosx-version-min=13.0
  make -j6 install
)
prefix="$src/installed"
cp -L "$prefix"/lib/libav{codec.63,format.63,util.61}.dylib "$out/"
clang++ -std=c++17 -O3 -fobjc-arc -framework Foundation -framework Metal camera-denoise.mm \
  -I"$prefix/include" -L"$prefix/lib" -lavformat -lavcodec -lavutil -o "$out/camera-denoise"
clang++ -std=c++17 -O3 -fobjc-arc -framework Foundation -framework Metal -framework AVFoundation -framework CoreMedia -framework CoreVideo -framework CoreGraphics -Wno-deprecated-declarations grade-direct.mm -o "$out/grade-direct"
for program in "$out"/*.dylib "$out/camera-denoise" "$out/grade-direct"; do
  otool -L "$program" | awk 'NR > 1 && $1 !~ /^(\/System\/Library\/|\/usr\/lib\/|@loader_path\/)/ {print; exit 1}'
  codesign --force --sign - "$program"
done
cp "$src/COPYING.LGPLv2.1" "$out/LICENSE-FFmpeg"
cp "$cache/$file" camera-denoise.mm grade-direct.mm grade-metal.h release-camera.sh "$out/"
echo "Camera denoising uses dynamically linked FFmpeg $version (LGPL 2.1 or later). Original source, build options and license are included in this directory." > "$out/NOTICE"

cp "$out/camera-denoise" "$out/camera-denoise-lut"
