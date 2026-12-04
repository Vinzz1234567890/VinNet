#!/bin/sh
set -e

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
MODULE="$ROOT/Module"
STAGE="$ROOT/Build/.Stage"
VERSION=$(sed -n 's/^version=//p' "$MODULE/module.prop")
ZIP=${1:-"$ROOT/Build/VinNet-$VERSION.zip"}

[ -n "$VERSION" ] || { echo "! module.prop has no version"; exit 1; }

stage_clean=$STAGE
if command -v cygpath > /dev/null 2>&1; then
    stage_clean=$(cygpath -w "$STAGE")
fi
python -c 'import shutil, sys; shutil.rmtree(sys.argv[1], ignore_errors=True)' "$stage_clean"
mkdir -p "$STAGE"
cp -R "$MODULE/." "$STAGE/"

count=0
for abi in arm64-v8a armeabi-v7a; do
    [ -f "$MODULE/Binaries/$abi/VinNet" ] || {
        echo "! Module/Binaries/$abi/VinNet missing; run Scripts/Daemon.sh"
        exit 1
    }
    chmod 0755 "$STAGE/Binaries/$abi/VinNet"
    count=$((count + 1))
done
[ "$count" -gt 0 ] || { echo "! No daemon binary; run Scripts/Daemon.sh"; exit 1; }

[ -f "$MODULE/Toast/VinNetToast.apk" ] || { echo "! Module/Toast/VinNetToast.apk missing; run Scripts/Toast.sh"; exit 1; }

chmod 0755 "$STAGE/service.sh"

stage_win=$STAGE
zip_win=$ZIP
if command -v cygpath > /dev/null 2>&1; then
    stage_win=$(cygpath -w "$STAGE")
    zip_win=$(cygpath -w "$ZIP")
fi

python - "$stage_win" "$zip_win" <<'PY'
import os
import sys
import zipfile

stage, output = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
    for base, _, files in os.walk(stage):
        for name in files:
            path = os.path.join(base, name)
            archive.write(path, os.path.relpath(path, stage))
print("Packed " + output)
PY
