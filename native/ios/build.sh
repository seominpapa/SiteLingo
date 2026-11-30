#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
target="$1"
out="$root/native-out/ios-$target"
if [[ "$target" == device ]]; then
  arch=arm64-apple-ios16.0
  sdk=iphoneos
elif [[ "$target" == simulator ]]; then
  arch="$(uname -m)-apple-ios16.0-simulator"
  sdk=iphonesimulator
else
  echo 'Usage: native/ios/build.sh [simulator|device]' >&2
  exit 2
fi
mkdir -p "$out/SiteLingo.app" "$out/module-cache"
cp "$root/native/ios/Info.plist" "$out/SiteLingo.app/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.seominpapa.sitelingo" "$out/SiteLingo.app/Info.plist"
if [[ -n "${SITE_LINGO_SERVER_URL:-}" ]]; then
  /usr/libexec/PlistBuddy -c "Set :SiteLingoServer $SITE_LINGO_SERVER_URL" "$out/SiteLingo.app/Info.plist"
fi
xcrun --sdk "$sdk" swiftc -parse-as-library -module-name SiteLingo -target "$arch" \
  -sdk "$(xcrun --sdk "$sdk" --show-sdk-path)" -module-cache-path "$out/module-cache" \
  "$root/native/ios/SiteLingo.swift" -o "$out/SiteLingo.app/SiteLingo"
if [[ "$target" == simulator ]]; then
  codesign --force --sign - "$out/SiteLingo.app"
  ditto -c -k --keepParent "$out/SiteLingo.app" "$root/native-out/SiteLingo-iOS-Simulator.zip"
fi
