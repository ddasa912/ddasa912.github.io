#!/bin/sh
# 반복 재생 앱을 빌드해 ../loop.apk 로 만든다. Gradle이나 Google SDK 없이 우분투 패키지만 쓴다.
#   apt install openjdk-21-jdk-headless aapt apksigner zipalign dalvik-exchange
# 우분투의 android.jar는 API 23이라 foregroundServiceType을 모른다. 메이븐 중앙 저장소의 안드로이드 14 jar를 받아 쓴다.
#   https://repo1.maven.org/maven2/org/robolectric/android-all/14-robolectric-10818077/android-all-14-robolectric-10818077.jar
#   (sha256 6be2218c6a53fe3c57bc22ebdc723edcb7270a8a6f187545708aa5c0ed813977)
# 서명 키는 저장소에 올리지 않는다. 같은 키로 서명해야 설치된 앱을 업데이트할 수 있다.
#   ANDROID_JAR=받은파일 KEYSTORE=키파일 KEYPASS_FILE=비밀번호파일 ./build.sh
set -eu
cd "$(dirname "$0")"
: "${ANDROID_JAR:?}" "${KEYSTORE:?}" "${KEYPASS_FILE:?}"
JAR=$ANDROID_JAR
OUT=$(mktemp -d); trap 'rm -rf "$OUT"' EXIT
mkdir "$OUT/classes"
J="--release 8 -encoding UTF-8 -Xlint:-options -cp $JAR"
javac $J -d "$OUT/classes" $(find src -name '*.java')
dalvik-exchange --dex --min-sdk-version=24 --output="$OUT/classes.dex" "$OUT/classes"
aapt package -f -M AndroidManifest.xml -S res -I "$JAR" -F "$OUT/app.apk"
(cd "$OUT" && aapt add app.apk classes.dex >/dev/null)
zipalign -f 4 "$OUT/app.apk" "$OUT/aligned.apk"
apksigner sign --ks "$KEYSTORE" --ks-pass "file:$KEYPASS_FILE" --out ../loop.apk "$OUT/aligned.apk"
rm -f ../loop.apk.idsig
apksigner verify ../loop.apk
