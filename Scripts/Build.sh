#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
ABIS=${ABIS:-"arm64-v8a armeabi-v7a"}
start=$(date +%s)

stale() {
    out=$1
    shift
    [ -f "$out" ] || return 0
    [ -n "$(find "$@" -newer "$out" -print -quit 2> /dev/null)" ]
}

for abi in $ABIS; do
    out="$ROOT/Module/Binaries/$abi/VinNet"
    if [ -z "${FORCE:-}" ] && ! stale "$out" "$ROOT/Source" "$ROOT/Cargo.toml" "$ROOT/Cargo.lock" "$ROOT/.cargo" "$ROOT/Scripts/Daemon.sh"; then
        echo ">> Daemon $abi (up to date)"
        continue
    fi
    echo ">> Daemon $abi"
    TARGET_ABI=$abi sh "$ROOT/Scripts/Daemon.sh"
done

out="$ROOT/Module/Toast/VinNetToast.apk"
if [ -n "${FORCE:-}" ] || stale "$out" "$ROOT/Toast" "$ROOT/Scripts/Toast.sh" "$ROOT/Scripts/Icon.py" \
    "$ROOT/Module/module.prop" "$ROOT/Module/webroot/Assets/VinNetBanner1.webp"; then
    echo ">> Toast"
    sh "$ROOT/Scripts/Toast.sh"
else
    echo ">> Toast (up to date)"
fi

zip="$ROOT/Build/VinNet-$(sed -n 's/^version=//p' "$ROOT/Module/module.prop").zip"
if [ $# -eq 0 ] && [ -z "${FORCE:-}" ] && ! stale "$zip" "$ROOT/Module" "$ROOT/Scripts/Package.sh" "$ROOT/Scripts/Build.sh"; then
    echo ">> Package (up to date)"
else
    echo ">> Package"
    sh "$ROOT/Scripts/Package.sh" "$@"
fi

echo "Done in $(($(date +%s) - start))s"
