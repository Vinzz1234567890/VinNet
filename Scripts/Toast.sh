#!/bin/sh
set -e

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
SDK="${ANDROID_HOME:-${LOCALAPPDATA:-$HOME/AppData/Local}/Android/Sdk}"
BT="${BUILD_TOOLS:-$SDK/build-tools/37.0.0}"
AJ="${ANDROID_JAR:-$SDK/platforms/android-37.2/android.jar}"
KS="${KEYSTORE:-${USERPROFILE:-$HOME}/.android/debug.keystore}"
OUT="$ROOT/Build/Toast"
APK="$ROOT/Module/Toast/VinNetToast.apk"
if [ -n "$JAVA_HOME" ]; then
    java_home=$JAVA_HOME
    command -v cygpath > /dev/null 2>&1 && java_home=$(cygpath -u "$JAVA_HOME")
    [ -x "$java_home/bin/javac" ] && PATH="$java_home/bin:$PATH"
fi

VERSION=$(sed -n 's/^version=//p' "$ROOT/Module/module.prop")
VERSION_CODE=$(sed -n 's/^versionCode=//p' "$ROOT/Module/module.prop")

[ -n "$VERSION" ] || {
    echo "! Module/module.prop has no version"
    exit 1
}
[ -n "$VERSION_CODE" ] || {
    echo "! Module/module.prop has no versionCode"
    exit 1
}

[ -f "$AJ" ] || {
    echo "! Missing $AJ"
    exit 1
}
for f in "$BT/aapt2.exe" "$BT/zipalign.exe" "$BT/lib/d8.jar" "$BT/lib/apksigner.jar"; do
    [ -f "$f" ] || {
        echo "! Missing $f (check BUILD_TOOLS)"
        exit 1
    }
done
if ! command -v javac > /dev/null 2>&1; then
    for d in "/c/Program Files/Eclipse Adoptium"/jdk-*/bin; do
        if [ -x "$d/javac" ]; then
            PATH="$d:$PATH"
            break
        fi
    done
fi
command -v javac > /dev/null 2>&1 || {
    echo "! javac not found. Install a JDK or set JAVA_HOME."
    exit 1
}
[ -f "$KS" ] || {
    echo "! Missing debug keystore $KS"
    exit 1
}

rm -rf "$OUT"
mkdir -p "$OUT/Dex" "$OUT/Assets" "$OUT/Res/drawable" "$ROOT/Build" "$ROOT/Module/Toast"
cp "$ROOT/Module/webroot/Assets/VinNetBanner2.webp" "$OUT/Assets/Banner.webp"
python "$ROOT/Scripts/Icon.py" "$ROOT/Module/webroot/Assets/VinNetBanner2.webp" "$OUT/Res/drawable/Icon.webp"
"$BT/aapt2.exe" compile --dir "$OUT/Res" -o "$OUT/Resources.zip"

"$BT/aapt2.exe" link \
    -o "$OUT/Base.apk" \
    --manifest "$ROOT/Toast/AndroidManifest.xml" \
    -I "$AJ" \
    -A "$OUT/Assets" \
    -R "$OUT/Resources.zip" \
    --min-sdk-version 30 \
    --target-sdk-version 37 \
    --version-code "$VERSION_CODE" \
    --version-name "$VERSION"

(cd "$ROOT/Toast/Source" && javac -J-XX:TieredStopAtLevel=1 --release 11 -cp "$AJ" -Xlint:all \
    -d "$OUT/Classes" $(find . -name '*.java'))

(cd "$OUT/Classes" && java -Xmx1024M -Xss1m -XX:TieredStopAtLevel=1 -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 \
    --release --lib "$AJ" --output "$OUT/Dex" $(find . -name '*.class'))

python - "$OUT/Base.apk" "$OUT/Dex/classes.dex" "$OUT/Unsigned.apk" << 'PY'
import sys
import zipfile

base, dex, output = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(base) as src, zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as dst:
    for item in src.infolist():
        dst.writestr(item, src.read(item.filename))
    with open(dex, "rb") as handle:
        dst.writestr("classes.dex", handle.read())
PY

"$BT/zipalign.exe" -f 4 "$OUT/Unsigned.apk" "$OUT/Aligned.apk"

java -Xmx1024M -Xss1m -XX:TieredStopAtLevel=1 --enable-native-access=ALL-UNNAMED \
    -jar "$BT/lib/apksigner.jar" sign \
    --ks "$KS" \
    --ks-pass pass:android \
    --key-pass pass:android \
    --ks-key-alias androiddebugkey \
    --out "$APK" \
    "$OUT/Aligned.apk"

rm -f "$APK.idsig"
echo "Built Module/Toast/VinNetToast.apk"
