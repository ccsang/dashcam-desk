#!/usr/bin/env bash
set -euo pipefail

# Build a minimal static FFmpeg binary containing only the codecs, containers,
# parsers, protocols, bit-stream filters, and filters used by Dashcam Desk.
# Supports macOS (arm64/x86_64) and Windows (MSYS2 UCRT64 / MINGW64).

FFMPEG_VERSION="${FFMPEG_VERSION:-7.1.1}"
X264_REF="${X264_REF:-stable}"
X265_REF="${X265_REF:-4.1}"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNAME_S="$(uname -s)"
ARCH_RAW="$(uname -m)"

case "$UNAME_S" in
  Darwin)
    TARGET_OS="darwin"
    export MACOSX_DEPLOYMENT_TARGET=13.0
    JOBS="$(sysctl -n hw.ncpu)"
    OUT_BIN_DEFAULT="$ROOT_DIR/.data/runtime/darwin-${ARCH_RAW}/ffmpeg"
    ;;
  MINGW*|MSYS*|CYGWIN*)
    TARGET_OS="windows"
    JOBS="$(nproc 2>/dev/null || echo 4)"
    OUT_BIN_DEFAULT="$ROOT_DIR/.data/runtime/win32-x64/ffmpeg.exe"
    ;;
  *)
    echo "Unsupported host OS: $UNAME_S" >&2
    exit 1
    ;;
esac

OUT_BIN="${1:-${FFMPEG_OUT:-$OUT_BIN_DEFAULT}}"
mkdir -p "$(dirname "$OUT_BIN")"
OUT_DIR="$(cd "$(dirname "$OUT_BIN")" && pwd)"
OUT_BIN="$OUT_DIR/$(basename "$OUT_BIN")"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/dashcam-ffmpeg-build-XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

PREFIX="$WORK_DIR/prefix"
mkdir -p "$PREFIX" "$WORK_DIR/src"
export PKG_CONFIG_PATH="$PREFIX/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"

echo "Building minimal FFmpeg $FFMPEG_VERSION for $TARGET_OS ($ARCH_RAW) -> $OUT_BIN"

# 1. Build static libx264
echo "==> Cloning & building static libx264 ($X264_REF)"
git clone --depth 1 --branch "$X264_REF" https://code.videolan.org/videolan/x264.git "$WORK_DIR/src/x264"
pushd "$WORK_DIR/src/x264" >/dev/null
X264_FLAGS=(
  --prefix="$PREFIX"
  --enable-static
  --enable-pic
  --disable-cli
  --disable-opencl
  --disable-avs
  --disable-ffms
  --disable-gpac
  --disable-lsmash
  --disable-swscale
  --disable-lavf
)
if [ "$TARGET_OS" = "windows" ]; then
  X264_FLAGS+=(--enable-win32thread --extra-cflags="-O2" --extra-ldflags="-static")
else
  X264_FLAGS+=(--extra-cflags="-arch $ARCH_RAW -mmacosx-version-min=13.0" --extra-ldflags="-arch $ARCH_RAW -mmacosx-version-min=13.0")
fi
./configure "${X264_FLAGS[@]}"
make -j"$JOBS"
make install
popd >/dev/null

# 2. Build static libx265 (8-bit, no CLI, no shared libs)
echo "==> Cloning & building static libx265 ($X265_REF)"
git clone --depth 1 --branch "$X265_REF" https://bitbucket.org/multicoreware/x265_git.git "$WORK_DIR/src/x265"
sed -i.bak -E \
  -e 's/(cmake_policy\(SET CMP[0-9]+[[:space:]]+)OLD\)/\1NEW)/g' \
  -e 's/STREQUAL[[:space:]]+"Clang"/MATCHES "Clang"/g' \
  "$WORK_DIR/src/x265/source/CMakeLists.txt"
mkdir -p "$WORK_DIR/src/x265/build-static"
pushd "$WORK_DIR/src/x265/build-static" >/dev/null
X265_CMAKE_ARGS=(
  -G "Unix Makefiles"
  -DCMAKE_BUILD_TYPE=Release
  -DCMAKE_INSTALL_PREFIX="$PREFIX"
  -DCMAKE_POLICY_VERSION_MINIMUM=3.5
  -DENABLE_SHARED=OFF
  -DENABLE_CLI=OFF
  -DENABLE_LIBNUMA=OFF
  -DENABLE_ASSEMBLY=ON
  -DSTATIC_LINK_CRT=ON
)
if [ "$TARGET_OS" = "darwin" ]; then
  X265_CMAKE_ARGS+=(
    -DCMAKE_OSX_ARCHITECTURES="$ARCH_RAW"
    -DCMAKE_OSX_DEPLOYMENT_TARGET=13.0
  )
fi
cmake ../source "${X265_CMAKE_ARGS[@]}"
cmake --build . -j"$JOBS"
cmake --install .
popd >/dev/null

# Ensure pkg-config static linking works cleanly on macOS / MSYS2 even if x265.pc omits C++ runtime flags.
if [ -f "$PREFIX/lib/pkgconfig/x265.pc" ]; then
  if [ "$TARGET_OS" = "windows" ]; then
    sed -i.bak -E 's/[[:space:]]*(-lpthread|-lgcc_s)//g' "$PREFIX/lib/pkgconfig/x265.pc"
  fi
  cat "$PREFIX/lib/pkgconfig/x265.pc"
fi

# 3. Download FFmpeg tarball
echo "==> Downloading FFmpeg $FFMPEG_VERSION"
FFMPEG_TAR="$WORK_DIR/ffmpeg-${FFMPEG_VERSION}.tar.xz"
curl -fsSL "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" -o "$FFMPEG_TAR"
tar -xf "$FFMPEG_TAR" -C "$WORK_DIR/src"

pushd "$WORK_DIR/src/ffmpeg-${FFMPEG_VERSION}" >/dev/null

FFMPEG_FLAGS=(
  --prefix="$PREFIX"
  --pkg-config-flags="--static"
  --disable-everything
  --disable-doc
  --disable-htmlpages
  --disable-manpages
  --disable-podpages
  --disable-txtpages
  --disable-ffplay
  --disable-ffprobe
  --disable-network
  --disable-autodetect
  --disable-debug
  --enable-small
  --enable-gpl
  --enable-version3
  --enable-libx264
  --enable-libx265
  --enable-zlib
  --enable-avdevice
  --enable-indev=lavfi
  --enable-protocol=file,pipe
  --enable-demuxer=mov,matroska,mpegts,avi,concat,image2,image2pipe,image_jpeg_pipe,mjpeg,image_png_pipe,image_webp_pipe,rawvideo,pcm_s16le
  --enable-muxer=mp4,mov,image2,image2pipe,rawvideo,null
  --enable-parser=h264,hevc,aac,mjpeg,png,webp
  --enable-decoder=h264,hevc,aac,pcm_s16le,pcm_s16be,pcm_u8,pcm_alaw,pcm_mulaw,mjpeg,png,webp,rawvideo,wrapped_avframe
  --enable-encoder=libx264,libx265,aac,mjpeg,png,rawvideo,wrapped_avframe
  --enable-filter=scale,crop,fps,format,aformat,select,null,aresample,anull,unsharp,transpose,hflip,vflip,testsrc2,color
  --enable-bsf=h264_mp4toannexb,hevc_mp4toannexb,aac_adtstoasc,extract_extradata
)

if [ "$TARGET_OS" = "darwin" ]; then
  FFMPEG_FLAGS+=(
    --enable-videotoolbox
    --enable-audiotoolbox
    --enable-hwaccel=h264_videotoolbox,hevc_videotoolbox
    --enable-encoder=h264_videotoolbox,hevc_videotoolbox,aac_at
    --enable-filter=scale_vt,transpose_vt
    --extra-cflags="-I$PREFIX/include -arch $ARCH_RAW -mmacosx-version-min=13.0"
    --extra-ldflags="-L$PREFIX/lib -arch $ARCH_RAW -mmacosx-version-min=13.0"
    --extra-libs="-lc++"
  )
else
  FFMPEG_FLAGS+=(
    --enable-w32threads
    --extra-cflags="-I$PREFIX/include -O2"
    --extra-ldflags="-L$PREFIX/lib -static -static-libgcc -static-libstdc++"
    --extra-libs="-lstdc++ -lgcc_eh"
  )
fi

echo "==> pkg-config check:"
command -v pkg-config || true
pkg-config --static --cflags --libs x264 x265 || true

if ! ./configure "${FFMPEG_FLAGS[@]}"; then
  echo "==> FFmpeg configure failed, tailing ffbuild/config.log:" >&2
  tail -n 60 ffbuild/config.log >&2 || true
  exit 1
fi
make -j"$JOBS"

if [ "$TARGET_OS" = "darwin" ]; then
  cp ffmpeg "$OUT_BIN"
  strip -x "$OUT_BIN" || true
  chmod +x "$OUT_BIN"
  echo "==> Checking macOS dynamic library linkage:"
  otool -L "$OUT_BIN"
  if otool -L "$OUT_BIN" | tail -n +2 | grep -v -E '^\s+(/usr/lib/|/System/Library/)'; then
    echo "ERROR: Forbidden non-system dylib dependency found in $OUT_BIN" >&2
    exit 1
  fi
else
  cp ffmpeg.exe "$OUT_BIN"
  strip --strip-unneeded "$OUT_BIN" || true
  echo "==> Checking Windows DLL imports:"
  IMPORTS="$(objdump -p "$OUT_BIN" | grep -i "DLL Name:" | awk '{print $3}' || true)"
  echo "$IMPORTS"
  NON_SYSTEM="$(printf '%s\n' "$IMPORTS" | grep -viE '^(KERNEL32|ADVAPI32|USER32|GDI32|SHELL32|OLE32|WS2_32|BCRYPT|CRYPT32|SHLWAPI|VERSION|WINMM|AVICAP32|MSVCRT|api-ms-win-.*|ucrtbase)\.dll$' || true)"
  if [ -n "$NON_SYSTEM" ]; then
    echo "ERROR: Non-system DLL imports found in $OUT_BIN:" >&2
    echo "$NON_SYSTEM" >&2
    exit 1
  fi
fi

ls -lh "$OUT_BIN"
popd >/dev/null
