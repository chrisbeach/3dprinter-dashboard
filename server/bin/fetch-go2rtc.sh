#!/bin/sh
# Fetch the pinned go2rtc release for this Linux machine into bin/ (git-ignored), verified by checksum.
set -eu
VERSION=v1.9.14
case "$(uname -m)" in
  x86_64|amd64)  ARCH=amd64 SHA256=32d616af226bd731678ffde328b94cfb94e30339bfefc469cfb76323144615a6 ;;
  aarch64|arm64) ARCH=arm64 SHA256=359fabade8a7a51e81a55fe6df6b0ef81764a5e1d63179577534eaaa71904b50 ;;
  armv7l)        ARCH=arm   SHA256=4d7e1639af5a2722a28e864468fd8099b3c1682565446c798bf9e3b38fde12e4 ;;
  *) echo "no pinned go2rtc for $(uname -m): put a go2rtc binary at $(dirname "$0")/go2rtc yourself" >&2; exit 1 ;;
esac
cd "$(dirname "$0")"
if [ -x go2rtc ] && echo "$SHA256  go2rtc" | sha256sum -c --quiet 2>/dev/null; then echo "go2rtc $VERSION already here"; exit 0; fi
curl -fsSL -o go2rtc.tmp "https://github.com/AlexxIT/go2rtc/releases/download/$VERSION/go2rtc_linux_$ARCH"
echo "$SHA256  go2rtc.tmp" | sha256sum -c --quiet
chmod +x go2rtc.tmp && mv go2rtc.tmp go2rtc
echo "fetched go2rtc $VERSION ($ARCH)"
