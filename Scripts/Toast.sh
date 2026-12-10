#!/bin/sh
set -e

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
SDK="${ANDROID_HOME:-${LOCALAPPDATA:-$HOME/AppData/Local}/Android/Sdk}"
BT="${BUILD_TOOLS:-$SDK/build-tools/37.0.0}"
AJ="${ANDROID_JAR:-$SDK/platforms/android-37.2/android.jar}"
KS="${KEYSTORE:-${USERPROFILE:-$HOME}/.android/debug.keystore}"
OUT="$ROOT/Build/Toast"
APK="$ROOT/Module/Toast/VinNetToast.apk"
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
[ -f "$KS" ] || {
    echo "! Missing debug keystore $KS"
    exit 1
}

out_clean=$OUT
if command -v cygpath > /dev/null 2>&1; then
    out_clean=$(cygpath -w "$OUT")
fi
python -c 'import shutil, sys; shutil.rmtree(sys.argv[1], ignore_errors=True)' "$out_clean"
mkdir -p "$OUT/Classes" "$OUT/Dex" "$OUT/Assets" "$OUT/Res/drawable" "$ROOT/Build" "$(dirname "$APK")"
cp "$ROOT/Module/webroot/Assets/VinNetBanner1.webp" "$OUT/Assets/Banner.webp"
python "$ROOT/Scripts/Icon.py" "$ROOT/Module/webroot/Assets/VinNetBanner1.webp" "$OUT/Res/drawable/Icon.webp"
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

javac -source 8 -target 8 -bootclasspath "$AJ" -d "$OUT/Classes" \
    $(find "$ROOT/Toast" -maxdepth 1 -name '*.java')

find "$OUT/Classes" -mindepth 2 -name '*.class' -exec mv {} "$OUT/Classes/" \;
find "$OUT/Classes" -mindepth 1 -depth -type d -empty -delete

"$BT/d8.bat" --min-api 26 --lib "$AJ" --output "$OUT/Dex" \
    $(find "$OUT/Classes" -maxdepth 1 -name '*.class')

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

"$BT/apksigner.bat" sign \
    --ks "$KS" \
    --ks-pass pass:android \
    --key-pass pass:android \
    --ks-key-alias androiddebugkey \
    --out "$APK" \
    "$OUT/Aligned.apk"

idsig=$APK.idsig
if command -v cygpath > /dev/null 2>&1; then
    idsig=$(cygpath -w "$idsig")
fi
python -c 'import os, sys; p = sys.argv[1]; os.path.exists(p) and os.remove(p)' "$idsig"
echo "Built Module/Toast/VinNetToast.apk"
