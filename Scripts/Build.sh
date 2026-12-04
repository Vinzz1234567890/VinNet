#!/bin/sh
set -e

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

TARGET_ABI=arm64-v8a sh "$ROOT/Scripts/Daemon.sh"
TARGET_ABI=armeabi-v7a sh "$ROOT/Scripts/Daemon.sh"
sh "$ROOT/Scripts/Toast.sh"
sh "$ROOT/Scripts/Package.sh" "$@"
