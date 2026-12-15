#!/system/bin/sh
ModPath=${MODPATH:-${0%/*}}
TargetDevice="fog"

Print() { ui_print "- $*"; }

Prop() { resetprop "$1" 2> /dev/null || getprop "$1" 2> /dev/null; }

DeviceIdentity() {
    Print "Checking Device Compatibility..."
    Print "Brand: $(Prop ro.product.brand)"
    Print "Model: $(Prop ro.product.model)"
    Print "Android: $(Prop ro.build.version.release)"
    Print "Kernel: $(uname -r)"
    Print "Architecture: $Architecture"
}

Architecture=$(Prop ro.product.cpu.abi)
case "$Architecture" in
    arm64-v8a*) Architecture=arm64-v8a ;;
    armeabi-v7a*) Architecture=armeabi-v7a ;;
    *) abort "Unsupported Architecture: ${Architecture:-unknown}" ;;
esac

Binary="$ModPath/Binaries/$Architecture/VinNet"
Toast=org.VinNet.Toast
APK="$ModPath/Toast/VinNetToast.apk"

VerifyZIP() {
    [ -s "$Binary" ] || abort "Missing or empty Binaries/$Architecture/VinNet"
    [ -s "$ModPath/service.sh" ] || abort "Missing or empty service.sh"
    [ -s "$APK" ] || abort "Missing or empty Toast/VinNetToast.apk"
}

LinkVendor() {
    Device=$(Prop ro.product.device)
    [ -n "$Device" ] || abort "Unable to read device codename"
    if [ "$Device" = "$TargetDevice" ]; then
        Vendor="$ModPath/system/vendor/etc/wifi/WCNSS_qcom_cfg.ini"
        [ -f "$Vendor" ] && [ -s "$Vendor" ] || abort "Vendor Wi-Fi configuration is missing or empty"
        rm -f "$ModPath/skip_mount"
        Print "Linking vendor configuration"
        return
    fi
    Print "Skipping vendor configuration"
    rm -rf "$ModPath/system" || abort "Unable to delete vendor configuration"
    touch "$ModPath/skip_mount" || abort "Unable to set skip_mount flag"
    Print "Skipping system mount"
}

InstallToast() {
    Temporary=/data/local/tmp/VinNetToast.apk
    cp -f "$APK" "$Temporary" || abort "Unable to inflating $Toast"
    chmod 0644 "$Temporary" || {
        rm -f "$Temporary"
        abort "Unable to set permissions on $Toast"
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
        *) abort "Unable to install $Toast: ${Result:-PackageManager returned nothing}" ;;
    esac
    [ -n "$(pm path "$Toast" 2> /dev/null)" ] || abort "Installed $Toast but PackageManager does not list it"
    appops set "$Toast" SYSTEM_ALERT_WINDOW allow 2> /dev/null \
        || Print "Warning: overlay permission rejected, toast will not show"
    cmd deviceidle whitelist +"$Toast" > /dev/null 2>&1 \
        || Print "Warning: unable to whitelist $Toast from battery optimization"
}

DeviceIdentity
VerifyZIP
chmod 0755 "$ModPath/service.sh" "$Binary" || abort "Unable to set permissions on service.sh and $Binary"
LinkVendor

Print "Installing Daemon and Toast"
InstallToast
