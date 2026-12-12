#!/bin/sh
set -e

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
MODULE="$ROOT/Module"
STAGE="$ROOT/Build/.Stage"
VERSION=$(sed -n 's/^version=//p' "$MODULE/module.prop")
ZIP=${1:-"$ROOT/Build/VinNet-$VERSION.zip"}

[ -n "$VERSION" ] || {
    echo "! module.prop has no version"
    exit 1
}

for abi in arm64-v8a armeabi-v7a; do
    [ -f "$MODULE/Binaries/$abi/VinNet" ] || {
        echo "! Module/Binaries/$abi/VinNet missing; run Scripts/Daemon.sh"
        exit 1
    }
done

[ -f "$MODULE/Toast/VinNetToast.apk" ] || {
    echo "! Module/Toast/VinNetToast.apk missing; run Scripts/Toast.sh"
    exit 1
}

rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -R "$MODULE/." "$STAGE/"
chmod 0755 "$STAGE/service.sh" "$STAGE"/Binaries/*/VinNet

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

try:
    from zopfli import zopfli as _zopfli
except ImportError:
    _zopfli = None
    print("! zopfli missing, using zlib level 9; run: pip install zopfli")

if _zopfli:
    class _Zopfli:
        """Feeds zipfile a raw deflate stream made by zopfli; still plain ZIP."""

        def __init__(self):
            self.data = bytearray()

        def compress(self, chunk):
            self.data.extend(chunk)
            return b""

        def flush(self):
            # zopfli returns a zlib stream; strip its 2-byte header and adler32.
            return _zopfli.compress(bytes(self.data))[2:-4]

    zipfile._get_compressor = lambda *args: _Zopfli()

stage, output = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for base, _, files in os.walk(stage):
        for name in files:
            path = os.path.join(base, name)
            archive.write(path, os.path.relpath(path, stage))
print("Packed " + output)
PY
