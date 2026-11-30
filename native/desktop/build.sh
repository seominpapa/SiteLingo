#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
input=${1:?Use the official Electron release ZIP of the target platform.}
platform=${2:?Select mac-arm64 or win-x64.}
mkdir -p "$root/native-out"
out="$(mktemp -d "$root/native-out/desktop-build.XXXXXX")"
trap 'rm -rf "$out"' EXIT
ditto -x -k "$input" "$out"
if [[ "$platform" == mac-arm64 ]]; then
  mv "$out/Electron.app" "$out/SiteLingo.app"
  base="$out/SiteLingo.app/Contents"
  resources="$base/Resources"
  info="$base/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.sitelingo.desktop" \
    -c "Set :CFBundleName SiteLingo" -c "Set :CFBundleDisplayName SiteLingo" "$info"
  /usr/libexec/PlistBuddy -c "Set :NSMicrophoneUsageDescription SiteLingo 회의에서 발언 음성을 전송합니다." "$info" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :NSMicrophoneUsageDescription string SiteLingo 회의에서 발언 음성을 전송합니다." "$info"
elif [[ "$platform" == win-x64 ]]; then
  mkdir -p "$out/SiteLingo"
  shopt -s dotglob
  for item in "$out"/*; do
    [[ "${item##*/}" == SiteLingo ]] || mv "$item" "$out/SiteLingo/"
  done
  mv "$out/SiteLingo/electron.exe" "$out/SiteLingo/SiteLingo.exe"
  resources="$out/SiteLingo/resources"
else
  echo 'Unsupported desktop target' >&2
  exit 2
fi
mkdir -p "$resources/app"
cp "$root/native/desktop/main.cjs" "$root/native/desktop/package.json" "$resources/app/"
if [[ -n "${SITE_LINGO_SERVER_URL:-}" ]]; then
  node --input-type=module - "$resources/app/package.json" "$SITE_LINGO_SERVER_URL" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const path = process.argv[2]
const config = JSON.parse(readFileSync(path, 'utf8'))
const url = new URL(process.argv[3])
if (url.protocol !== 'https:' || url.username || url.password) throw new Error('A plain HTTPS URL is required')
config.homepage = url.href
writeFileSync(path, JSON.stringify(config, null, 2) + '\n')
JS
fi
if [[ "$platform" == mac-arm64 ]]; then
  codesign --force --deep --sign - "$out/SiteLingo.app"
  codesign --verify --deep --strict "$out/SiteLingo.app"
  ditto -c -k --keepParent "$out/SiteLingo.app" "$root/native-out/SiteLingo-macOS-arm64.zip"
else
  ditto -c -k --keepParent "$out/SiteLingo" "$root/native-out/SiteLingo-Windows-x64.zip"
fi
