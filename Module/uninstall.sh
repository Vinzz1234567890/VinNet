#!/system/bin/sh
case $0 in
    */*) Dir=${0%/*} ;;
    *) Dir=. ;;
esac

ABI=$(getprop ro.product.cpu.abi 2> /dev/null)
case "$ABI" in
    arm64*) ABI=arm64-v8a ;;
    arm*) ABI=armeabi-v7a ;;
    *) ABI="" ;;
esac
Bin="$Dir/Binaries/$ABI/VinNet"
[ -f "$Bin" ] || Bin=$(ls "$Dir"/Binaries/*/VinNet 2> /dev/null | head -n 1)
if [ -n "$Bin" ] && [ -f "$Bin" ]; then
    cp -f "$Bin" /data/local/tmp/VinNet-stop && chmod 755 /data/local/tmp/VinNet-stop
fi

sh -c '
Tries=0
while [ "$(getprop sys.boot_completed)" != 1 ] && [ "$Tries" -lt 180 ]; do
    sleep 1
    Tries=$((Tries + 1))
done
[ -x /data/local/tmp/VinNet-stop ] && /data/local/tmp/VinNet-stop stop > /dev/null 2>&1
pm uninstall org.VinNet.Toast > /dev/null 2>&1
rm -rf /data/adb/VinNet /data/local/tmp/VinNetToast.apk /data/local/tmp/VinNet-stop
' > /dev/null 2>&1 &
