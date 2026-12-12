#!/system/bin/sh
case $0 in
    */*) MODDIR=${0%/*} ;;
    *) MODDIR=. ;;
esac

[ -f "$MODDIR/service.sh" ] && sh "$MODDIR/service.sh" stop > /dev/null 2>&1

pm uninstall org.VinNet.Toast > /dev/null 2>&1

rm -rf /data/adb/VinNet /data/local/tmp/VinNetToast.apk

Global=$(settings list global 2> /dev/null)
for Key in network_avoid_bad_wifi ble_scan_always_enabled mobile_data_always_on wifi_scan_throttle_enabled; do
    case "$Global" in
        *"$Key="*) settings delete global "$Key" > /dev/null 2>&1 ;;
    esac
done

exit 0
