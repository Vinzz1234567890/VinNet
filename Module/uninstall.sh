#!/system/bin/sh
case $0 in
    */*) MODDIR=${0%/*} ;;
    *) MODDIR=. ;;
esac

[ -f "$MODDIR/service.sh" ] && sh "$MODDIR/service.sh" stop > /dev/null 2>&1

pm uninstall org.VinNet.Toast > /dev/null 2>&1
cmd deviceidle whitelist -org.VinNet.Toast > /dev/null 2>&1

rm -rf /data/adb/VinNet

for Key in network_avoid_bad_wifi ble_scan_always_enabled mobile_data_always_on wifi_scan_throttle_enabled; do
    settings delete global "$Key" > /dev/null 2>&1
done

exit 0
