#!/bin/bash
# Software HEVC Master needs a real 10-bit x265. The standard macOS FFmpeg
# supports 8-bit x265 only, even when given yuv420p10le frames.
set -euo pipefail
cd "$(dirname "$0")"
out=$1
[ "$2" = arm64 ] || exit 0
[ "$(uname -m)" = arm64 ] || exit 1
export MACOSX_DEPLOYMENT_TARGET=13.0
tmp=$(mktemp -d "${TMPDIR:-/tmp}/master.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
cache="${PROMPTCUT_CAMERA_CACHE:-$HOME/Library/Caches/Promptcut/camera}"
mkdir -p "$out" "$cache"
archive=x265_4.3.tar.gz
sha=83c53e4c8bbb8f1e33ed59e10a7d621d1d7801ca853910c3eb41f038b8ffb121
if [ ! -f "$cache/$archive" ]; then
  curl -fsSL --retry 2 --max-time 120 "https://github.com/Multicorewareinc/x265/releases/download/4.3/$archive" -o "$tmp/$archive"
  (cd "$tmp"; echo "$sha  $archive" | shasum -a 256 -c -)
  mv "$tmp/$archive" "$cache/$archive"
fi
# FFmpeg archive fetched and bundled by release-camera.sh. Both helpers use
# the same unmodified upstream source, built separately with different flags.
ff=ffmpeg-9.0.1
(cd "$cache"; echo "$sha  $archive" | shasum -a 256 -c -
 echo "cf38e0e28c7e5605942c4a77755349b0145804a397af37eb1fb4c77cb237f635  $ff.tar.xz" | shasum -a 256 -c -)
tar -xzf "$cache/$archive" -C "$tmp"
tar -xf "$cache/$ff.tar.xz" -C "$tmp"
prefix="$tmp/prefix"
cmake -S "$tmp/x265_4.3/source" -B "$tmp/main10" -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX="$prefix" -DENABLE_CLI=OFF -DENABLE_SHARED=OFF -DHIGH_BIT_DEPTH=ON
cmake --build "$tmp/main10" --target install --parallel 6
(
  cd "$tmp/$ff"
  export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
  ./configure --disable-autodetect --disable-debug --disable-network --disable-doc --disable-ffplay --disable-ffprobe \
    --disable-avdevice --disable-encoders --enable-encoder=libx265 --enable-gpl --enable-libx265 --pkg-config-flags=--static \
    --enable-zlib --enable-bzlib --enable-iconv --extra-libs=-liconv --enable-videotoolbox --enable-audiotoolbox \
    --extra-cflags=-mmacosx-version-min=13.0 --extra-ldflags=-mmacosx-version-min=13.0 || { tail -60 ffbuild/config.log; exit 1; }
  make -j6 ffmpeg
)
tool="$out/ffmpeg-main10"
cp "$tmp/$ff/ffmpeg" "$tool"
otool -L "$tool" | awk 'NR > 1 && $1 !~ /^(\/System\/Library\/|\/usr\/lib\/)/ {print; exit 1}'
codesign --force --sign - "$tool"
"$tool" -hide_banner -h encoder=libx265 2>&1 | grep 'Supported pixel formats:.*yuv420p10le'
cp "$cache/$archive" release-master.sh "$out/"
cp "$tmp/$ff/COPYING.GPLv2" "$out/LICENSE-Main10"
echo 'ffmpeg-main10 uses FFmpeg 9.0.1 and x265 4.3. GPL v2 or later. Both source archives, license and build script are included here.' > "$out/NOTICE-Main10"
