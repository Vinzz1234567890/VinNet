#!/bin/sh
set -e

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
[ "$#" -eq 0 ] || {
    echo "Usage: $0" >&2
    exit 1
}
SIGNING_ENV="${VINNET_SIGNING_ENV:-$ROOT/Build/Signing/ToastSigning.env}"

create_keystore() {
    signing_dir="${VINNET_SIGNING_DIR:-$(dirname "$SIGNING_ENV")}"
    ks_path="$signing_dir/VinNetToast.p12"
    env_path="$SIGNING_ENV"
    alias="${KEY_ALIAS:-vinnettoast}"

    if [ -f "$ks_path" ] && [ "${FORCE:-0}" != "1" ]; then
        echo "! Toast keystore already exists: $ks_path" >&2
        echo "  Set FORCE=1 to replace it. Existing installed app must then be reinstalled." >&2
        exit 1
    fi

    if [ -n "$JAVA_HOME" ]; then
        java_home=$JAVA_HOME
        command -v cygpath > /dev/null 2>&1 && java_home=$(cygpath -u "$JAVA_HOME")
        [ -x "$java_home/bin/keytool" ] && PATH="$java_home/bin:$PATH"
    fi
    command -v keytool > /dev/null 2>&1 || {
        echo "! keytool not found. Install a JDK or set JAVA_HOME." >&2
        exit 1
    }

    mkdir -p "$signing_dir"
    umask 077
    pass=$("${PYTHON:-python}" -c 'import secrets; print(secrets.token_urlsafe(24))')

    "${PYTHON:-python}" - "$ks_path" "$env_path" << 'PY'
import os
import sys
for path in sys.argv[1:]:
    if os.path.exists(path):
        os.remove(path)
PY

    keytool -genkeypair \
        -alias "$alias" \
        -keyalg RSA \
        -keysize 2048 \
        -validity 10000 \
        -storetype PKCS12 \
        -keystore "$ks_path" \
        -storepass "$pass" \
        -keypass "$pass" \
        -dname "CN=VinNet Toast Release, OU=VinNet, O=VinNet, C=ID" > /dev/null 2>&1

    cat > "$env_path" << EOF
KEYSTORE='$ks_path'
KEYSTORE_PASSWORD='$pass'
KEY_ALIAS='$alias'
KEY_PASSWORD='$pass'
EOF
    chmod 600 "$ks_path" "$env_path"
    echo "Created $ks_path"
    echo "Created $env_path"
    echo "Do not commit either file. Toast.sh reads the env file automatically."
}

unset KEYSTORE KEYSTORE_PASSWORD KEY_ALIAS KEY_PASSWORD
[ ! -f "$SIGNING_ENV" ] || . "$SIGNING_ENV"

if [ ! -f "$SIGNING_ENV" ]; then
    echo "INFO: no local Toast signing key; creating one now" >&2
    create_keystore
elif [ ! -f "${KEYSTORE:-}" ]; then
    echo "WARN: signing key referenced by $SIGNING_ENV is missing; creating a new local key" >&2
    FORCE=1
    create_keystore
    unset FORCE
fi
. "$SIGNING_ENV"

PY_BIN="${PYTHON:-}"
if [ -z "$PY_BIN" ]; then
    for candidate in python python3 py; do
        if command -v "$candidate" > /dev/null 2>&1 && "$candidate" -c 'import PIL' > /dev/null 2>&1; then
            PY_BIN=$candidate
            break
        fi
    done
fi
[ -n "$PY_BIN" ] || {
    echo "! Python with Pillow is required (set PYTHON to its path)" >&2
    exit 1
}
SDK="${ANDROID_HOME:-${LOCALAPPDATA:-$HOME/AppData/Local}/Android/Sdk}"
BT="${BUILD_TOOLS:-$SDK/build-tools/37.0.0}"
AJ="${ANDROID_JAR:-$SDK/platforms/android-37.2/android.jar}"
KS="${KEYSTORE:-}"
KS_PASS="${KEYSTORE_PASSWORD:-}"
KEY_ALIAS="${KEY_ALIAS:-vinnettoast}"
KEY_PASS="${KEY_PASSWORD:-$KS_PASS}"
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
[ -n "$KS" ] || {
    echo "! KEYSTORE must point to a private VinNet release keystore" >&2
    exit 1
}
[ -f "$KS" ] || {
    echo "! KEYSTORE file not found: $KS" >&2
    exit 1
}
[ -n "$KS_PASS" ] || {
    echo "! KEYSTORE_PASSWORD must be set" >&2
    exit 1
}
[ -n "$KEY_ALIAS" ] || {
    echo "! KEY_ALIAS must be set" >&2
    exit 1
}
ks_for_java=$KS
if command -v cygpath > /dev/null 2>&1; then
    ks_for_java=$(cygpath -w "$KS")
fi
export KEYSTORE_PASSWORD="$KS_PASS" KEY_PASSWORD="$KEY_PASS"

out_clean=$OUT
if command -v cygpath > /dev/null 2>&1; then
    out_clean=$(cygpath -w "$OUT")
fi
"$PY_BIN" -c 'import shutil, sys; shutil.rmtree(sys.argv[1], ignore_errors=True)' "$out_clean"
mkdir -p "$OUT/Dex" "$OUT/Assets" "$OUT/Res/drawable" "$ROOT/Build" "$ROOT/Module/Toast"
cp "$ROOT/Module/webroot/Assets/VinNetBanner2.webp" "$OUT/Assets/Banner.webp"
"$PY_BIN" "$ROOT/Scripts/Icon.py" "$ROOT/Module/webroot/Assets/VinNetBanner2.webp" "$OUT/Res/drawable/Icon.webp"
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

"$PY_BIN" - "$OUT/Base.apk" "$OUT/Dex/classes.dex" "$OUT/Unsigned.apk" << 'PY'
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
    --ks "$ks_for_java" \
    --ks-pass env:KEYSTORE_PASSWORD \
    --key-pass env:KEY_PASSWORD \
    --ks-key-alias "$KEY_ALIAS" \
    --out "$APK" \
    "$OUT/Aligned.apk"

idsig=$APK.idsig
if command -v cygpath > /dev/null 2>&1; then
    idsig=$(cygpath -w "$idsig")
fi
"$PY_BIN" -c 'import os, sys; p = sys.argv[1]; os.path.exists(p) and os.remove(p)' "$idsig"
echo "Built Module/Toast/VinNetToast.apk"
