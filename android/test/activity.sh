#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Offline Robolectric runner. The host supplies the test dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
SDK=${ANDROID_SDK_ROOT:-${ANDROID_HOME:?Set ANDROID_HOME or ANDROID_SDK_ROOT}}
tools="$SDK/build-tools/${BUILD_TOOLS:-34.0.0}"
api="$SDK/platforms/android-35/android.jar"
apk="$PWD/out/MilkCoo-0.6.0-beta.31-public-unsigned.apk"
test -s "$apk" || { echo 'Run build.sh first.' >&2; exit 1; }
work=$(mktemp -d "${TMPDIR:-/tmp}/milkcoo-ui.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/gen" "$work/classes/com/android/tools"
"$tools/aapt2" compile --dir res -o "$work/res.zip"
"$tools/aapt2" link -I "$api" --manifest AndroidManifest.xml --java "$work/gen" \
    -o "$work/table.apk" "$work/res.zip"
printf '%s\n' "android_merged_manifest=$PWD/AndroidManifest.xml" \
    "android_resource_apk=$apk" "android_custom_package=net.tina.milkcoo.publicapp" \
    > "$work/classes/com/android/tools/test_config.properties"
cp="$work/classes:${ROBO_CLASSPATH:?Provide JUnit, Robolectric and dependencies}"
javac --release 11 -encoding UTF-8 -proc:none -cp "$api:$cp" -d "$work/classes" \
    src/*.java "$work/gen/net/tina/milkcoo/publicapp/R.java" test/ActivityTest.java
java -Xmx650m -ea -Dfile.encoding=UTF-8 -Drobolectric.offline=true \
    -Drobolectric.dependency.dir="${ROBO_SDK_DIR:?Provide Robolectric SDK jars}" \
    --add-opens=java.base/java.io=ALL-UNNAMED -cp "$cp" org.junit.runner.JUnitCore \
    net.tina.milkcoo.publicapp.ActivityTest
