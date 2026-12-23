#!/bin/sh
# 받는 화면 앱을 빌드해 ../screen.apk 로 만든다. Gradle이나 Google SDK 없이 우분투 패키지만 쓴다.
#   apt install openjdk-21-jdk-headless aapt apksigner zipalign dalvik-exchange libandroid-23-java
# 서명 키는 저장소에 올리지 않는다. 같은 키로 서명해야 설치된 앱을 업데이트할 수 있다.
#   KEYSTORE=키파일 KEYPASS_FILE=비밀번호파일 ./build.sh
set -eu
cd "$(dirname "$0")"
: "${KEYSTORE:?}" "${KEYPASS_FILE:?}"
JAR=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
OUT=$(mktemp -d); trap 'rm -rf "$OUT"' EXIT
mkdir "$OUT/stubs" "$OUT/classes"
J="-source 8 -target 8 -encoding UTF-8 -Xlint:-options -bootclasspath $JAR"
javac $J -d "$OUT/stubs" $(find stubs -name '*.java')
javac $J -cp "$OUT/stubs" -d "$OUT/classes" $(find src -name '*.java')
dalvik-exchange --dex --min-sdk-version=24 --output="$OUT/classes.dex" "$OUT/classes"
aapt package -f -M AndroidManifest.xml -S res -I "$JAR" -F "$OUT/app.apk"
(cd "$OUT" && aapt add app.apk classes.dex >/dev/null)
zipalign -f 4 "$OUT/app.apk" "$OUT/aligned.apk"
apksigner sign --ks "$KEYSTORE" --ks-pass "file:$KEYPASS_FILE" --out ../screen.apk "$OUT/aligned.apk"
rm -f ../screen.apk.idsig
apksigner verify ../screen.apk
