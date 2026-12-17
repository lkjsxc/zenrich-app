#!/bin/sh
set -eu
# Standalone audio converter. No GPL/nonfree components or network protocols.
TASK_ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
TASK_SRC="$TASK_ROOT/.cache/ffmpeg-8.0"
mkdir -p "$TASK_ROOT/.cache"
if [ ! -f "$TASK_SRC/configure" ]; then
  curl --fail --location https://ffmpeg.org/releases/ffmpeg-8.0.tar.xz -o "$TASK_ROOT/.cache/ffmpeg-8.0.tar.xz"
  echo "b2751fccb6cc4c77708113cd78b561059b6fa904b24162fa0be2d60273d27b8e  $TASK_ROOT/.cache/ffmpeg-8.0.tar.xz" | (if command -v sha256sum >/dev/null 2>&1; then sha256sum -c -; else shasum -a 256 -c -; fi)
  tar -xJf "$TASK_ROOT/.cache/ffmpeg-8.0.tar.xz" -C "$TASK_ROOT/.cache"
fi
cd "$TASK_SRC"
if [ "$(uname -s)" = Darwin ]; then
  set -- --extra-cflags=-mmacosx-version-min=14.0 --extra-ldflags=-mmacosx-version-min=14.0 "$@"
fi
if [ -f ffbuild/config.mak ]; then make clean; fi
./configure --prefix=/usr/local --disable-everything --disable-autodetect --disable-doc --disable-debug --disable-network --disable-gpl --disable-nonfree --disable-x86asm --disable-programs --enable-ffmpeg --enable-swresample --enable-protocol=file --enable-decoder=aac,mp3,pcm_s16le,flac,opus,vorbis --enable-demuxer=mov,mpegts,mp3,wav,flac,ogg,matroska --enable-encoder=pcm_s16le --enable-muxer=wav --enable-filter=aresample,anull,aformat "$@"
make -j4
mkdir -p "$TASK_ROOT/.cache/local-helper/bin"
if [ -f ffmpeg.exe ]; then cp ffmpeg.exe "$TASK_ROOT/.cache/local-helper/bin/ffmpeg.exe"; else cp ffmpeg "$TASK_ROOT/.cache/local-helper/bin/ffmpeg"; fi
# The configure log includes the host environment. Ship the build recipe
# and its platform arguments so the converter can be reproduced.
{
  printf '# sh scripts/build-ffmpeg.sh'
  if [ -f ffmpeg.exe ]; then printf ' --extra-ldflags=-static'; fi
  printf '\n'
  cat "$TASK_ROOT/scripts/build-ffmpeg.sh"
} > "$TASK_ROOT/.cache/local-helper/FFMPEG-BUILD.txt"
cp COPYING.LGPLv2.1 "$TASK_ROOT/.cache/local-helper/FFMPEG-LICENSE.txt"
