#!/bin/sh
set -e

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
MODULE="$ROOT/Module"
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

mkdir -p "$(dirname "$ZIP")"

source_win=$MODULE
zip_win=$ZIP
if command -v cygpath > /dev/null 2>&1; then
    source_win=$(cygpath -w "$MODULE")
    zip_win=$(cygpath -w "$ZIP")
fi

python - "$source_win" "$zip_win" << 'PY'
import os
import sys
import zipfile

try:
    from zopfli import zopfli as _zopfli
except ImportError:
    _zopfli = None
    print(f"! zopfli missing, using zlib level 9; run: {sys.executable} -m pip install zopfli")

if _zopfli:
    class _Zopfli:
        """Feeds zipfile a raw deflate stream made by zopfli; still plain ZIP."""

        def __init__(self):
            self.data = bytearray()

        def compress(self, chunk):
            self.data.extend(chunk)
            return b""

        def flush(self):
            return _zopfli.compress(bytes(self.data), numiterations=5)[2:-4]

    _original = zipfile._get_compressor

    def _get_compressor(compress_type, compresslevel=None):
        if compress_type == zipfile.ZIP_DEFLATED:
            return _Zopfli()
        return _original(compress_type, compresslevel)

    zipfile._get_compressor = _get_compressor

source, output = sys.argv[1], sys.argv[2]
files = []
for base, _, names in os.walk(source):
    for name in names:
        files.append(os.path.join(base, name))
files.sort()

temporary = output + ".tmp"
try:
    with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in files:
            relative = os.path.relpath(path, source).replace(os.sep, "/")
            archive.write(path, relative, compress_type=zipfile.ZIP_DEFLATED)
    os.replace(temporary, output)
except BaseException:
    try:
        os.remove(temporary)
    except OSError:
        pass
    raise
print("Packed " + output)
PY
