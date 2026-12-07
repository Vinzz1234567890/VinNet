#!/system/bin/sh
ModPath=${MODPATH:-${0%/*}}
TargetDevice="fog"

Abort() {
    command -v abort > /dev/null 2>&1 && abort "$1"
    echo "$1" >&2
    exit 1
}

Print() { ui_print "- $*"; }

DeviceIdentity() {
    Print "Checking Device Compatibility..."
    Print "Brand: $(resetprop ro.product.brand)"
    Print "Model: $(resetprop ro.product.model)"
    Print "Android: $(resetprop ro.build.version.release)"
    Print "Kernel: $(uname -r)"
    Print "Architecture: $(resetprop ro.product.cpu.abi)"
}

Architecture=$(getprop ro.product.cpu.abi 2> /dev/null)
case "$Architecture" in
    arm64-v8a*) Architecture=arm64-v8a ;;
    armeabi-v7a*) Architecture=armeabi-v7a ;;
    *) Abort "Unsupported Architecture: ${Architecture:-unknown}" ;;
esac

Binary="$ModPath/Binaries/$Architecture/VinNet"
Toast=org.VinNet.Toast
APK="$ModPath/Toast/VinNetToast.apk"

VerifyZIP() {
    [ -f "$Binary" ] || Abort "Missing Binaries/$Architecture/VinNet"
    [ -f "$ModPath/service.sh" ] || Abort "Missing service.sh"
    [ -f "$APK" ] || Abort "Missing Toast/VinNetToast.apk"
}

LinkVendor() {
    Device=$(resetprop ro.product.device 2> /dev/null)
    [ -n "$Device" ] || Abort "Unable to read device codename"
    if [ "$Device" = "$TargetDevice" ]; then
        Vendor="$ModPath/system/vendor/etc/wifi/WCNSS_qcom_cfg.ini"
        [ -f "$Vendor" ] && [ -s "$Vendor" ] || Abort "Vendor Wi-Fi configuration is missing or empty"
        Print "Device is $TargetDevice, linking vendor configuration"
        return
    fi
    Print "Device isn't $TargetDevice, skipping vendor configuration"
    rm -rf "$ModPath/system" || Abort "Unable to delete vendor configuration"
    touch "$ModPath/skip_mount" || Abort "Unable to set skip_mount flag"
    Print "Skipping system mount"
}

InstallToast() {
    Temporary=/data/local/tmp/VinNetToast.apk
    rm -f "$Temporary"
    cp -f "$APK" "$Temporary" || Abort "Unable to inflating $Toast"
    chmod 0644 "$Temporary" || {
        rm -f "$Temporary"
        Abort "Unable to set permissions on $Toast"
    }
    Result=$(pm install -r -g "$Temporary" 2>&1)
    case "$Result" in
        *Success*) ;;
        *INSTALL_FAILED_UPDATE_INCOMPATIBLE* | *INSTALL_FAILED_VERSION_DOWNGRADE* | *INSTALL_FAILED_ALREADY_EXISTS*)
            pm uninstall "$Toast" > /dev/null 2>&1
            Result=$(pm install -r -g "$Temporary" 2>&1)
            ;;
    esac
    rm -f "$Temporary"
    case "$Result" in
        *Success*) ;;
        *) Abort "Unable to install $Toast: ${Result:-PackageManager returned nothing}" ;;
    esac
    [ -n "$(pm path "$Toast" 2> /dev/null)" ] || Abort "Installed $Toast but PackageManager does not list it"
    appops set "$Toast" SYSTEM_ALERT_WINDOW allow 2> /dev/null
    cmd deviceidle whitelist +"$Toast" > /dev/null 2>&1
}

DeviceIdentity
VerifyZIP
chmod 0755 "$ModPath/service.sh" "$Binary" || Abort "Unable to set permissions on service.sh and $Binary"
LinkVendor

Print "Installing Daemon and Toast"
InstallToast
