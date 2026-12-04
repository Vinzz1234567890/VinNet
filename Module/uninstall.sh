#!/system/bin/sh
MODDIR=${0%/*}
[ -f "$MODDIR/service.sh" ] && sh "$MODDIR/service.sh" stop > /dev/null 2>&1
pm uninstall org.VinNet.Toast > /dev/null 2>&1
rm -rf /data/adb/VinNet
settings delete global network_avoid_bad_wifi
settings delete global ble_scan_always_enabled
settings delete global mobile_data_always_on
settings delete global wifi_scan_throttle_enabled
