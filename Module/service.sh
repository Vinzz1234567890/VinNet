#!/system/bin/sh
ModuleDirectory="${0%/*}"
ABI=$(getprop ro.product.cpu.abi 2> /dev/null)
case "$ABI" in
    arm64*) ABI=arm64-v8a ;;
    arm*) ABI=armeabi-v7a ;;
    *) ABI="" ;;
esac
BIN="$ModuleDirectory/Binaries/$ABI/VinNet"

[ -x "$BIN" ] || {
    printf 'VinNet missing for ABI %s\n' "$ABI" >&2
    exit 1
}

if [ $# -eq 0 ]; then
    exec "$BIN" boot
fi
exec "$BIN" "$@"
