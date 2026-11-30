#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
out="$root/native-out/android"
sdk=${ANDROID_SDK_ROOT:-${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}}
java_home=${JAVA_HOME:-/opt/homebrew/opt/openjdk/libexec/openjdk.jdk/Contents/Home}
tools="$sdk/build-tools/${ANDROID_BUILD_TOOLS:-36.0.0}"
platform=${ANDROID_API_LEVEL:-36}
android_jar="$sdk/platforms/android-$platform/android.jar"
mkdir -p "$out/classes" "$out/dex"
export JAVA_HOME="$java_home"
export PATH="$java_home/bin:$PATH"
server=${SITE_LINGO_SERVER_URL:-https://sitelingo-staging.sjkwak300.workers.dev/}
node --input-type=module - "$server" "$out/SiteLingoBuild.java" <<'JS'
import { writeFileSync } from 'node:fs'
const url = new URL(process.argv[2])
if (url.protocol !== 'https:' || url.username || url.password) throw new Error('A plain HTTPS URL is required')
writeFileSync(process.argv[3], 'package com.sitelingo.app;\nfinal class SiteLingoBuild { static final String SERVER_URL = ' + JSON.stringify(url.href) + '; }\n')
JS
"$tools/aapt2" link \
  -I "$android_jar" --manifest "$root/native/android/app/src/main/AndroidManifest.xml" \
  --min-sdk-version 28 --target-sdk-version "$platform" --version-code 1 --version-name 0.2.0 -o "$out/resources.apk"
javac --release 8 -cp "$android_jar" -d "$out/classes" "$out/SiteLingoBuild.java" \
  "$root/native/android/app/src/main/java/com/sitelingo/app/MeetingActivity.java"
jar cf "$out/classes.jar" -C "$out/classes" .
"$tools/d8" --lib "$android_jar" --min-api 28 --output "$out/dex" "$out/classes.jar"
cp "$out/resources.apk" "$out/unsigned.apk"
zip -j -q "$out/unsigned.apk" "$out/dex/classes.dex"
"$tools/zipalign" -f 4 "$out/unsigned.apk" "$out/aligned.apk"
if [[ ! -f "$out/debug.keystore" ]]; then
  keytool -genkeypair -keystore "$out/debug.keystore" -alias androiddebugkey -storepass android \
    -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=SiteLingo Android Debug'
fi
"$tools/apksigner" sign --ks "$out/debug.keystore" --ks-pass pass:android \
  --out "$root/native-out/SiteLingo-Android-debug.apk" "$out/aligned.apk"
"$tools/apksigner" verify "$root/native-out/SiteLingo-Android-debug.apk"
