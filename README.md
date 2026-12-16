<div align="center">

<img src="Module/webroot/Assets/VinNetBanner2.webp" alt="VinNet banner" width="100%" />

<br />
<br />

<h1>VinNet</h1>

<p><b>Simple Implementation of Network Optimization</b></p>

<p>
  <a href="https://github.com/Vinzz1234567890/VinNet"><img src="https://img.shields.io/github/stars/Vinzz1234567890/VinNet?style=for-the-badge&amp;color=3E5C76&amp;labelColor=1C1B1F&amp;logo=github" alt="VinNet stars" /></a>
  <a href="https://github.com/Vinzz1234567890/VinNet/releases"><img src="https://img.shields.io/github/downloads/Vinzz1234567890/VinNet/total?style=for-the-badge&amp;label=downloads&amp;color=3E5C76&amp;labelColor=1C1B1F&amp;logo=github" alt="Total VinNet downloads" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-4B5563?style=for-the-badge&amp;labelColor=1C1B1F" alt="Apache 2.0 license" /></a>
</p>

<p>
  <kbd><a href="#overview">Overview</a></kbd>&nbsp;
  <kbd><a href="#why-this-exists">Why</a></kbd>&nbsp;
  <kbd><a href="#tweaks">Tweaks</a></kbd>&nbsp;
  <kbd><a href="#profiles">Profiles</a></kbd>&nbsp;
  <kbd><a href="#install">Install</a></kbd>&nbsp;
  <kbd><a href="#diagnostics">Diagnostics</a></kbd>&nbsp;
  <kbd><a href="#faq">FAQ</a></kbd>&nbsp;
  <kbd><a href="changelog.md">Changelog</a></kbd>
</p>

</div>

---

## Overview

VinNet tunes the knobs Android and the kernel already expose. No VPN. No proxy. No made-up "gaming mode". Just AOSP and kernel parameters, tested on device and checked live.

- **Receipts, not vibes.** Live state gets re-read after every apply. Unverified means logged error, not a green checkmark.
- **Tested, not copy-pasted.** Every tweak was checked for a real effect. Placebo is not the business model.
- **Daemon with manners.** It applies saved tweaks by foreground app, shows a toast, and reverts clean on exit. No babysitting.

## Why this exists

Most "network optimizer" modules are fan fiction with root access. Scripts from a forum dumpster. Random sysctls from 2014. Commands that never existed. Then a green "Enabled" badge doing its best impersonation of truth. Absolutely cooked.

1,015 lines of shell scripting. Retired. Replaced by a 19-line wrapper and a Rust daemon.

| Mid modules                         | VinNet                                                |
| :---------------------------------- | :---------------------------------------------------- |
| Copied scripts, zero tests          | AOSP/kernel knobs, each tested                        |
| Apply once, pray, done              | Save intent. Daemon applies by app, verifies, reverts |
| "Enabled" when the tweak is dead    | Unsupported = disabled. Unknown = indeterminate       |
| One path for every phone. L take    | Per-interface QDISC, per-queue, per-ABI binaries      |
| System resets it. Nobody notices    | Prior state captured. Revert gets verified too        |
| No logs. Just vibes and screenshots | One log with reasons                                  |

If your module has never once told you something failed, it is not optimized. It is quiet and delulu.

## Tweaks

Eight cards. Tested. Zero decorative junk.

| Tweak                                           | Group        | What it does                                     |
| :---------------------------------------------- | :----------- | :----------------------------------------------- |
| IP Reach Disconnect                             | Gaming       | Keeps Wi-Fi from dropping on unstable networks   |
| QDISC                                           | Gaming       | 10 disciplines, all or one interface             |
| Wi-Fi Force Low Latency Mode                    | Gaming       | Low-latency mode, hi-perf fallback               |
| Network Avoid Bad Wi-Fi + Mobile Data Always ON | Gaming       | Keeps Wi-Fi, stops cellular cutting in           |
| BLE Scan Always Enabled                         | Gaming       | Fewer jitter spikes on 2.4 GHz                   |
| Wi-Fi Scan Throttle                             | Gaming       | Less scanning, less jitter, more battery         |
| Optimize NetDev                                 | Multitasking | Two selects: backlog, budget plus budget usecs   |
| TCP Slow Start After Idle                       | Multitasking | Keeps TCP throughput after idle gaps             |

<details>
<summary>How a switch becomes a system call</summary>
<br />

Tap. Save. Daemon applies. Verify. Report.

Flipping a switch saves intent to `/data/adb/VinNet`. The daemon applies that intent only while a matching profile app runs in the foreground. Per-interface QDISC is the exception. It applies right away.

No profile, no apply. That is the whole trick.

</details>

<details>
<summary>Optimize NetDev, decoded</summary>
<br />

**Max Backlog:** 1000, 2000, 4000, 8000, 10000.

**Budget + Budget Usecs:** 300+2000, 600+4000, 1200+8000.

Bigger numbers help under heavy multitasking. They also burn CPU budget. Pick your poison.

</details>

<details>
<summary>The 10 disciplines, decoded</summary>
<br />

| Discipline   | What it is                                    |
| :----------- | :-------------------------------------------- |
| `pfifo_fast` | Classless FIFO, common kernel default         |
| `fq_codel`   | Fair queue + CoDel, the bufferbloat fix       |
| `cake`       | Fairer than `fq_codel`, handles overhead      |
| `fq`         | Fair queuing per flow                         |
| `sfq`        | Stochastic fair queueing, the classic         |
| `codel`      | Controlled delay AQM, no per-flow queues      |
| `pie`        | Proportional integral AQM, CoDel cousin       |
| `fq_pie`     | `fq` plus PIE                                 |
| `hhf`        | Heavy-hitter filter, isolates fat flows       |
| `sfb`        | Stochastic fair blue, fairness when congested |

Specs carry tuned parameters. `cake` measures uplink with two 2 MB uploads to Cloudflare. Strict kernel says no, bare `cake` gets applied. Still works. Still honest.

</details>

## Profiles

Assign once. The daemon does the rest.

| Step | What happens |
| :-- | :-- |
| Assign Gaming or Multitasking to an app | Saved in `Preference.json` |
| Open that app | Three-second settle. Toast confirms. Class tweaks apply and verify |
| Leave the app, or screen off | Tweaks revert to the values captured before applying |

None means none. System UI, permission controllers, and LatinIME get no profile. They show Unsupported. Fair.

<details>
<summary>Settings, not a mid-life crisis</summary>
<br />

**Theme:** Material or MiuiX. Saved and applied before first paint.

**Language:** English or Indonesian. Auto-detected from the device locale. Saved choice wins.

**Log Level:** Off, Error, Info, Debug. Default is Error. Off wipes the log.

**Log Buffer:** 2k, 8k, 32k, 128k, 512k. Default is 32k. Oldest entries drop first.

**Export Log:** Shares `VinNet.log` through Android SEND. No digging through folders.

Dashboard reads latency, jitter, and loss percent. Loss is calculated over the last 20 ping samples.

</details>

## Compatibility

Magisk module format. Native daemon per ABI. arm64-v8a and armeabi-v7a only. Everything else gets aborted at install. No drama.

<kbd>Magisk</kbd>&nbsp; <kbd>KernelSU</kbd>&nbsp; <kbd>APatch</kbd>

Only `fog` keeps the bundled `WCNSS_qcom_cfg.ini`. Other devices mount nothing (`skip_mount`). Stock stays stock.

## Install

<a href="https://github.com/Vinzz1234567890/VinNet/releases/latest"><img src="https://img.shields.io/badge/Download-Latest%20release-0E7490?style=for-the-badge&amp;labelColor=1C1B1F&amp;logo=github" alt="Download the latest VinNet release" /></a>

Root required. No PC, no fastboot, no terminal cosplay.

| Do                                                                                  | What actually happens                                                                                                         |
| :---------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------- |
| Flash `VinNet-*.zip` from <kbd>Modules</kbd> &rarr; <kbd>Install from storage</kbd> | Installer verifies daemon, `service.sh`, and toast APK. `fog` keeps vendor Wi-Fi config. Everyone else gets `skip_mount`     |
| Reboot                                                                              | Rust daemon boots, publishes `Daemon.pid`, starts foreground detection                                                      |
| Open the Web UI                                                                     | Daemon gets checked. Dead daemon restarts on the spot. Language auto-detects                                                 |
| Assign profiles, flip switches                                                      | Intent saved. Daemon applies while the matching app runs. Per-interface QDISC applies right away                              |

> [!IMPORTANT]
> Clean install first. Remove the old version completely. Two modules writing the same `tc` and `settings` values make live state a liar. Not a flex.

## Diagnostics

Receipts live in **`/data/adb/VinNet/VinNet.log`**. Every failure comes with a reason. Or hit **Export Log** in Settings and let Android handle the sharing.

Pull it over ADB:

```sh
adb pull /data/adb/VinNet/VinNet.log
```

<details>
<summary>What to include in a bug report</summary>
<br />

Do not just say "laggy". That is not a bug report. That is a vibe, fr.

- The log
- Root manager + version, device/ROM, Android version
- The tweak. For QDISC, the interface and discipline
- The app profile involved, if any

</details>

## FAQ

<details>
<summary>Will this double my bandwidth?</summary>
<br />

No. Anyone promising that is selling you vibes. Expect steadier ping and less jitter. Cope with reality.

</details>

<details>
<summary>How do Profiles work?</summary>
<br />

Assign Gaming or Multitasking to an app. Foreground app stays for three seconds, daemon applies that class and shows a toast. Leave the app or turn the screen off, tweaks revert to prior values. No profile, no apply.

</details>

<details>
<summary>A tweak says &quot;Not supported&quot;. Why?</summary>
<br />

Your device said no. The switch disables itself and sends no commands. Good modules do not lie. Unlike the rest of that folder.

</details>

<details>
<summary>Does the service drain battery?</summary>
<br />

Nope. Ping sampling runs every 5 seconds only while the Web UI is open. Idle daemon mostly sleeps on logcat events.

</details>

<details>
<summary>Can I stack it with other network modules?</summary>
<br />

Please do not. Two modules writing `tc` and `settings` is not a flex. It is a clown show. Live checks exist to tell the truth, not referee a turf war.

</details>

<details>
<summary>Why is the Web UI showing a PID out of nowhere?</summary>
<br />

That is the daemon. Green dot means alive, grey dot means dead. Next Web UI open restarts it if needed. No ritual required.

</details>

## Safety

> [!WARNING]
> Root can break things. VinNet changes network settings and kernel queue disciplines. Use your brain. Tweaks are opt-in, saved values apply only through profiles, and some reset after reboot or interface changes. VinNet is not affiliated with Google, Android, Magisk, KernelSU, or APatch.

## Community

- **Repository:** [Vinzz1234567890/VinNet](https://github.com/Vinzz1234567890/VinNet)
- **Channel:** [Vinzz Repository](https://t.me/VinzzRepository)
- **Feedback:** [@Vinzz1234567890](https://t.me/Vinzz1234567890)
- **Like it?** [Star the repo](https://github.com/Vinzz1234567890/VinNet). If it slapped, say so. If not, file a log, not a vibe check.

## License

Licensed under the [<ins>Apache License 2.0</ins>](LICENSE).

<div align="center">

<sub>Measure the network. Change only what you mean to.</sub>

<br />
<br />

<sub>Built by <a href="https://github.com/Vinzz1234567890">Vinzz</a> · Apache-2.0</sub>

</div>
