#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# No downloads, injected credentials, host configuration or signing tasks.
set -euo pipefail
cd "$(dirname "$0")"
SDK=${ANDROID_SDK_ROOT:-${ANDROID_HOME:?Set ANDROID_HOME or ANDROID_SDK_ROOT}}
tools="$SDK/build-tools/${BUILD_TOOLS:-34.0.0}"
api="$SDK/platforms/android-35/android.jar"
out="${1:-out/MilkCoo-0.6.0-beta.31-public-unsigned.apk}"
mkdir -p "$(dirname "$out")"
work=$(mktemp -d "${TMPDIR:-/tmp}/milkcoo-release.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/gen" "$work/classes" "$work/dex"
"$tools/aapt2" compile --dir res -o "$work/res.zip"
"$tools/aapt2" link -I "$api" --manifest AndroidManifest.xml -A assets \
    --java "$work/gen" -o "$work/resources.apk" "$work/res.zip"
javac -encoding UTF-8 --release 11 -g:none -cp "$api" -d "$work/classes" \
    "$work/gen/net/tina/milkcoo/publicapp/R.java" src/*.java
jar --create --file "$work/app.jar" -C "$work/classes" .
"$tools/d8" --release --min-api 28 --lib "$api" --output "$work/dex" "$work/app.jar"
python3 - "$work" <<'PY'
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import sys
build = Path(sys.argv[1])
with ZipFile(build/"resources.apk", "a") as apk:
    apk.writestr(ZipInfo("classes.dex"), (build/"dex/classes.dex").read_bytes(), ZIP_DEFLATED)
PY
"$tools/zipalign" -f 4 "$work/resources.apk" "$out"
"$tools/zipalign" -c 4 "$out"
"$tools/aapt2" dump badging "$out" > "$work/info"
grep -F "package: name='net.tina.milkcoo.publicapp' versionCode='101' versionName='0.6.0-beta.31'" "$work/info"
test "$(grep '^uses-permission' "$work/info")" = "uses-permission: name='android.permission.INTERNET'"
printf 'Unsigned APK: %s\n' "$out"
