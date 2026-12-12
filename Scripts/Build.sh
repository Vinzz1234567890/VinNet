#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
ABIS=${ABIS:-"arm64-v8a armeabi-v7a"}
start=$(date +%s)

for abi in $ABIS; do
    echo ">> Daemon $abi"
    TARGET_ABI=$abi sh "$ROOT/Scripts/Daemon.sh"
done

echo ">> Toast"
sh "$ROOT/Scripts/Toast.sh"

echo ">> Package"
sh "$ROOT/Scripts/Package.sh" "$@"

echo "Done in $(( $(date +%s) - start ))s"
