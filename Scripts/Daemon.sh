#!/bin/sh
set -e

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
ABI=${TARGET_ABI:-arm64-v8a}
PLATFORM=${PLATFORM:-30}

case "$ABI" in
    arm64-v8a) TRIPLE=aarch64-linux-android ;;
    armeabi-v7a) TRIPLE=armv7-linux-androideabi ;;
    *)
        echo "! Unsupported ABI: $ABI"
        exit 1
        ;;
esac

command -v cargo > /dev/null 2>&1 || {
    echo "! cargo not found; install rustup first"
    exit 1
}
command -v cargo-ndk > /dev/null 2>&1 || {
    echo "! cargo-ndk not found; run: cargo binstall cargo-ndk"
    exit 1
}

cd "$ROOT"
stamp="Target/.platform-$ABI"
[ -d Target ] || mkdir -p Target
stamp_value=
if [ -f "$stamp" ]; then
    read -r stamp_value < "$stamp"
fi
if [ "$stamp_value" != "$PLATFORM" ]; then
    rm -rf "Target/$TRIPLE"
    printf '%s\n' "$PLATFORM" > "$stamp"
fi

cargo ndk -t "$ABI" --platform "$PLATFORM" build --release
[ -d "Module/Binaries/$ABI" ] || mkdir -p "Module/Binaries/$ABI"
cp "Target/$TRIPLE/release/VinNet" "Module/Binaries/$ABI/VinNet"
echo "Built Module/Binaries/$ABI/VinNet"
