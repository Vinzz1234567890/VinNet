# 📜Changelog - VinNet

---

## v1.2.9-Eviy - 2026-12-18 - Latest

<img src="https://raw.githubusercontent.com/Vinzz1234567890/VinNet/Pre-release/Module/webroot/Assets/VinNetBanner3.webp" alt="VinNet 1.2.9 banner" width="100%" />

### ✨Features

- Added TCP Congestion Control selector that lists algorithms supported by the device.
- Added TCP Thin Linear Timeouts to the Multitasking profile.
- Added per-app Gaming Priority to mark outgoing TCP and UDP packets with DSCP EF
- Added Disable Toast to suppress profile-change notifications.
- Added reset action that restores a tweak's captured system baseline.
- Added Indonesian translations for the new settings, tweaks, and reset errors.
- Added monitoring and environment status indicators.
- Added dynamic contributor list.

### 🎨Appearance

- Moved the Priority switch and active-state marker into each app's profile panel.
- Updated the dashboard header, navigation, profile controls, and MiuiX styles.
- Removed the dashboard header description and redundant page metadata descriptions.

### 🎞️Animations

- Added page transitions, pull-to-refresh, and bounce feedback.
- Added dashboard value and tweak-card transitions.
- Added animations for priority state changes and toast notifications.

### ⚙️Logic

- Changed priority handling to mark the foreground Gaming app's TCP and UDP packets, verify DSCP rules, and clear them on profile exit, screen off, or daemon recovery.
- Changed reset handling to restore the captured baseline for the selected tweak or interface, then reread live state.
- Changed Disable Toast to persist and control profile-change notifications.

### 📦Optimizations

- Reused app rows and cached netfilter binary discovery.
- Reduced Banner3 from 35.8 KB to 14.2 KB.
- Reduced the Toast APK from 57.9 KB to 41.5 KB.

### 🔧Bug fixes

- Fixed failed resets to preserve the previous selection and report the error.
- Fixed tweak selectors and device-default state synchronization.
- Fixed monitoring to handle delayed initial data and show current status.
- Fixed toast notifications to update in sequence instead of stacking.

---

## v1.2.8-Griad - 2026-11-27

<img src="https://raw.githubusercontent.com/Vinzz1234567890/VinNet/Pre-release/Module/webroot/Assets/VinNetBanner2.webp" alt="VinNet 1.2.8 banner" width="100%" />

> [!WARNING]
> Clean install is required.

### ✨Added

- Profiles page. Fifth navigation destination.
- Per-application profiles. Options are None, Gaming, and Multitasking.
- Application list with search.
- User and System app filters.
- App rows with icons from the manager bridge.
- App list fallback to `pm list packages`.
- Chunked app rendering. List cache lasts 60 seconds.
- Transient packages are not profile targets. They show Unsupported.
- Language setting. English and Indonesian.
- Indonesian translation. 84 strings.
- Device language auto-detection. Saved choice wins.
- Native daemon binaries. arm64-v8a (542 KB) and armeabi-v7a (397 KB).
- `VinNetToast.apk` (58 KB). Overlay toast app for profile changes.
- Profile toast lasts 3 seconds.
- Duplicate profile toasts refresh. They do not stack.
- Foreground detection from logcat events.
- Current app resolution from `dumpsys` fallback.
- Three-second settle delay before profile commits.
- Profile engine runs in the daemon. The Web UI only assigns profiles.
- Loss percentage. Calculated over the last 20 ping samples.
- `Baseline.state`. Records the first prior value per tweak.
- `Runtime.state`. Records applied profile tweaks. Enables recovery and revert.
- Daemon restarts after a panic.
- Process status dot on the Dashboard overlay.
- `Optimize NetDev` backlog select. Values are 1000, 2000, 4000, 8000, and 10000.
- `Optimize NetDev` budget select. Values are 300+2000, 600+4000, and 1200+8000.
- New CLI subcommands. `boot-state`, `profile`, `language`, and `save`.
- `LICENSE` included in the module zip. SVG symbols added for Profiles, Theme, and Language.

### 🔄️Changed

- Module version to 1.2.8-Griad. Version code to 20261127.
- `update.json` bumped to match.
- Web UI icon and banner switched to Banner2. Banner2 asset replaced. Web assets moved to `Assets/`.
- `service.sh` is now an ABI wrapper. It executes the native binary.
- No-argument `service.sh` runs the binary `boot` command.
- Tweak changes save intent. The daemon applies them only while the matching profile is active.
- Per-interface QDISC still applies immediately.
- Profile tweaks revert on app exit and screen off.
- Profile applies verify live state. Reverts verify restored state.
- Preferences stored in `Preference.json`.
- Dashboard files consolidated into `Data.json`.
- PID stored in `Daemon.pid`.
- Monitor pings `1.1.1.1` only.
- Web UI loads boot state in one `boot-state` call.
- Root shell calls run through one serial queue.
- Log flush runs every 2 seconds. Max 40 lines per flush. Failed flush keeps last 80 lines.
- Banners 2 to 5 load lazy and staggered.
- Installer falls back to `getprop` when `resetprop` fails.
- Installer verifies the daemon binary, `service.sh`, and toast APK.
- Installer aborts on unsupported ABI.
- Installer installs the toast APK via `pm`.
- Installer requests overlay permission and attempts battery whitelist. Failures warn instead of aborting.
- Uninstall waits for boot completion. It stops the daemon and uninstalls the toast package.
- WCNSS enables 5 GHz channel bonding. VHT width and MCS set to 2.

### 🔧Fixed

- Root calls could hang forever. They now time out after 20 seconds.
- Timed-out root callbacks leaked. They are retired. Late callbacks cannot settle twice.
- Uninstall cleanup could race the running daemon. It now waits, stops the daemon, and reverts applied tweaks.
- First monitor read could run before the daemon wrote data. Sampling retries five times.

### 🔥Deleted

- Persistent Tweaks setting and Settings card.
- `persistent` and `restore` CLI subcommands.
- Reset warnings on tweak cards.
- Direct settings commands in the Web UI.
- Hardcoded Settings select items in `index.html`.
- Global settings cleanup in `uninstall.sh`.
- Single-toggle `Optimize NetDev`.
- Persistent and Chevron SVG symbols.

---

## v1.2.7-Gusgam - 2026-11-20

### ✨Added
- Theme setting. Options: Material and MiuiX. Default is Material.
- `theme` CLI subcommand. Reads and saves the choice in `Tweaks.json`.
- Theme cached in `localStorage`. Applied before first paint.
- MUI insets and colors stylesheets.
- Light and dark color schemes. `color-scheme: light dark`.
- MiuiX palette. Custom radii, shadows, and component styles.
- Host-derived Material tokens. Fallback colors included.
- Export Log button in Settings.
- `export_log` CLI subcommand. Shares the log via Android SEND intent.
- Export Log SVG symbol.
- Daemon CLI subcommands. `status` and `start`.
- `IsDaemon()` and `RecordedPID()` helpers.
- `StartDaemon()` with `setsid`. HUP trap fallback.
- `.start.lock` for on-demand starts.
- OOM score adjustment for the daemon. -1000, or 0 as fallback.
- `ApplyLeaf()` helper. Retries bare `cake`.
- Font size and loader tokens.

### 🔄️Changed
- Module version to 1.2.7-Gusgam. Version code to 20261120.
- `update.json` bumped. URLs now use the Release branch.
- Log path moved to `/data/adb/VinNet/VinNet.log`.
- Web UI icon and banner switched to Banner1.
- Banner1 asset replaced.
- README banner and ADB pull path updated.
- `ProbeQDISC` probes plain qdisc names.
- Web UI reads the PID from `sh service.sh status`.
- Web UI checks the daemon at load. Missing daemon starts on demand.
- PID refreshes on the Dashboard tick.
- `LogLevel Off` disables Export Log.
- Theme and export controls disable without the root bridge.
- Header height is 82px.
- Loading ring uses variables.
- Color tokens map to host variables.

### 🔧Fixed
- Tuned `cake` specs could fail on strict kernels. Bare `cake` is used as fallback.
- QDISC probe could reject supported disciplines. It no longer uses tuned specs.
- Stale `ProcessID.json` could point to a dead process. PIDs are checked against `/proc`.
- `status` clears an invalid PID file.
- The daemon could die with its parent session. It now detaches.
- Duplicate service instances could run at boot. Recorded PIDs block them.
- Update URLs used the nonexistent `main` branch.
- The log stayed outside Core after uninstall. It is now removed with Core.

### 🔥Deleted
- Log deletion line in `uninstall.sh`.
- Direct `ProcessID.json` read in the Web UI.
- `LoadingScreenAnimation::before` rule.
- Static `theme-color` value `#1C1B1F`.

---

## v1.2.6-Grega - 2026-11-11

### ✨Added
- Fifth banner image. `VinNetBanner5.webp`.
- `Optimize NetDev` tweak. Raises the netdev backlog and NAPI budget. Saves original values for OFF.
- `TCP Slow Start After Idle` tweak. Writes `net.ipv4.tcp_slow_start_after_idle`.
- Both new tweaks warn about reboot reset.
- Log Level setting in Settings. Options: Off, Error, Info, Debug.
- Log Buffer setting in Settings. Options: 2k, 8k, 32k, 128k, 512k.
- Service CLI subcommands. `log_level`, `log_buffer`, `log`, `uplink`.
- Uplink measurement before applying `cake`. Two 2 MB uploads to Cloudflare. Result saved as Mbps.
- A failed uplink measurement shows a toast. The tweak still applies.
- `cake` uses the measured uplink for bandwidth.
- `TxQueueLen()` helper. Reads `tx_queue_len` from sysfs.
- Tweak categories. Gaming and Multitasking.
- Four new SVG symbols. Two for tweaks, two for log settings.
- Debug logs for applies, checks, probes, restores, monitor, and command timings.
- Upward dropdown opening when space below is tight.
- Cleanup of temp files from dead service processes.

### 🔄️Changed
- Module version to 1.2.6-Grega. Version code to 20261111.
- `update.json` bumped to match.
- Web UI icon and module banner switched to Banner5.
- Log writer rewritten. The service handles all file writes.
- Web UI batches log entries. Flush every second.
- Logs filtered by level in the service and the Web UI.
- Default log level is Error. Default buffer is 32k.
- `Off` clears the log and its temp files.
- Level changes re-filter the existing log.
- Configurable log trimming replaces the fixed 128 KiB truncation. Runs at boot and while the Web UI is active.
- Deduplication keeps the newest entry per tag and message.
- Diagnostics follow the log level. Debug adds binary paths, dmesg, and Wi-Fi dumps.
- Missing binaries log an Error even at the default level.
- Monitor cache failures log at Debug.
- QDISC specs now carry tuned parameters.
- `fq_codel` uses limit 1024 and quantum 314.
- `cake` uses besteffort plus measured bandwidth when available.
- `fq` uses limit 1000 and flow_limit 50.
- `sfq` uses divisor 4096 and headdrop.
- `pie` uses bytemode.
- `fq_pie` uses limit 1024 and quantum 314b.
- `hhf` uses admit_bytes 32768 and non_hh_weight 4.
- `sfb` sets its limit to one fifth of `tx_queue_len`. It omits the limit when sysfs is unreadable.
- `pfifo_fast` and `codel` keep plain names.
- Specs resolve per interface before each apply.
- `ProbeQDISC` logs accepted and rejected disciplines at Debug.
- Boot restore covers the two new sysctl tweaks.
- Boot restore logs skipped state and each successful apply.
- Check-time restore logs its decisions at Debug.
- Link rows use chip styling. Chevrons removed.
- Banner carousel has five images. Cycle is 26.5 seconds.
- Header height is 78px. Title is 28px.
- Navigation labels are 13px and semibold.
- Form controls inherit the UI font.
- Switch track animates position and size.
- Header updates cancel the previous timer.
- Tweak checks match whole tokens, not substrings.
- Failed select applies mark the select for live refresh.
- `persistent` CLI rejects invalid values.
- `uninstall.sh` drops exit-status aggregation. It also removes log temp files.

### 🔧Fixed
- Vendor status on `fog` could never report Mounted. It now checks only the shipped WCNSS config.
- Header text could flicker during fast page changes.
- Select menus could open off-screen near the bottom navigation.
- Tweak checks could misread `0` inside values like `10`.
- Direct Web UI log writes could conflict with service writes.

### 🔥Deleted
- `LogFile` constant and direct Web UI log writes.
- `FlushDiagnose()` helper.
- `LogRotate` startup entry.
- `.ir-link` and `.ir-chevron` styles.
- Chevron icon on information-page links.
- Navigation bottom gradient.
- `:is()` selector groups in CSS.

---

## v1.2.5-Iris - 2026-11-02

### ✨Added
- `tc` binary resolution (`ResolveTC`) at service start and re-resolved in the monitor loop: prefers `command -v tc`, then probes `/sbin/tc`, `/product/bin/tc`, `/system_ext/bin/tc`, `/system/bin/tc`, `/system/xbin/tc`, `/odm/bin/tc`, and `/vendor/bin/tc`, requiring a working `tc -V`; every QDISC path now invokes the resolved binary
- Deferred boot-time restoration: when no usable `tc` exists at boot, `RestoreTweaks` is postponed and retried from the service loop until `tc` becomes available, instead of failing silently
- Per-queue QDISC application (`ApplyInterface`): leaf disciplines are now installed on each child qdisc handle when the interface has addressable children or an unparseable/lossy parent; `mq` roots without children are rebuilt first to re-create per-queue children; unreadable structures and unaddressable queues are logged and treated as failures; per-handle failures are logged individually
- `EgressLines` parser for `tc qdisc show` classifying qdiscs as root, child, or lossy/unparseable parents, skipping `clsact`/`ingress` and `ffff:` entries
- `QDISCLeaf` helper enumerating the supported leaf disciplines
- `mkdir`-based locking for service log writes (`$LogPath.lock`) and for QDISC application (`$Core/.qdisc.lock`), with stale-lock recovery after a 10-second wait
- Web UI boot watchdog: an inline script reveals the interface and hides the loading screen after 8 seconds when data loading stalls; `VinNet.js` logs `watchdog: data still pending after 8s` and reveals the UI anyway
- Web UI accessibility suite: keyboard activation of the bottom navigation (Enter/Space), `role="button"` and `tabindex="0"` on navigation items, `aria-current="page"` on the active item, `:focus-visible` outlines, `role="status"` and `aria-live="polite"` on the snackbar, `aria-hidden="true"` on decorative icons, `aria-haspopup="listbox"` and `aria-expanded` on the select field, `aria-label` on tweak switches, semantic `<h1>` header title, and a `noscript` message on the loading screen
- Optimistic QDISC select updates: interface state updates immediately on apply, reverts to the previous per-interface mapping on failure, and the open menu re-syncs after display updates; the live per-interface state is re-read every 5 seconds through the live ticker (`SelectDirty`/`RefreshSelect`)
- `TweakSelectStatic` display state for the QDISC dropdown when no option besides the current value remains; the chevron is hidden and the field becomes non-interactive
- `Unsupported` verdict for the Vendor status on non-`fog` devices
- Preconnect hint for `avatars.githubusercontent.com` (GitHub avatar) in the Web UI head

### 🔄️Changed
- QDISC options from 24 to 10: `prio`, `pfifo`, `bfifo`, `tbf`, `red`, `htb`, `netem`, `drr`, `choke`, `qfq`, `cbq`, `hfsc`, `ets`, and `mqprio` removed; `pfifo_fast`, `fq_codel`, `cake`, `fq`, `sfq`, `codel`, `pie`, `fq_pie`, `hhf`, and `sfb` remain; the service specifications, the `lo` probe list, and the Web UI option list all use the same reduced set
- QDISC interface eligibility: `seth_lte*`, `sipa*`, `enp*`, `ens*`, `eno*`, and exact `gprs` added to the eligible list; CLAT/464XLAT (`v4-*`, `v6-*`, `clat*`, `464*`) and Wi-Fi Aware/NAN (`aware*`, `nan*`, `ccmni-lan*`, `ccmni_lan*`) prefixes are now excluded; virtual/tunnel/VPN interfaces (`bridge*`, `vxlan*`, `geneve*`, `gre*`, `gretap*`, `erspan*`, `ipsec*`, `xfrm*`, `wg*`) are excluded
- `ApplyQDISC` now reports unsupported values and missing eligible interfaces through `ApplyFail`, tracks per-interface changes, and only reports success when at least one interface changed
- `ListQDISC` probes interfaces in parallel, reports `custom` when child disciplines differ, `none` when no usable line parses, `unknown` when `tc` fails, and `- -` only when no eligible interface exists
- QDISC `lo` probing uses the resolved `tc` binary and only offers disciplines the kernel accepted; an empty probe result disables the QDISC tweak instead of offering every option
- Tweak application is persist-then-apply across the board: Wi-Fi Force Low Latency Mode and QDISC now skip the apply entirely with a `TweakSave` log when the desired state cannot be persisted (previously they applied anyway); QDISC apply is detached to a background process and serialized through `$Core/.qdisc.lock`; `SAVE_FAILED` log entries now include the desired value and target interface
- Verification failures for settings-based tweaks (IP Reach Disconnect) now log `VerifyFail` with the reason and return non-zero, instead of returning silently
- Web UI apply command selection is keyed off `Tweak.ONCommand` instead of the presence of a warning text
- Persistent setting reads are unified behind a cached `ReadPersistent()`; the Settings toggle shares the cache, a successful toggle updates it and refreshes tweak warnings immediately, and warnings for reset-prone tweaks are hidden while Persistent Tweaks is enabled; the Settings toggle stays enabled after a read failure and shows only the indeterminate state
- Web UI environment and metadata loading no longer execute `resetprop`/`uname` and no longer parse `module.prop`; Brand, Model, Android, Kernel, Architecture, Root, and the metadata rows render solely from `Environment.json`/`Metadata.json` with `—` placeholders
- `Monitor.json` is accepted only when it carries a `Timestamp` aged between 0 and 30 seconds and a usable Latency value; older or missing data shows `—` and logs once per unusable streak
- Boot-time restore logging now includes the desired value; check-time and boot-time restore skip interfaces whose current discipline reads `none` or `unknown`
- Tweak queue and persistent toggle promise chains now terminate with a no-op catch, avoiding unhandled promise rejections
- `uninstall.sh` tracks each removal command's failure and exits non-zero when any fail
- Non-`fog` installs now delete the whole bundled `system` tree and create a `skip_mount` flag with a `Skip System Mount` notice; the `fog` vendor Wi-Fi configuration must now exist and be non-empty (`-f` and `-s`), with an updated missing-or-empty abort message
- Log writes use `$LogPath.lock` with a random-suffixed temp file; boot-time log truncation and write probes run in subshells so redirection failures are quiet; `Cleanup` also removes stale `$LogPath.tmp.*`
- Loading screen text is now `Loading…`; header title is an `<h1>`; banner images are decorative (`alt=""`); chip avatar failure hides the avatar instead of removing it; `ProcessID` shows `—` when unavailable instead of probing with `pgrep`
- Web UI window error handler now listens in the capture phase so resource errors (images, scripts) are recorded
- Snackbar wraps to multiple lines within the viewport instead of a single nowrap line; index row values wrap with `overflow-wrap: anywhere`
- Loading screen removal now uses a 400 ms fallback timeout in addition to `transitionend`

### 📈Improved
- QDISC safety and compatibility on multi-queue and hierarchical layouts: leaf disciplines are installed under existing parents instead of replacing the root, preserving parent qdiscs and filters
- Log integrity under concurrent service and Web UI writers through mkdir-based mutual exclusion
- Tweak application reliability: the desired state is persisted before applying, and the apply is skipped with an explanatory log when persistence fails; verification failures surface explicit reasons instead of silent ambiguity
- Web UI availability: the 8-second watchdog guarantees a visible interface even when instrumentation stalls; the QDISC select reflects live per-interface state within one 5-second tick after an apply
- Dashboard freshness: stale network statistics are never presented as current
- Install safety on non-target devices: the module mounts nothing (`skip_mount`) instead of shipping a partial vendor overlay that could shadow stock configuration
- Web UI accessibility and narrow-screen rendering across notched and small devices
- Uninstall diagnosability: a failing removal command is now reflected in the exit code

### 🔧Fixed
- `Write()` returned success when persisting runtime state failed because of a missing trailing `return 1`; callers now see the failure
- Hierarchical/multi-queue qdisc setups could be destroyed by a root `tc qdisc replace`; leaf disciplines are now applied per child handle, with an `mq` rebuild fallback and per-handle error logging
- QDISC apply could interleave between boot restore and the Web UI (or two applies), racing `tc` invocations; applications are now serialized through `$Core/.qdisc.lock`
- A failed `lo` probe offered every QDISC option, enabling selection of disciplines the kernel does not support; an empty probe result now marks the QDISC tweak as unsupported
- QDISC was offered on devices with no eligible interface and failed only at apply time; it is now marked unsupported at render time with a log entry
- The QDISC `All` summary could flip to `Custom` because of interfaces with no live value; valueless entries are excluded from the comparison
- Kernel-reported disciplines not present in the option list (e.g., `custom`) were dropped when parsing `check` output, leaving interfaces untracked; they are now retained
- IP Reach Disconnect failures were silent (exit code and `Command execution failed` output unchecked); they are now logged and reported
- Boot-time restore could run before `tc` was usable and silently do nothing; it is now deferred and retried, and failures are logged with the desired value
- Check-time restore re-applied tweaks on interfaces whose qdisc reads `none`/`unknown`; those are now skipped
- Check-time restore outcomes were silent when the live state still differed after a re-apply; the mismatch is now logged as `system still reports …`
- Web UI window `error` handler missed resource load failures (non-bubbling); it now captures in the capture phase
- Stale `Monitor.json` from an earlier session was presented as live network statistics; entries older than 30 seconds are now ignored and shown as `—`
- `.TweakChips` ignored its `hidden` attribute because its `display: flex` rule took precedence; the `[hidden]` rule now wins
- The first banner could stay invisible until the crossfade animation started; it now starts at full opacity
- FlushDiagnose's `.Diagnose.tmp` filter used GNU-only `\s` in `grep -E`; replaced with POSIX character classes
- Invalid raw `&` in the `NetworkAvoidBadWi-Fi&MobileDataAlwaysON` symbol id is now escaped as `&amp;`

### 🔥Deleted
- Vertical bounce (overscroll boundary resistance): `SetupVerticalBounce`, `BounceResistance`, `VerticalBouncing`, `.Page.VerticalDragging`, `.Page.Bouncing`, and the `--bounce-y` transform component
- QDISC disciplines `prio`, `pfifo`, `bfifo`, `tbf`, `red`, `htb`, `netem`, `drr`, `choke`, `qfq`, `cbq`, `hfsc`, `ets`, and `mqprio` (service specifications, `lo` probe list, and Web UI options)
- Bundled `wpa_supplicant.conf` and `wpa_supplicant_overlay.conf` vendor Wi-Fi configurations; only `WCNSS_qcom_cfg.ini` remains
- Web UI `DetectRoot`/`RootCommand` root detection and the `ParseKV` helper; root is read from `Environment.json` only
- Web UI `resetprop`/`uname` command fallbacks for the Brand, Model, Android, Kernel, and Architecture rows
- Web UI direct ping fallback in `FetchMonitor`; network values come exclusively from `Monitor.json`
- Web UI `pgrep` fallback for the ProcessID row; `—` is shown when `ProcessID.json` is unavailable
- `module.prop` parsing fallback in `LoadMetadata`; `—` placeholders are shown when metadata is unavailable
- Non-KernelSU `MOCK` command responses in the Web UI (commands now resolve to empty output instead)

---

## v1.2.4-Gyze - 2026-10-25

### ✨Added
- Settings page with a Persistent Tweaks toggle and a new navigation destination
- `Tweaks.json` reintroduced as the service-owned store for the `Persistent` setting and desired values of `IP Reach Disconnect`, `Wi-Fi Force Low Latency Mode`, `QDISC:all`, and per-interface `QDISC:*` entries, with `QDISC:all` replacing per-interface entries; Persistent Tweaks is off by default
- Boot-time and check-time restoration for those reset-prone tweaks when Persistent Tweaks is enabled
- `service.sh` CLI subcommands for `persistent`, `apply`, `check`, `probe-qdisc`, and `restore`, with the Web UI delegating to the first four
- QDISC options expanded from 19 to 24 with `qfq`, `cbq`, `hfsc`, `ets`, and `mqprio`
- New `VinNetBanner4.webp` asset and module `banner` metadata
- Safe-area support for notched devices through `viewport-fit=cover` and top/bottom insets in the header, navigation, and snackbar
- Constrained vertical page bounce with boundary resistance and exclusion for QDISC menu touches
- Ethernet interface icon for `eth*` and `en*` chips
- Persistent Tweaks toggle that becomes indeterminate and disabled when the root bridge or saved setting is unavailable, and reverts when saving the setting fails
- Specific "Applied, but unable to save state" feedback when a tweak applies but its desired value cannot be persisted

### 🔄️Changed
- Module version from `1.2.3-Gatom` to `1.2.4-Gyze`
- Module version code from `20261024` to `20261025`
- Web UI icon from `VinNetBanner3.webp` to `VinNetBanner4.webp`
- Tweak apply and check routing for reset-prone tweaks through `service.sh`; settings-based tweaks remain direct
- QDISC specifications centralized in `service.sh`; `fq_codel`, `pfifo`, and `bfifo` now use plain names without the previous `quantum`/`limit` parameters
- QDISC probing, application, and status listing moved from the Web UI to `service.sh`
- QDISC eligible interfaces expanded to `ppp*`, `wwan*`, `v4-rmnet*`, `v6-rmnet*`, `clat*`, `eth*`, and `en*`, with `bond*`, `p2p*`, `r_rmnet*`, `ap*`, `ncm*`, `rndis*`, `usb*`, `swlan*`, and related virtual/hotspot names excluded
- Wi-Fi Force Low Latency apply now saves the desired state first and runs the apply loop in a detached background process
- Service boot wait moved after the CLI dispatch so commands can run before Android finishes booting
- Web UI navigation expanded from three to four pages; Tweaks uses a new icon and Settings uses the previous gear
- Banner carousel changed from three to four images with a 21.2-second cycle and rebalanced delays
- Other internal refactoring and cleanup

### 📈Improved
- Persistent Tweaks reliability by storing desired values only and restoring only the reset-prone tweaks the user opted into
- Wi-Fi Force Low Latency reliability through mode cleanup, fallback handling, and completed-dump-aware live detection
- QDISC coverage across cellular, PPP, WWAN, CLAT, and Ethernet interface layouts
- Web UI responsiveness by detaching the low-latency apply loop from the synchronous root call
- Installer diagnostics with explicit abort reasons instead of silent failures
- Web UI use on notched devices through safe-area-aware layout and snackbar placement
- Maintainability by moving tweak apply, check, and probe logic into the shared service CLI

### 🔧Fixed
- Wi-Fi Force Low Latency Mode could fail when a previous mode state was still active; apply now disables the target mode before enabling it and falls back to hi-perf
- Wi-Fi Force Low Latency live detection could select the wrong `ClientModeImpl` dump; it now requires a completed, non-quit dump
- Unknown root displayed as literal `Unknown` and unselected QDISC as `-`; both now use `—`
- Installer could proceed with an unreadable device codename, a missing `fog` vendor config, or failed vendor cleanup; it now aborts with a specific message

### 🔥Deleted
- Web UI `TuneNet` helper
- Inline Web UI apply and check commands for `IP Reach Disconnect`, `QDISC`, and `Wi-Fi Force Low Latency Mode`
- QDISC `Spec` fields from Web UI options
- `LATESTARTSERVICE=true` from `customize.sh`
- USB interface classification from the Web UI

---

## v1.2.3-Gatom - 2026-10-24

### 🔄️Changed
- Module version from `1.2.2-Fless` to `1.2.3-Gatom`
- Module version code from `20261011` to `20261024`
- Web UI icon from `VinNetBanner1.webp` to `VinNetBanner3.webp`
- Service and Web UI logging from append-only writes and in-memory dedupe to removing a previous matching entry and rewriting the log atomically through a temporary file
- Active monitor sampling and Web UI refresh interval from 4 seconds to 5 seconds; the idle service interval remains 5 seconds
- Device identity reads in `Diagnose` and `Environment` from repeated `resetprop`/`uname` calls to cached values
- Diagnostic flushing in the service loop to run only when `.Diagnose.tmp` exists
- Web UI hidden SVG sprite and templates moved after the visible app shell
- Other internal formatting and declaration cleanup

### 📈Improved
- Routine overhead through cached device identity values, conditional diagnostic flushes, and a 5-second sampling cadence
- Web UI rendering through a leaner stylesheet and a shorter initial markup path
- Code maintainability through removal of the unused command wrapper and consolidation of declarations and conditionals

### 🔧Fixed
- Identical service and Web UI log entries could accumulate across service restarts and Web UI reloads; both writers now replace matching `Tag: Message` lines with one shared rule
- Multi-line log messages could break the one-entry-per-line format; service messages now collapse to spaces and Web UI messages to ` | `

### 🔥Deleted
- Service `LastLog` variable and its consecutive-duplicate guard
- Web UI `LogSeen` in-memory deduplication set
- `Command` helper and function-based tweak command support
- `resetprop` deletion commands for `ro.boot.wificountrycode` and `persist.sys.radio.force_lte_ca` from `uninstall.sh`, so legacy properties from those removed tweaks are no longer cleared on uninstall
- Header bottom gradient pseudo-element
- Navigation top gradient pseudo-element
- Remaining `will-change` declarations on navigation icons, switch thumbs, and snackbar
- `-webkit-overflow-scrolling: touch` from the QDISC menu

---

## v1.2.2-Fless - 2026-10-11

### ✨Added
- QDISC queue-discipline selector with 19 options, replacing the previous `fq_codel`/`pfifo_fast` toggle: `pfifo_fast`, `fq_codel`, `cake`, `fq`, `sfq`, `codel`, `pie`, `fq_pie`, `prio`, `pfifo`, `bfifo`, `tbf`, `red`, `htb`, `netem`, `drr`, `hhf`, `sfb`, and `choke`
- QDISC interface chips for `All` and each detected interface with a recognized qdisc, using Wi-Fi, cellular, USB, Ethernet, and generic icons
- Per-interface QDISC state tracking with a `Custom` label when selected interfaces use different disciplines
- Runtime qdisc probing on `lo` that offers kernel-accepted disciplines when probing succeeds; `pfifo_fast` is always kept and the probe removes its test qdisc
- `Not supported` warning and disabled controls for tweaks whose live check fails or returns no output
- Indeterminate switch state for tweaks whose live state cannot be read
- QDISC dropdown with opening animation, hidden current selection, internal scrolling, and outside-click closing
- Session user-agent logging plus global handlers for uncaught errors and unhandled promise rejections in the Web UI
- Wi-Fi state lines from `dumpsys wifi` in the diagnostic log
- Device brand/model, Android version, kernel version, module version, and resolved tool paths in the diagnostic log

### 🔄️Changed
- Module version from `1.2.1-JioGraze` to `1.2.2-Fless`
- Module version code from `20260930` to `20261011`
- QDISC status check from a global `fq_codel` count to root/parent qdisc detection for each up, whitelisted interface
- QDISC application from scanning every `/sys/class/net` entry with a deny pattern to explicit detected interfaces or one selected interface
- `Network Avoid Bad Wi-Fi` and `Mobile Data Always ON` from separate tweaks into one combined tweak with shared commands and check
- Tweak state rendering from live checks plus saved `Tweaks.json` fallback to live checks only
- Service logging from rewriting the log to remove previous same-tag entries to append-only writes
- Service log timestamps from time-only to full `YYYY-MM-DD HH:MM:SS`
- Service log writes to ignore empty messages and unwritable log directories
- Web UI logging from last-content-per-tag caching to a seen tag-and-content set, with plain-string support, empty-data skipping, retry after failed writes, and direct appends instead of temporary-file rewrites
- Web UI routine success dumps for environment, metadata, process ID, monitor, tweaks, and individual checks removed; those paths now log only failures
- Ping sampling from four hosts to `1.1.1.1` and `1.0.0.1`
- Diagnostic block timestamps from one `date` call per line to one timestamp shared by the whole block
- `WebUIActive()` to receive the current timestamp instead of invoking `date` again
- Service cleanup to remove `.Diagnose.tmp` on exit
- Uninstall `resetprop` deletion from `--delete` to `-d`, while still removing properties left by the former Wi-Fi Country Code and Force LTE CA tweaks
- Web UI initialization into `InitLayout()`, `SetupEventListeners()`, `Load()`, and a single `Boot()` entry point
- Page gestures into `SetupGestureListeners()` with dropdown-aware pointer and touch handling
- CSS primary tint variables from `color-mix()` to explicit `rgb()` alpha values
- Animation compositing hints on navigation icons and switch thumbs narrowed to `transform`
- Banner crossfade animation to start only after `#WebUI.Ready`
- Card containment from `layout style` to `style`
- Head loading order: stylesheet before preloads, no Banner 2/3 preloads or GitHub avatar preconnect, and low fetch priority for the avatar image
- Metadata, JSON parse, image decode, command, and link failures now produce log entries instead of being silent or toast-only

### 📈Improved
- QDISC compatibility and accuracy across devices with different interface layouts and kernel qdisc support
- Tweak status accuracy and safety on devices where a live check is unavailable
- Log reliability and diagnostic value across the service and Web UI
- Web UI responsiveness through narrower compositing hints and delayed banner animation
- Web UI gesture handling around the new dropdown controls
- Web UI troubleshooting through uncaught-error, rejected-promise, and failed-operation logging
- Uninstall consistency through the shorter `resetprop -d` deletion flag
- Code maintainability through grouped initialization and removal of unused resetprop plumbing

### 🔧Fixed
- QDISC could be applied to interfaces that were down or outside the intended data-interface set
- QDISC status could appear optimized from any `fq_codel` occurrence even when no eligible interface used it
- Unsupported tweaks could remain interactive and still send their commands
- A saved tweak state could be displayed as current when the live check failed
- Opening the QDISC dropdown could trigger the page swipe gesture
- Ping replies without timing data could be counted as successful samples; samples now require `time=`
- Repeated Web UI log entries could reappear after another message used the same tag

### 🔥Deleted
- `Wi-Fi Country Code` tweak and its icon
- `Force LTE CA` tweak and its icon
- Separate `Mobile Data Always ON` tweak and icon
- Web UI `Tweaks.json` reading, writing, and `TweakState` persistence
- `DetectProp`, `PropInvoker`, `ResetProp`, and `Daemon` resetprop detection from the Web UI
- `LogCache`, Web UI `LogPath`, and `NetDeny` constants
- Invalid `user-drag` CSS property

---

## v1.2.1-JioGraze - 2026-09-30

### ✨Added
- Persistent VinNet Core directory at `/data/adb/VinNet`
- Log deduplication and 128 KiB log rotation
- Diagnostic log buffering and flushing
- Dynamic Web UI information-row rendering through `IndexRowTemplate`
- Tweak warnings for settings that may reset after reboot or interface changes
- Automatic QDISC targeting for eligible network interfaces
- Cached `resetprop` invoker detection for KernelSU, APatch, and Magisk
- Other additions

### 🔄️Changed
- Module version from `1.2.0-Leaks` to `1.2.1-JioGraze`
- Module version code from `20260928` to `20260930`
- Core data location from module `webroot/Core` to `/data/adb/VinNet`
- Web UI Core path to use `/data/adb/VinNet`
- `Log()` implementation to suppress duplicate entries and replace previous entries with the same tag
- Log handling to truncate `VinNet.log` when it exceeds 128 KiB
- Core write handling to treat both read-only and out-of-space errors as unwritable runtime state
- Diagnostic handling to buffer diagnostic output before flushing it into `VinNet.log`
- Process ID writing to use the centralized `Write()` function
- Metadata and environment JSON generation to use the centralized `Write()` function
- Monitor JSON generation to use the centralized `Write()` function
- `QDISC` tweak from targeting `wlan0`, `rmnet_data0`, and `rmnet_ipa0` to automatically targeting eligible network interfaces while excluding unsupported/system interfaces
- QDISC status detection to check for `fq_codel` across available interfaces
- `resetprop` execution to use a detected root-specific invoker
- Web UI JSON loading to read Core files directly through root execution
- Web UI information cards from hardcoded rows to dynamically generated rows
- Tweak state loading to use the simplified Core path
- Tweak application to persist state asynchronously
- Web UI gesture detection to distinguish horizontal and vertical movement before locking the gesture axis
- Web UI page accessibility state to update through `inert` and `aria-hidden`
- Web UI CSS selectors and transition definitions to use normalized lowercase HTML selectors and reusable variables
- Service startup order to run diagnostics before creating the active process state
- Module uninstall cleanup to remove `/data/adb/VinNet`
- Log removal in `uninstall.sh` to use `rm -f`
- Other internal refactoring

### 📈Improved
- Runtime Core reliability by moving writable state outside the read-only module filesystem
- Logging reliability and storage management
- Diagnostic information handling
- QDISC compatibility across different network interface layouts
- `resetprop` compatibility across KernelSU, APatch, and Magisk
- Web UI maintainability by removing repeated information-row markup
- Web UI gesture handling and prevention of accidental vertical-page interference
- Web UI accessibility of inactive pages
- Tweak state persistence reliability
- Service write consistency
- General code structure and reduction of redundant implementation

### 🔧Fixed
- Runtime state failures caused by attempting to write Core data inside the module filesystem
- Excessive growth of `VinNet.log`
- Duplicate log entries for identical tags
- QDISC failure when the expected `wlan0`, `rmnet_data0`, or `rmnet_ipa0` interfaces are unavailable
- `resetprop` execution issues caused by assuming a single executable path
- Web UI gesture misclassification between horizontal swipes and vertical movement
- Web UI information-row duplication caused by hardcoded markup
- Other minor runtime and Web UI issues

### 🔥Deleted
- Runtime Core recovery logic using module remount
- Runtime Core tmpfs fallback
- `/data/local/tmp/VinNetCore` fallback
- Automatic boot-time application of saved tweaks through `ApplyTweaks()`
- `InitTweaks` service initialization call
- Service-side `Tweaks.json` parsing and application logic
- Separate `Tweaks` path variable in `service.sh`
- Hardcoded Monitor, Environment, and Metadata rows from `index.html`
- Previous Web UI `resetprop` wrapper implementation
- Obsolete gesture-axis handling logic
- Other redundant implementation

---

## v1.2.0-Leaks - 2026-09-28

### ✨Added
- Root-aware `resetprop` execution fallback for KernelSU, APatch, and Magisk
- Runtime recovery for missing Web UI Core data files
- Automatic recreation of `ProcessID.json`, `Metadata.json`, `Environment.json`, and `Tweaks.json` when missing
- Other additions

### 🔄️Changed
- Module version from `1.1.9-Demond` to `1.2.0-Leaks`
- Module version code from `20260906` to `20260928`
- Service process locking from dedicated `service.pid` to `ProcessID.json`
- Tweak configuration source from `VinNet.conf` to `Tweaks.json`
- Tweak initialization to read and apply states directly from `Tweaks.json`
- Web UI activity detection from `Detect.txt` timestamp to `Monitor.json` modification time
- Web UI detection command from writing a timestamp to `Detect.txt` to touching `Monitor.json`
- `Wi-Fi Country Code` and `Force LTE CA` commands to dynamically select the available `resetprop` implementation
- Root detection in Web UI to use a cached root implementation result
- Web UI tweak fallback state loading to read and parse `Tweaks.json`
- Web UI tweak command execution to support both string and function-based commands
- Service cleanup to remove only runtime process state and temporary files
- Module installation script by removing the meta-module mounting detection logic
- Module installation flow to always use the standard mounting method
- Other internal changes

### 📈Improved
- Compatibility of `resetprop`-based tweaks across KernelSU, APatch, and Magisk environments
- Persistence and consistency of tweak state management
- Service process locking reliability by using the existing process state file
- Web UI activity detection without requiring a separate detection file
- Service resilience when runtime Core files are deleted or unavailable
- Web UI environment loading by reusing cached root information
- Overall service and Web UI architecture by reducing redundant runtime files
- General code simplicity and maintainability

### 🔧Fixed
- Duplicate runtime state management between `VinNet.conf` and `Tweaks.json`
- Dependency on `Detect.txt` for Web UI activity detection
- Dependency on `service.pid` when `ProcessID.json` already contains the active process ID
- Potential stale or missing Web UI Core data after runtime files are removed
- `resetprop` tweak execution when the standard `resetprop` command is unavailable but the active root implementation provides an equivalent command
- Other minor runtime handling issues

### 🔥Deleted
- `VinNet.conf` runtime configuration dependency
- `Detect.txt` runtime detection file
- `service.pid` runtime lock file
- `GenerateTweaks()` function
- Meta-module detection and mounting configuration from `customize.sh`
- `ReportCredit`-related installation handling
- Redundant runtime state synchronization between `VinNet.conf` and `Tweaks.json`
- Other obsolete implementation

---

## v1.1.9-Demond - 2026-09-27

### ✨Added
- Dynamic rendering system for Web UI links using reusable `LinkRowTemplate`
- Centralized Web UI links configuration in `VinNet.js`
- Additional logging for tweak state checks and tweak execution failures
- `color-scheme` declaration for dark Web UI rendering
- Image loading priority hints for Web UI banners
- GitHub avatar host preconnect for remote contributor images

### 🔄️Changed
- Module version from `1.1.8-Igrum` to `1.1.9-Demond`
- Module version code from `20260906` to `20260927`
- Service initialization to wait for Android boot completion before initializing the module core
- Core write test and logging logic to use reusable `ProbeWrite()` and `Log()` functions
- Tweak execution state handling to use a normalized numeric state internally
- Module metadata parsing from multiple `grep`/`cut` operations to a single key-value parser
- Root implementation detection logic in `service.sh`
- Network monitor and Web UI service handling to use more compact internal logic
- Web UI page list to derive directly from centralized page metadata
- Web UI header update logic to use a dedicated `UpdateHeader()` function
- Web UI metadata parsing to use reusable `ParseKV()`
- Web UI environment command execution to use reusable `ExecFields()`
- Web UI links from static HTML markup to dynamically rendered link rows
- Web UI vendor status handling to use the centralized environment execution system
- Web UI monitor value updates to consistently restore display opacity after updates
- Web UI navigation and DOM handling to use simplified cached references
- Web UI structure to use semantic `header`, `main`, and `nav` elements
- CSS selector grouping using `:is()` for shared interaction states
- CSS selectors to match PascalCase HTML element naming
- Installation output by removing contributor credit reporting
- Other code refactoring and simplification

### 📈Improved
- Web UI maintainability through centralized link configuration and reusable rendering
- Service code maintainability through reusable logging and write-probe functions
- Metadata parsing efficiency and consistency
- Web UI command execution consistency
- Web UI navigation and header update handling
- Monitor value rendering behavior
- CSS organization and selector reuse
- Web UI semantic structure
- Diagnostic visibility for tweak state and execution failures
- Overall code readability by reducing repeated implementation
- Overall module code size and internal complexity

### 🔧Fixed
- Potential shell quoting issues when writing JSON content to `VinNet.log`
- Tweak state-check failures are now logged instead of being silently ignored
- Tweak execution failures are now logged for diagnosis
- Minor Web UI update and DOM-handling issues

### 🔥Deleted
- `ReportCredit()` function from `customize.sh`
- Static link markup previously embedded directly in `index.html`
- Redundant Web UI link rendering implementation
- Repeated environment command execution logic
- Repeated key-value parsing logic
- Other redundant implementation code

---

## v1.1.8-Igrum - 2026-09-06

### ✨Added
- Diagnostic logging for service, filesystem, binary, and network monitor errors
- Recovery mechanism for an unwritable `webroot/Core` directory using remount, temporary filesystem, or fallback storage
- Live state detection for Web UI tweaks
- Fallback loading of module metadata from `module.prop`
- Fallback network latency and jitter measurement when monitor data is unavailable
- Fallback process ID detection using `pgrep`
- Third Web UI banner: `VinNetBanner3.webp`
- Feedback link to the Web UI information page

### 🔄️Changed
- Module version from `1.1.7-Zecht` to `1.1.8-Igrum`
- Module version code from `20260825` to `20260906`
- Module description from `Enhanced Implementation of Network Optimization` to `Simple Implementation of Network Optimization`
- Web UI page navigation from scroll-based navigation to transform-based drag/swipe navigation
- Web UI tweak system to verify actual system state instead of relying only on saved configuration
- `Wi-Fi Force Low Latency Mode` to fall back to `Wi-Fi High Performance Mode` when low-latency mode is unavailable
- `Wi-Fi Scan Throttle Enabled` tweak to `Wi-Fi Scan Throttle` with corrected enable/disable behavior and status labels
- Web UI header to remove the VinNet logo
- Web UI header height from `84px` to `70px`
- Banner rotation timing to accommodate three banners
- Environment property queries from `getprop` to `resetprop`
- Web UI metadata, monitor, and process loading to support fallback sources
- Service boot-completion detection to use `resetprop`
- Network monitor failure handling to record ping errors in the log
- `customize.sh` installation logic and output structure
- Other Web UI and service refactoring

### 📈Improved
- Web UI swipe and drag interaction
- Navigation transition smoothness and page synchronization
- Tweak status accuracy through live system-state verification
- Service resilience when `webroot/Core` is read-only
- Web UI reliability when cached runtime data is unavailable
- Network monitor diagnostics and failure reporting
- Web UI banner presentation
- Installation simplicity and package efficiency
- General Web UI, service, and installation code structure

### 🔧Fixed
- Web UI tweak switches displaying outdated states when the actual system state differs from saved configuration
- Web UI failure when `Metadata.json` is unavailable
- Dashboard monitor failure when `Monitor.json` is unavailable
- PID display failure when `ProcessID.json` is unavailable
- Service write failures when `webroot/Core` is mounted read-only
- Low-latency mode handling on devices where `force-low-latency-mode` is unsupported
- Other Web UI navigation and runtime reliability issues

### 🔥Deleted
- Bundled `iw-arm` binary
- Bundled `iw-arm64` binary
- `webroot/assets/VinNet.webp`
- `Scan Always Available` tweak
- `Restrict Background` tweak
- `Power Save` tweak
- Local `wifi_scan_always_enabled` cleanup from `uninstall.sh`
- `Binary` status entry from the Web UI dashboard
- Obsolete scroll/intersection-based navigation implementation
- Other obsolete code

---

## v1.1.7-Zecht - 2026-08-25

### ✨Added
- `Disable Wi-Fi Scan Throttle Enabled` tweak to Web UI
- Multi-host network monitoring using `8.8.8.8`, `1.1.1.1`, `8.8.4.4`, and `1.0.0.1`
- Dedicated `service.pid` lock file for service process protection
- Automatic monitor data refresh even when latency and jitter values remain unchanged for a defined interval
- Other additions

### 🔄️Changed
- Module version from `1.1.6-Gresde` to `1.1.7-Zecht`
- Module version code from `20260808` to `20260825`
- Module description from `Enhanced Implementation of Network Optimization` to `Simple Implementation of Network Optimization`
- Process lock mechanism from `ProcessID.json` to a dedicated `service.pid` file
- Tweak state handling to normalize state values before execution
- Tweak state storage format from lowercase `on/off` to uppercase `ON/OFF`
- Web UI navigation synchronization to use scroll position for active-page detection
- Web UI navigation observer to select the most visible page instead of relying on a fixed visibility threshold
- Web UI function and variable naming to consistent PascalCase naming
- Banner asset from one `VinNetBanner.webp` image to two rotating WebP banners
- Contributor avatar from local WebP asset to remote GitHub avatar
- Installation script to apply `iw` permissions only when the module installs its own binary
- Installation output formatting
- Web UI polling/monitor detection window from 5/30 seconds to 15/45 seconds
- Web UI monitor refresh interval from 5 seconds to 4 seconds
- Other changes

### 📈Improved
- Network monitor reliability through multiple ping targets
- Network monitor persistence by periodically rewriting monitor data
- Service process locking and cleanup
- Web UI navigation synchronization after programmatic scrolling
- Web UI swipe/page detection
- Web UI code consistency and maintainability
- Installation behavior when using a system/vendor-provided `iw` binary
- Other improvements

### 🔧Fixed
- Possible stale `Monitor.json` data when latency and jitter values do not change
- Service lock collision caused by using `ProcessID.json` as the service lock
- Web UI active-page synchronization after scrolling/navigation
- Other fixes

### 🔥Deleted
- Single `VinNetBanner.webp` asset
- Local `Vinzz1234567890.webp` contributor avatar
- Previous `ProcessID.json`-based service lock mechanism
- Other obsolete implementation

---

## v1.1.6-Gresde - 2026-08-08

### ✨Added
- Simple logging system
- `Change Wi-Fi Country Code` tweak to Web UI
- `Enable Force LTE CA` tweak to Web UI
- Runtime Vendor and Binary status to Web UI
- Other additions

### 🔄️Changed
- Module version from `1.1.5-Kurst` to `1.1.6-Gresde`
- Module version code from `20260801` to `20260808`
- All image assets to WebP
- Banner from dynamic to static
- Web UI image loading to use preload
- Web UI tweak rendering to use reusable templates
- Web UI event handling and DOM lookup to use cached/delegated references
- Web UI navigation and touch handling
- Tweak state loading and synchronization
- Other changes

### 📈Improved
- Web UI loading performance
- Web UI navigation and touch responsiveness
- Web UI DOM and event handling efficiency
- Monitor rendering efficiency
- Tweak rendering and state management
- General code structure and refactoring

### 🔧Fixed
- Header logo and banner appearing late
- Web UI becoming unresponsive after dragging the banner
- Web UI freezing after additional touch input during swipe navigation
- Unnecessary monitor DOM updates
- Other fixes

### 🔥Deleted
- `system.prop`
- `VinNet.jpg`
- `Vinzz1234567890.png`
- Legacy encoded installation script
- Mount status notification
- Other obsolete code

---

## v1.1.5-Kurst - 2026-08-01

### ✨Added
- Dynamic rendering system for Web UI tweaks
- Dynamic rendering system for Web UI information page
- Centralized metadata for Web UI navigation pages
- Centralized links configuration for Web UI information page
- Centralized contributors configuration for Web UI information page
- Dynamic process ID overlay on Web UI dashboard banner
- Reusable SVG icon system for Web UI components
- CSS color-mix variables for primary color transparency
- Cursor feedback for navigation bars, switches, and contributor chips
- Other additions

### 🔄️Changed
- Module version from `1.1.4-Syrica` to `1.1.5-Kurst`
- Module version code from `20260705` to `20260801`
- Process state file from `Process.json` to `ProcessID.json`
- Service lock mechanism to use `ProcessID.json`
- Process generation function from `GenerateProcess()` to `ProcessID()`
- Web UI navigation state class from `.nb` to `.NavigationBar` and `.NavigationBarActive`
- Web UI page identifiers to PascalCase naming
- Web UI DOM identifiers and CSS classes to PascalCase naming
- Navigation icon identifiers to descriptive names
- Navigation icon rendering to use shared SVG symbols
- Web UI tweaks from static HTML elements to dynamically generated components
- Web UI information page from static HTML elements to dynamically generated components
- Tweak configuration to include display labels, icons, and descriptions
- Tweak element IDs to use the `tw-` prefix
- Tweak status notifications to use the configured display label
- Process monitor loading to create the PID overlay dynamically when required
- Process monitor refresh handling to separate process loading from network monitor updates
- Web UI boot sequence to render dynamic content before loading module data
- Web UI loading sequence to use `Promise.allSettled()`
- Google Sans Flex font path to load directly from the `webroot/assets` directory
- Primary color transparency handling to use reusable CSS variables
- Toggle switch animation from `left` positioning to `transform`
- Tweak icon size from `20px` to `36px`
- Web UI layout containment added to the header and navigation components
- CSS logical properties used for selected spacing and positioning rules
- Process ID storage and cleanup logic to use the new process state file
- `gEnableDFSChnlScan` from `0` to `1` in `WCNSS_qcom_cfg.ini`
- DFS channel scanning is now enabled in the Qualcomm Wi-Fi configuration
- Other changes

### 📈Improved
- Web UI maintainability by separating data configuration from HTML markup
- Web UI scalability through dynamic rendering of tweaks, links, and contributors
- Reduce duplicated HTML markup in `index.html`
- Reduce repeated SVG markup through reusable SVG symbols
- Navigation state management and synchronization
- Dashboard process monitoring behavior
- Web UI initialization reliability
- Tweak element lookup consistency
- CSS organization through reusable color-mix variables
- Toggle animation implementation
- General Web UI code structure, refactoring, and naming consistency
- Other improvements

### 🔧Fixed
- Process state handling by replacing the dedicated `.service.lock` file with `ProcessID.json`
- Dynamic Web UI elements no longer depend on hardcoded tweak and information-page markup
- PID monitor overlay is now recreated when required instead of relying on permanently embedded markup
- Bug related to an incorrect path definition that caused GoogleSansFlex.woff2 to never be used
- Other fixes

---

## v1.1.4-Syrica - 2026-07-05

### ✨Added
- `Mobile Data Always ON` tweak to Web UI
- Process monitor (PID) on Web UI banner
- Horizontal swipe navigation between Web UI pages
- Scroll-based page detection with automatic navigation synchronization
- `Vinzz1234567890.png` local contributor avatar asset
- `GoogleSansFlex.woff2` font for improved loading performance

### 🔄️Changed
- Replace `GoogleSansFlex.ttf` with `GoogleSansFlex.woff2`
- Navigation logic from button state switching to scroll-driven navigation
- Web UI page layout from stacked pages to horizontal snap scrolling
- Navigation icons to use reusable SVG symbols (`<use>`)
- Local contributor avatar instead of GitHub image request
- Device and metadata labels use proper title case
- Monitor JSON keys to PascalCase
- Toggle execution process is now queued to prevent race conditions
- Dashboard automatically refreshes process information
- Network monitor refresh interval from 3 seconds to 4 seconds
- `Disable Network Avoid Bad Wi-Fi` tweak no longer modifies `wifi_assistant`
- Navigation icon highlight from filled pill background to accent-colored icon with glow
- Top bar and bottom navigation background from frosted glass to solid surface
- Banner structure to support process overlay

### 📈Improved
- Reduce DOM lookups by caching frequently accessed elements
- Improve Web UI responsiveness with scroll snapping and overscroll prevention
- Improve font rendering using `font-display: swap`
- Improve callback generation efficiency for KernelSU execution
- Improve boot sequence reliability using `Promise.allSettled()`
- Improve process monitoring integration
- Improve touch handling to prevent overscroll and accidental gestures
- General UI optimization, refactoring, and code cleanup

### 🔥Deleted
- `GoogleSansFlex.ttf`
- Live ping measurement fallback from Web UI
- Pill background indicator on bottom navigation
- Dependency on remote GitHub avatar image

---

## v1.1.3-ORIGIN - 2026-07-01

### 🔥Deleted
- Hard border on web UI navigation bar
- `[‘meta-version’, ‘version’]` from array in `VinNet.js`

### ✨Added
- Frosted glass effect to web UI navigation bar
- Pop effect to icon when it's active in web UI navigation bar
- Radius of pill navbar in web UI
- Tap feedback to web UI navigation bar
- Fade-in effect to navbar labels in web UI
- Consistent radius to expressive scale on web UI banner
- Soft shadow to web UI banner
- Animation for changing numbers on web UI monitor
- Icon for each tweak in web UI
- Tonal container icon to tweak in web UI
- Tap feedback links to links on web UI
- Icon to each link on web UI
- Brand's original colored icon to links in web UI
- Chips tappable for contributors in web UI
- Tap feedback button for contributors in web UI
- Mini avatar to chip in web UI for contributors

### 🔄️Changed
- Jump animation with slide animation on pill indicator in web UI navigation bar
- Split navbar icons into two states: active state uses filled icons, and inactive state uses outline icons
- Solid color to gradient color on pill navbar in web UI
- Loading screen ring design with conic gradient spinner in web UI
- All values in `WCNSS_qcom_cfg.ini` tweak
- Checked switch with gradient in toggle tweak on web UI
- Navbar tweaks icon from tune to gear
- Arrow with chevron SVG on links in web UI
- Banner

### 📈Improved
- Synchronize transition duration of web UI loading screen in VinNet.js with transition duration of loading screen in VinNet.css
- Other iterations, modernizations, and refactorings
- Combine version and version code in Web UI metadata

### 🚫Disabled
- State during process on toggle tweak in web UI

---

## v1.1.2-CRYOSTASIS - 2026-06-22

### 🔄️Changed
- Module description
- Variable name in `service.sh`
- Variable name in `customize`
- Variable name in `VinNet.js`
- Variable name in `index.html`
- Variable name in `VinNet.css`
- Hard border with a faint shadow blur on web UI header
- Avatar radius in web UI header
- Script from `iw wlan0 set power_save` to `iw dev wlan0 set power_save` in `Disable Power Save` tweak to ensure better compatibility with other devices
- UI web banner

### 📈Improved
- Monitor accuracy by reducing refresh interval to 3 seconds
- Device efficiency by reducing resource usage when executing monitor logic

### ✨Added
- Root detection to web UI
- Frosted glass to web UI header
- Soft glow to avatar in web UI header
- `Disable Network Avoid Bad Wi-Fi` tweak, which contains scripts `settings put global network_avoid_bad_wifi`, `settings put system wifi_assistant`, and add removal script to `uninstall.sh`
- `Disable BLE Scan Always Enabled` tweak, which contains scripts `settings put global ble_scan_always_enabled`, and add removal script to `uninstall.sh`

### 🔥Deleted
- Junk code in `service.sh` and `VinNet.js`
- `.tb-badge` from `VinNet.css`
- Gimmick `settings put global wifi_ipreach_disconnect_enabled` script from `Disable IP Reach Disconnect` tweak
- Gimmick settings script that sets data_saver_mode to global in `Disable Restrict Background` tweak

---

## v1.1.1-INGALL - 2026-04-24

### ✨Added
- `index.html`
- `VinNet.css`
- `VinNet.js`
- `VinNet.jpg`
- `VinNetBanner.webp`
- `GoogleSansFlex.ttf`
- `customize`
- `wpa_supplicant.conf`
- `wifi_ipreach_disconnect_enabled`, `wifi_scan_always_enabled`, `data_saver_mode` parameter to global table
- `restrict-background` tweak via netpolicy command
- `force-hi-perf-mode` Wi-Fi tweak via CMD
- Scripts for removing database tweaks and property tweaks to `uninstall.sh`

### 🔄️Changed
- Structure and logic of `customize.sh` script to make it more concise and straightforward
- Quantum and noecn qdisc configurations for fq_codel
- Regulatory region for device's Wi-Fi chip to 'US' in `system.prop`

### 📈Improved
- Speed up module installation by removing all sleep commands from `customize.sh`

---

## v1.1.0-JIRASD - 2026-04-17

### 🔥Deleted
- All experimental scripts from `service.sh`
- `debug.sf.enable_adpf_cpu_hint` script from `service.sh`
- CPU governor script from `service.sh` and restore default settings

### 🔄️Changed
- Method for modifying qdisc values from using sysctl to using tc

### ✨Added
- `set-ignore-delivery-group-policy` setting for the Mobile Legends, Free Fire Max, Clash of Clans, and Clash Royale packages via cmd in `service.sh`

### ✅Enabled
- Aggregation for 4G mobile data via property in `system.prop`

### 📈Improved
- Efficiency and simplicity of all scripts in `service.sh`

---

## v1.0.9-ZENITH - 2026-04-11

### 🔧Fixed
- Installation error using Magisk manager **(Hopefully)**
- Binary detection error during module installation process via manager

### ✨Added
- Logic to check `wpa_supplicant_overlay.conf` after system boot
- Validation and looping logic to `wlan0 power_save`

### 🔄️Changed
- Mobile data `tx_queue_len` from default to 1024 via sysfs

### ✅Enabled
- `Wi-Fi force-low-latency-mode` setting via cmd to minimize jitter

---

## v1.0.8-EVE - 2026-04-02

### 🔧Fixed
- Installation error using Magisk manager **(Hopefully)**

### 🔄️Changed
- Interface Installation process using manager
- `updates.txt` to `changelog.md`
- Notification logic

### ✨Added
- Code name to version
- Script to detect binary dependencies during installation process via manager
- Binary mount status notification after booting into system

### 🚫Disabled
- `Wi-Fi ipreach-disconnect` via cmd to minimize sudden disconnections
- Wi-Fi background scanning when screen is on and when screen is off via cmd to minimize ping spikes
- `Wi-Fi scan-always-available` setting via cmd to minimize ping spikes
- `wlan0 power_save` via iw to minimize ping spikes

### ✅Enabled
- `p2p_disabled` via `wpa_supplicant_overlay.conf` file to minimize ping spikes