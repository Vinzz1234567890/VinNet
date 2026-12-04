#!/system/bin/sh
MODPATH=${MODPATH:-${0%/*}}
TargetDevice="fog"

Die() {
    command -v abort > /dev/null 2>&1 && abort "$1"
    echo "$1" >&2
    exit 1
}

Print() { ui_print "- $*"; }

ReportDevice() {
    Print "Checking Device Compatibility..."
    Print "Brand: $(resetprop ro.product.brand)"
    Print "Model: $(resetprop ro.product.model)"
    Print "Android: $(resetprop ro.build.version.release)"
    Print "Kernel: $(uname -r)"
    Print "Architecture: $(resetprop ro.product.cpu.abi)"
}

ConfigureVendor() {
    Device=$(resetprop ro.product.device 2> /dev/null)
    [ -n "$Device" ] || Die "Unable to read device codename"
    if [ "$Device" = "$TargetDevice" ]; then
        Config="$MODPATH/system/vendor/etc/wifi/WCNSS_qcom_cfg.ini"
        [ -f "$Config" ] && [ -s "$Config" ] || Die "Vendor Wi-Fi configuration is missing or empty"
        Print "Device is $TargetDevice"
    else
        Print "Device isn't $TargetDevice"
        Print "Delete Vendor Configuration"
        rm -rf "$MODPATH/system" || Die "Unable to delete vendor configuration"
        Print "Skip System Mount"
        touch "$MODPATH/skip_mount" || Die "Unable to set skip mount flag"
    fi
}

Overlay=org.VinNet.Toast

InstallOverlay() {
    Apk="$MODPATH/Toast/VinNetToast.apk"
    [ -f "$Apk" ] || Die "Missing Toast/VinNetToast.apk"
    Tmp=/data/local/tmp/VinNetToast.apk
    rm -f "$Tmp"
    cp -f "$Apk" "$Tmp" || Die "Unable to stage the overlay helper"
    chmod 0644 "$Tmp" || Die "Unable to stage the overlay helper"
    Result=$(pm install -r -g "$Tmp" 2>&1)
    case "$Result" in
        *Success*) ;;
        *)
            pm uninstall "$Overlay" > /dev/null 2>&1
            Result=$(pm install -r -g "$Tmp" 2>&1)
            ;;
    esac
    rm -f "$Tmp"
    case "$Result" in
        *Success*) ;;
        *) Die "Unable to install $Overlay: $Result" ;;
    esac
    appops set "$Overlay" SYSTEM_ALERT_WINDOW allow 2> /dev/null
    cmd deviceidle whitelist +"$Overlay" > /dev/null 2>&1
}

ReportDevice
ConfigureVendor

ABI=$(getprop ro.product.cpu.abi 2> /dev/null)
case "$ABI" in
    arm64-v8a*) ABI=arm64-v8a ;;
    armeabi-v7a*) ABI=armeabi-v7a ;;
    *)
        echo "! Unsupported ABI: $ABI"
        exit 1
        ;;
esac

BIN="$MODPATH/Binaries/$ABI/VinNet"
[ -f "$BIN" ] || Die "Missing Binaries/$ABI/VinNet"

chmod 0755 "$MODPATH/service.sh"

Print "Installing Daemon"
Print "Installing Toast"
InstallOverlay
