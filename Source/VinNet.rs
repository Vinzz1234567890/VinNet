use std::collections::{HashMap, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CORE_DEFAULT: &str = "/data/adb/VinNet";
const PREF_FILE: &str = "Preference.json";
const LOG_FILE: &str = "VinNet.log";
const PID_FILE: &str = "Daemon.pid";
const SETTLE: Duration = Duration::from_secs(3);
const RESOLVE_GAP: Duration = Duration::from_millis(400);
const RETRY_LOGCAT: Duration = Duration::from_secs(30);
const TOAST_MS: &str = "3000";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Class {
    Gaming,
    Multitasking,
}

impl Class {
    fn as_str(self) -> &'static str {
        match self {
            Class::Gaming => "Gaming",
            Class::Multitasking => "Multitasking",
        }
    }
}

#[derive(Clone, Copy)]
enum Kind {
    Legacy,
    Qdisc,
    Global(&'static [(&'static str, &'static str, &'static str)]),
}

struct Tweak {
    id: &'static str,
    class: Class,
    kind: Kind,
}

const TWEAKS: &[Tweak] = &[
    Tweak {
        id: "IP Reach Disconnect",
        class: Class::Gaming,
        kind: Kind::Legacy,
    },
    Tweak {
        id: "QDISC",
        class: Class::Gaming,
        kind: Kind::Qdisc,
    },
    Tweak {
        id: "Wi-Fi Force Low Latency Mode",
        class: Class::Gaming,
        kind: Kind::Legacy,
    },
    Tweak {
        id: "Network Avoid Bad Wi-Fi & Mobile Data Always ON",
        class: Class::Gaming,
        kind: Kind::Global(&[
            ("network_avoid_bad_wifi", "0", "1"),
            ("mobile_data_always_on", "0", "1"),
        ]),
    },
    Tweak {
        id: "BLE Scan Always Enabled",
        class: Class::Gaming,
        kind: Kind::Global(&[("ble_scan_always_enabled", "0", "1")]),
    },
    Tweak {
        id: "Wi-Fi Scan Throttle",
        class: Class::Gaming,
        kind: Kind::Global(&[("wifi_scan_throttle_enabled", "1", "0")]),
    },
    Tweak {
        id: "NetDev Max Backlog",
        class: Class::Multitasking,
        kind: Kind::Legacy,
    },
    Tweak {
        id: "NetDev Budget + Budget Usecs",
        class: Class::Multitasking,
        kind: Kind::Legacy,
    },
    Tweak {
        id: "TCP Slow Start After Idle",
        class: Class::Multitasking,
        kind: Kind::Legacy,
    },
];

fn find_tweak(id: &str) -> Option<&'static Tweak> {
    TWEAKS.iter().find(|tweak| tweak.id == id)
}

fn allowed_values(id: &str) -> Option<&'static [&'static str]> {
    const ONOFF: &[&str] = &["ON", "OFF"];
    const QDISC: &[&str] = &[
        "pfifo_fast",
        "fq_codel",
        "cake",
        "fq",
        "sfq",
        "codel",
        "pie",
        "fq_pie",
        "hhf",
        "sfb",
    ];
    const BACKLOG: &[&str] = &["1000", "2000", "4000", "8000", "10000"];
    match id {
        "QDISC" => Some(QDISC),
        "NetDev Max Backlog" => Some(BACKLOG),
        "IP Reach Disconnect"
        | "Wi-Fi Force Low Latency Mode"
        | "Network Avoid Bad Wi-Fi & Mobile Data Always ON"
        | "BLE Scan Always Enabled"
        | "Wi-Fi Scan Throttle"
        | "TCP Slow Start After Idle" => Some(ONOFF),
        _ => None,
    }
}

fn budget_allowed(value: &str) -> bool {
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    match value.split_once('+') {
        Some((budget, usecs)) => digits(budget) && digits(usecs),
        None => false,
    }
}

fn value_allowed(id: &str, value: &str) -> bool {
    if id == "NetDev Budget + Budget Usecs" {
        return budget_allowed(value);
    }
    allowed_values(id)
        .map(|values| values.contains(&value))
        .unwrap_or(false)
}

fn read_json_string(bytes: &[u8], start: usize) -> (String, usize) {
    let mut value = String::new();
    let mut i = start + 1;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                if i + 1 >= bytes.len() {
                    i += 1;
                    break;
                }
                match bytes[i + 1] {
                    b'n' => value.push('\n'),
                    b't' => value.push('\t'),
                    b'r' => value.push('\r'),
                    b'b' => value.push('\u{8}'),
                    b'f' => value.push('\u{c}'),
                    b'u' => {
                        let mut code = 0u32;
                        let mut used = 0;
                        for offset in 0..4 {
                            if let Some(digit) = bytes
                                .get(i + 2 + offset)
                                .and_then(|b| (*b as char).to_digit(16))
                            {
                                code = code * 16 + digit;
                                used = offset + 1;
                            } else {
                                break;
                            }
                        }
                        if let Some(ch) = char::from_u32(code) {
                            value.push(ch);
                        }
                        i += 2 + used;
                        continue;
                    }
                    other => value.push(other as char),
                }
                i += 2;
            }
            b'"' => return (value, i + 1),
            other => {
                value.push(other as char);
                i += 1;
            }
        }
    }
    (value, i)
}

fn parse_flat(text: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let bytes = text.as_bytes();
    let mut i = 0;
    let skip = |bytes: &[u8], mut at: usize| {
        while at < bytes.len() && (bytes[at] as char).is_whitespace() {
            at += 1;
        }
        at
    };
    i = skip(bytes, i);
    if i >= bytes.len() || bytes[i] != b'{' {
        return map;
    }
    i += 1;
    loop {
        i = skip(bytes, i);
        if i >= bytes.len() || bytes[i] == b'}' {
            break;
        }
        if bytes[i] == b',' {
            i += 1;
            continue;
        }
        if bytes[i] != b'"' {
            i += 1;
            continue;
        }
        let (key, next) = read_json_string(bytes, i);
        i = skip(bytes, next);
        if i >= bytes.len() || bytes[i] != b':' {
            break;
        }
        i = skip(bytes, i + 1);
        let value;
        if i < bytes.len() && bytes[i] == b'"' {
            let (text, next) = read_json_string(bytes, i);
            value = text;
            i = next;
        } else {
            let start = i;
            while i < bytes.len() && bytes[i] != b',' && bytes[i] != b'}' {
                i += 1;
            }
            value = String::from_utf8_lossy(&bytes[start..i]).trim().to_string();
        }
        map.insert(key, value);
    }
    map
}

fn escape_json(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other if other < ' ' => out.push_str(&format!("\\u{:04x}", other as u32)),
            other => out.push(other),
        }
    }
    out
}

fn serialize_flat(map: &HashMap<String, String>) -> String {
    let mut keys: Vec<&String> = map.keys().collect();
    keys.sort();
    let body: Vec<String> = keys
        .into_iter()
        .map(|key| format!("\"{}\":\"{}\"", escape_json(key), escape_json(&map[key])))
        .collect();
    format!("{{{}}}\n", body.join(","))
}

struct LogLock {
    path: PathBuf,
}

impl Drop for LogLock {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.path);
    }
}

#[derive(Clone)]
struct Store {
    dir: PathBuf,
}

impl Store {
    fn new() -> Store {
        let dir = std::env::var("VINNET_CORE").unwrap_or_else(|_| CORE_DEFAULT.to_string());
        let store = Store {
            dir: PathBuf::from(dir),
        };
        let _ = fs::create_dir_all(&store.dir);
        store
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    fn read_map(&self, name: &str) -> HashMap<String, String> {
        fs::read_to_string(self.path(name))
            .map(|text| parse_flat(&text))
            .unwrap_or_default()
    }

    fn write_map(&self, name: &str, map: &HashMap<String, String>) -> bool {
        atomic_write(&self.path(name), serialize_flat(map).as_bytes())
    }

    fn update_map(&self, name: &str, change: impl FnOnce(&mut HashMap<String, String>)) -> bool {
        let _lock = self.lock();
        let mut map = self.read_map(name);
        change(&mut map);
        self.write_map(name, &map)
    }

    fn lock(&self) -> Option<FileLock> {
        lock_exclusive(&self.path(".State.lock"))
    }

    fn instance_lock(&self) -> Option<FileLock> {
        lock_exclusive(&self.path(".Daemon.lock"))
    }

    fn pref(&self, id: &str) -> Option<String> {
        let map = self.read_map(PREF_FILE);
        map.get(&format!("Pref:{}", id))
            .or_else(|| map.get(id))
            .cloned()
    }

    fn set_pref(&self, id: &str, value: &str) -> bool {
        self.update_map(PREF_FILE, |map| {
            map.insert(format!("Pref:{}", id), value.to_string());
            map.remove(id);
        })
    }

    fn set_pref_locked(&self, id: &str, value: &str) -> bool {
        let mut map = self.read_map(PREF_FILE);
        map.insert(format!("Pref:{}", id), value.to_string());
        map.remove(id);
        self.write_map(PREF_FILE, &map)
    }

    fn clear_pref(&self, id: &str) -> bool {
        self.update_map(PREF_FILE, |map| {
            map.remove(&format!("Pref:{}", id));
            map.remove(id);
        })
    }

    fn language(&self) -> String {
        self.read_map(PREF_FILE)
            .get("Language")
            .cloned()
            .unwrap_or_else(|| "English".to_string())
    }

    fn profiles(&self) -> HashMap<String, String> {
        self.read_map(PREF_FILE)
            .into_iter()
            .filter_map(|(key, value)| {
                key.strip_prefix("Profile:")
                    .filter(|package| valid_package(package))
                    .map(|package| (package.to_string(), value))
            })
            .filter(|(_, value)| value == "Gaming" || value == "Multitasking")
            .collect()
    }

    fn set_profile(&self, package: &str, profile: &str) -> bool {
        self.update_map(PREF_FILE, |map| {
            let key = format!("Profile:{}", package);
            if profile == "None" {
                map.remove(&key);
            } else {
                map.insert(key, profile.to_string());
            }
        })
    }

    fn log(&self, level: &str, message: &str) {
        let map = self.read_map(PREF_FILE);
        let threshold = level_rank(map.get("LogLevel").map(String::as_str).unwrap_or("Error"));
        if level_rank(level) > threshold {
            return;
        }
        let stamp = stamp_text();
        let lock_path = self.path(&format!("{}.lock", LOG_FILE));
        let mut guard = None;
        for attempt in 0..100 {
            if fs::create_dir(&lock_path).is_ok() {
                guard = Some(LogLock {
                    path: lock_path.clone(),
                });
                break;
            }
            if attempt == 50 {
                let _ = fs::remove_dir(&lock_path);
            }
            thread::sleep(Duration::from_millis(10));
        }
        if guard.is_none() {
            return;
        }
        if let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.path(LOG_FILE))
        {
            let letter = level.chars().next().unwrap_or('I');
            let _ = writeln!(file, "[{}] {} {}", stamp, letter, message);
        }
        self.trim_log(&map);
    }

    fn trim_log(&self, map: &HashMap<String, String>) {
        let cap = match map.get("LogBuffer").map(String::as_str) {
            Some("2k") => 2048,
            Some("8k") => 8192,
            Some("128k") => 131072,
            Some("512k") => 524288,
            _ => 32768,
        };
        let path = self.path(LOG_FILE);
        let Ok(meta) = fs::metadata(&path) else {
            return;
        };
        if meta.len() <= cap as u64 {
            return;
        }
        let Ok(bytes) = fs::read(&path) else {
            return;
        };
        let cut = bytes.len().saturating_sub(cap);
        let begin = bytes[cut..]
            .iter()
            .position(|byte| *byte == b'\n')
            .map(|at| cut + at + 1)
            .unwrap_or(bytes.len());
        let _ = atomic_write(&path, &bytes[begin..]);
    }
}

fn level_rank(level: &str) -> u8 {
    match level {
        "Off" => 0,
        "Info" => 2,
        "Debug" => 3,
        _ => 1,
    }
}

fn atomic_write(path: &Path, data: &[u8]) -> bool {
    let temporary = path.with_extension(format!("tmp{}", std::process::id()));
    let result = (|| -> std::io::Result<()> {
        let mut file = File::create(&temporary)?;
        file.write_all(data)?;
        file.sync_all()?;
        fs::rename(&temporary, path)?;
        if let Some(parent) = path.parent() {
            let _ = File::open(parent).and_then(|dir| dir.sync_all());
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result.is_ok()
}

struct FileLock {
    _file: File,
}

#[cfg(unix)]
fn lock_exclusive(path: &Path) -> Option<FileLock> {
    use std::os::unix::io::AsRawFd;
    unsafe extern "C" {
        fn flock(fd: i32, operation: i32) -> i32;
    }
    const LOCK_EX: i32 = 2;
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(path)
        .ok()?;
    if unsafe { flock(file.as_raw_fd(), LOCK_EX) } != 0 {
        return None;
    }
    Some(FileLock { _file: file })
}

#[cfg(not(unix))]
fn lock_exclusive(path: &Path) -> Option<FileLock> {
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(path)
        .ok()?;
    Some(FileLock { _file: file })
}

#[derive(Clone, Debug)]
enum Prior {
    Value { norm: String, raw: Option<String> },
    Qdisc(Vec<(String, String)>),
}

impl Prior {
    fn encode(&self) -> String {
        match self {
            Prior::Value { norm, raw } => match raw {
                Some(raw) => format!("V|{}|{}", norm, raw),
                None => format!("V|{}|", norm),
            },
            Prior::Qdisc(list) => {
                let body: Vec<String> = list
                    .iter()
                    .map(|(iface, disc)| format!("{}={}", iface, disc))
                    .collect();
                format!("Q|{}", body.join(","))
            }
        }
    }

    fn decode(text: &str) -> Option<Prior> {
        let mut parts = text.splitn(3, '|');
        match parts.next()? {
            "V" => Some(Prior::Value {
                norm: parts.next()?.to_string(),
                raw: parts
                    .next()
                    .filter(|raw| !raw.is_empty())
                    .map(str::to_string),
            }),
            "Q" => {
                let list = parts
                    .next()
                    .unwrap_or("")
                    .split(',')
                    .filter(|entry| !entry.is_empty())
                    .filter_map(|entry| {
                        let (iface, disc) = entry.split_once('=')?;
                        Some((iface.to_string(), disc.to_string()))
                    })
                    .collect();
                Some(Prior::Qdisc(list))
            }
            _ => None,
        }
    }
}

#[derive(Clone, Debug)]
struct Applied {
    id: String,
    prior: Prior,
}

#[derive(Default)]
struct Runtime {
    package: Option<String>,
    profile: Option<String>,
    applied: Vec<Applied>,
}

fn load_runtime(store: &Store) -> Runtime {
    let mut runtime = Runtime::default();
    let text = match fs::read_to_string(store.path("Runtime.state")) {
        Ok(text) => text,
        Err(_) => return runtime,
    };
    for line in text.lines() {
        if let Some(value) = line.strip_prefix("package=") {
            runtime.package = Some(value.to_string());
        } else if let Some(value) = line.strip_prefix("profile=") {
            runtime.profile = Some(value.to_string());
        } else if let Some(value) = line.strip_prefix("apply=") {
            let mut parts = value.splitn(2, '|');
            if let (Some(id), Some(raw)) = (parts.next(), parts.next())
                && let Some(prior) = Prior::decode(raw)
            {
                runtime.applied.push(Applied {
                    id: id.to_string(),
                    prior,
                });
            }
        }
    }
    runtime
}

fn save_runtime(store: &Store, runtime: &Runtime) {
    let mut text = String::new();
    if let Some(package) = &runtime.package {
        text.push_str(&format!("package={}\n", package));
    }
    if let Some(profile) = &runtime.profile {
        text.push_str(&format!("profile={}\n", profile));
    }
    for applied in &runtime.applied {
        text.push_str(&format!(
            "apply={}|{}\n",
            applied.id,
            applied.prior.encode()
        ));
    }
    let _ = atomic_write(&store.path("Runtime.state"), text.as_bytes());
}

const SAMPLE_INTERVAL: Duration = Duration::from_secs(5);
const UI_WINDOW: Duration = Duration::from_secs(20);
const LOSS_WINDOW: usize = 20;

struct Monitor {
    last: Option<Instant>,
    loss: VecDeque<bool>,
    last_values: Option<(i64, i64, usize)>,
    last_write: Option<Instant>,
}

impl Monitor {
    fn new() -> Self {
        Self {
            last: None,
            loss: VecDeque::with_capacity(LOSS_WINDOW),
            last_values: None,
            last_write: None,
        }
    }

    fn heartbeat(&self, store: &Store) -> bool {
        if store.path(".UIHidden").exists() {
            return false;
        }
        fs::metadata(pid_path(store))
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|time| time.elapsed().ok())
            .map(|age| age <= UI_WINDOW)
            .unwrap_or(false)
    }

    fn tick(&mut self, store: &Store) {
        if let Some(last) = self.last {
            if last.elapsed() < SAMPLE_INTERVAL {
                return;
            }
        }
        self.last = Some(Instant::now());
        if !self.heartbeat(store) {
            return;
        }

        let mut rtts: Vec<f64> = Vec::new();
        for host in ["1.1.1.1", "1.0.0.1"] {
            let rtt = ping_once(host);
            self.loss.push_back(rtt.is_some());
            if self.loss.len() > LOSS_WINDOW {
                self.loss.pop_front();
            }
            if let Some(value) = rtt {
                rtts.push(value);
            }
        }

        let failures = self.loss.iter().filter(|ok| !**ok).count();
        let loss = if self.loss.is_empty() {
            0
        } else {
            failures * 100 / self.loss.len()
        };
        if rtts.is_empty() {
            store.log("Debug", "monitor | no reply");
            return;
        }
        let latency = (rtts.iter().sum::<f64>() / rtts.len() as f64).round() as i64;
        let jitter = if rtts.len() > 1 {
            (rtts[1] - rtts[0]).abs().round() as i64
        } else {
            0
        };

        let values = (latency, jitter, loss);
        let due = self
            .last_write
            .map(|at| at.elapsed() >= Duration::from_secs(20))
            .unwrap_or(true);
        if due || self.last_values != Some(values) {
            write_metrics(store, latency, jitter, loss);
            self.last_values = Some(values);
            self.last_write = Some(Instant::now());
        }
        store.log(
            "Debug",
            &format!(
                "monitor | latency {} ms, jitter {} ms, loss {}%",
                latency, jitter, loss
            ),
        );
    }
}

fn write_metrics(store: &Store, latency: i64, jitter: i64, loss: usize) {
    let text = fs::read_to_string(store.path("Data.json")).unwrap_or_default();
    let inner = text
        .find(",\"Latency\"")
        .map(|idx| text[..idx].trim_start_matches('{').to_string())
        .unwrap_or_default();
    let body = if inner.is_empty() {
        String::new()
    } else {
        format!("{},", inner)
    };
    let json = format!(
        "{{{}\"Latency\":{},\"Jitter\":{},\"Loss\":{},\"Timestamp\":{}}}\n",
        body,
        latency,
        jitter,
        loss,
        epoch()
    );
    let _ = atomic_write(&store.path("Data.json"), json.as_bytes());
}

fn ping_once(host: &str) -> Option<f64> {
    let output = Command::new("/system/bin/ping")
        .args(["-c", "1", "-W", "1", host])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let start = text.find("time=")? + 5;
    let rest = &text[start..];
    let end = rest
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(rest.len());
    rest[..end].parse().ok()
}

fn stdout_trim(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn run_command(program: &str, args: &[&str]) -> Option<Output> {
    Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .ok()
}

fn legacy_script(store: &Store) -> PathBuf {
    if let Ok(path) = std::env::var("VINNET_LEGACY") {
        return PathBuf::from(path);
    }
    let core = store.path("service.sh");
    if core.exists() {
        return core;
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let candidate = dir.join("service.sh");
        if candidate.exists() {
            return candidate;
        }
    }
    PathBuf::from("/data/adb/modules/VinNet/service.sh")
}

fn legacy(store: &Store, args: &[&str]) -> Option<Output> {
    let script = legacy_script(store);
    let mut command = Command::new("sh");
    command.arg(script);
    command.env("VINNET_SHELL", "1");
    for arg in args {
        command.arg(arg);
    }
    command.stdin(Stdio::null()).output().ok()
}

fn legacy_ok(store: &Store, args: &[&str]) -> bool {
    legacy(store, args)
        .map(|output| output.status.success())
        .unwrap_or(false)
}

fn legacy_apply(store: &Store, args: &[&str], error: &str) -> Result<(), String> {
    if legacy_ok(store, args) {
        Ok(())
    } else {
        Err(error.to_string())
    }
}

fn real_disc(disc: &str) -> bool {
    disc != "none" && disc != "unknown"
}

fn qdisc_list(store: &Store) -> Vec<(String, String)> {
    let output = match legacy(store, &["qdisc-list"]) {
        Some(output) if output.status.success() => output,
        _ => return Vec::new(),
    };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let iface = parts.next()?.to_string();
            let disc = parts.next()?.to_string();
            if iface == "-" || disc == "-" {
                return None;
            }
            Some((iface, disc))
        })
        .collect()
}

fn read_global_raw(entries: &[(&str, &str, &str)]) -> Option<String> {
    let mut parts = Vec::new();
    for (key, _, _) in entries {
        let output = run_command("settings", &["get", "global", key])?;
        if !output.status.success() {
            return None;
        }
        let value = stdout_trim(&output);
        if value.is_empty() {
            return None;
        }
        parts.push(format!("{}={}", key, value));
    }
    Some(parts.join(";"))
}

fn normalize_global(raw: &str, entries: &[(&str, &str, &str)]) -> String {
    let map: HashMap<&str, &str> = raw
        .split(';')
        .filter_map(|part| part.split_once('='))
        .collect();
    let mut all_on = true;
    let mut all_off = true;
    for (key, on, off) in entries {
        match map.get(key).copied() {
            Some(value) if value == *on => all_off = false,
            Some(value) if value == *off => all_on = false,
            _ => {
                all_on = false;
                all_off = false;
            }
        }
    }
    if all_on {
        "ON".to_string()
    } else if all_off {
        "OFF".to_string()
    } else {
        "MIXED".to_string()
    }
}

fn set_global(entries: &[(&str, &str, &str)], value: &str) -> Result<(), String> {
    for (key, on, off) in entries {
        let raw = if value == "ON" { *on } else { *off };
        let output = run_command("settings", &["put", "global", key, raw])
            .ok_or_else(|| format!("settings unavailable for {}", key))?;
        if !output.status.success() {
            let error = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(format!("settings {} failed: {}", key, error));
        }
    }
    Ok(())
}

fn live_state(store: &Store, id: &str) -> Option<String> {
    let tweak = find_tweak(id)?;
    match tweak.kind {
        Kind::Global(entries) => {
            let raw = read_global_raw(entries)?;
            Some(normalize_global(&raw, entries))
        }
        Kind::Qdisc => {
            let list = qdisc_list(store);
            let mut current: Option<String> = None;
            for (_, disc) in list {
                if !real_disc(&disc) {
                    continue;
                }
                match &current {
                    None => current = Some(disc),
                    Some(value) if *value != disc => return Some("MIXED".to_string()),
                    _ => {}
                }
            }
            current
        }
        Kind::Legacy => {
            let output = legacy(store, &["state", id])?;
            if !output.status.success() {
                return None;
            }
            let value = stdout_trim(&output);
            if value.is_empty() { None } else { Some(value) }
        }
    }
}

fn capture_prior(store: &Store, id: &str) -> Option<Prior> {
    let tweak = find_tweak(id)?;
    match tweak.kind {
        Kind::Qdisc => {
            let list = qdisc_list(store);
            if list.is_empty() {
                None
            } else {
                Some(Prior::Qdisc(list))
            }
        }
        Kind::Global(entries) => {
            let raw = read_global_raw(entries)?;
            Some(Prior::Value {
                norm: normalize_global(&raw, entries),
                raw: Some(raw),
            })
        }
        Kind::Legacy => live_state(store, id).map(|norm| Prior::Value { norm, raw: None }),
    }
}

fn apply_tweak(store: &Store, id: &str, value: &str, target: &str) -> Result<(), String> {
    let tweak = find_tweak(id).ok_or_else(|| "unknown tweak".to_string())?;
    match tweak.kind {
        Kind::Qdisc => legacy_apply(
            store,
            &["raw", "QDISC", value, target],
            "tc rejected the discipline",
        ),
        Kind::Global(entries) => set_global(entries, value),
        Kind::Legacy => legacy_apply(store, &["raw", id, value, target], "apply command failed"),
    }
}

fn restore_prior(store: &Store, id: &str, prior: &Prior) -> Result<(), String> {
    match prior {
        Prior::Qdisc(list) => {
            for (iface, disc) in list {
                if !real_disc(disc) {
                    continue;
                }
                if !legacy_ok(store, &["raw", "QDISC", disc, iface]) {
                    return Err(format!("restore {} on {} failed", disc, iface));
                }
            }
            Ok(())
        }
        Prior::Value { norm, raw } => match raw {
            Some(raw) => {
                for part in raw.split(';') {
                    let (key, value) = part
                        .split_once('=')
                        .ok_or_else(|| "bad stored value".to_string())?;
                    let output = if value == "null" {
                        run_command("settings", &["delete", "global", key])
                    } else {
                        run_command("settings", &["put", "global", key, value])
                    }
                    .ok_or_else(|| "settings unavailable".to_string())?;
                    if !output.status.success() {
                        return Err(format!("restore {} failed", key));
                    }
                }
                Ok(())
            }
            None => legacy_apply(store, &["raw", id, norm, "all"], "restore command failed"),
        },
    }
}

fn verify_tweak(store: &Store, id: &str, value: &str) -> bool {
    live_state(store, id).as_deref() == Some(value)
}

fn verify_prior(store: &Store, id: &str, prior: &Prior) -> bool {
    match prior {
        Prior::Qdisc(expected) => {
            let current = qdisc_list(store);
            expected.iter().all(|(iface, disc)| {
                if !real_disc(disc) {
                    return true;
                }
                current
                    .iter()
                    .find(|(name, _)| name == iface)
                    .map(|(_, value)| value == disc)
                    .unwrap_or(true)
            })
        }
        Prior::Value { norm, .. } => live_state(store, id).as_deref() == Some(norm.as_str()),
    }
}

fn baseline_path(store: &Store) -> PathBuf {
    store.path("Baseline.state")
}

fn record_baseline(store: &Store, id: &str, prior: &Prior) {
    let path = baseline_path(store);
    if let Ok(text) = fs::read_to_string(&path)
        && text
            .lines()
            .any(|line| line.starts_with(&format!("{}|", id)))
    {
        return;
    }
    let mut file = match OpenOptions::new().create(true).append(true).open(&path) {
        Ok(file) => file,
        Err(_) => return,
    };
    let _ = writeln!(file, "{}|{}", id, prior.encode());
}

fn baseline_show(store: &Store) {
    match fs::read_to_string(baseline_path(store)) {
        Ok(text) => print!("{}", text),
        Err(_) => println!("EMPTY"),
    }
}

fn usable_package(package: &str) -> bool {
    valid_package(package) && !transient_package(package)
}

fn transient_package(package: &str) -> bool {
    matches!(
        package,
        "com.android.systemui"
            | "com.android.permissioncontroller"
            | "com.google.android.permissioncontroller"
            | "com.android.inputmethod.latin"
    )
}

fn valid_package(package: &str) -> bool {
    !package.is_empty()
        && package.len() <= 128
        && package.contains('.')
        && package
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'_')
}

fn package_from_text(text: &str) -> Option<String> {
    for token in text.split(|ch: char| {
        ch.is_whitespace() || matches!(ch, ',' | '[' | ']' | '{' | '}' | '"' | '(' | ')')
    }) {
        if let Some((package, _)) = token.split_once('/')
            && valid_package(package)
        {
            return Some(package.to_string());
        }
    }
    None
}

fn top_package() -> Option<String> {
    if let Some(output) = run_command("dumpsys", &["activity", "activities"])
        && output.status.success()
    {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            if (line.contains("topResumedActivity")
                || line.contains("mResumedActivity")
                || line.contains("topVisibleActivity"))
                && let Some(package) = package_from_text(line)
            {
                return Some(package);
            }
        }
    }
    if let Some(output) = run_command("dumpsys", &["window", "windows"])
        && output.status.success()
    {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            if (line.contains("mCurrentFocus") || line.contains("mFocusedApp"))
                && let Some(package) = package_from_text(line)
            {
                return Some(package);
            }
        }
    }
    None
}

fn screen_on() -> bool {
    if let Some(output) = run_command("dumpsys", &["power"]) {
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            if line.contains("Display Power") || line.contains("mWakefulness=") {
                if line.contains("state=OFF") || line.contains("Asleep") {
                    return false;
                }
                if line.contains("state=ON") || line.contains("Awake") {
                    return true;
                }
            }
        }
    }
    true
}

enum Event {
    Foreground(String),
    Resume,
    Screen(bool),
}

fn parse_event(line: &str) -> Option<Event> {
    if line.contains("screen_toggled:") {
        let value = line.rsplit(':').next().unwrap_or("").trim();
        return Some(Event::Screen(value != "0"));
    }
    if line.contains("am_focused_activity")
        || line.contains("am_resume_activity")
        || line.contains("wm_on_resume_called")
    {
        return Some(match package_from_text(line) {
            Some(package) => Event::Foreground(package),
            None => Event::Resume,
        });
    }
    None
}

fn spawn_logcat(sender: mpsc::Sender<String>) -> Option<Child> {
    let mut child = Command::new("logcat")
        .args([
            "-b",
            "events",
            "-s",
            "am_focused_activity:V",
            "am_resume_activity:V",
            "wm_on_resume_called:V",
            "screen_toggled:V",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if sender.send(line).is_err() {
                break;
            }
        }
    });
    Some(child)
}

fn toast_text(store: &Store, profile: &str) -> String {
    let indonesian = store.language() == "Indonesian";
    match (profile, indonesian) {
        ("Gaming", true) => "Profil Gaming diterapkan".to_string(),
        ("Multitasking", true) => "Profil Multitasking diterapkan".to_string(),
        ("Gaming", false) => "Gaming profile applied".to_string(),
        ("Multitasking", false) => "Multitasking profile applied".to_string(),
        (_, true) => "Profil None diterapkan".to_string(),
        (_, false) => "None profile applied".to_string(),
    }
}

const OVERLAY_PACKAGE: &str = "org.VinNet.Toast";

fn overlay_apk() -> Option<PathBuf> {
    let output = Command::new("/system/bin/pm")
        .args(["path", OVERLAY_PACKAGE])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let path = PathBuf::from(text.lines().next()?.trim().strip_prefix("package:")?);
    if path.exists() { Some(path) } else { None }
}

static OVERLAY_READY: AtomicBool = AtomicBool::new(false);
static OVERLAY_PROBED_AT: AtomicU64 = AtomicU64::new(0);

fn probe_overlay_ready() {
    if OVERLAY_READY.load(Ordering::Relaxed) {
        return;
    }
    let now = epoch();
    let last = OVERLAY_PROBED_AT.load(Ordering::Relaxed);
    if last != 0 && now.saturating_sub(last) < 30 {
        return;
    }
    OVERLAY_PROBED_AT.store(now, Ordering::Relaxed);
    let ready = Command::new("/system/bin/pm")
        .args(["path", OVERLAY_PACKAGE])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false);
    OVERLAY_READY.store(ready, Ordering::Relaxed);
}

fn wait_bounded(mut child: Child, limit: Duration) {
    let deadline = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return;
            }
        }
    }
}

fn quiet_overlay_notification() {
    let Some(apk) = overlay_apk() else {
        return;
    };
    let child = match Command::new("/system/bin/app_process")
        .arg("/system/bin")
        .arg("org.VinNet.Toast.Quiet")
        .env("CLASSPATH", apk)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(_) => return,
    };
    wait_bounded(child, Duration::from_millis(1500));
}

fn warm_toast(store: &Store) {
    let started = Instant::now();
    probe_overlay_ready();
    quiet_overlay_notification();
    let mut warm = Command::new("/system/bin/am");
    warm.args(["broadcast", "-a", "org.VinNet.Toast.WARM"])
        .args(["-n", "org.VinNet.Toast/.ToastReceiver"])
        .arg("--include-stopped-packages")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Ok(child) = warm.spawn() {
        wait_bounded(child, Duration::from_millis(2000));
    }
    let elapsed = started.elapsed();
    if elapsed >= Duration::from_millis(300) {
        store.log(
            "Info",
            &format!("toast | prewarm {}ms", elapsed.as_millis()),
        );
    }
}

fn show_toast(store: &Store, text: &str, profile: &str) {
    if !OVERLAY_READY.load(Ordering::Relaxed) {
        store.log(
            "Error",
            &format!(
                "toast | {} not installed, skipped: {}",
                OVERLAY_PACKAGE, text
            ),
        );
        return;
    }
    store.log("Info", &format!("toast | {}", text));
    let mut command = Command::new("/system/bin/am");
    command
        .arg("broadcast")
        .args(["-a", "org.VinNet.Toast.SHOW"])
        .args(["-n", "org.VinNet.Toast/.ToastReceiver"])
        .arg("--include-stopped-packages")
        .args(["--es", "text"])
        .arg(text)
        .args(["--es", "profile"])
        .arg(profile)
        .args(["--ei", "ms"])
        .arg(TOAST_MS)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    match command.spawn() {
        Ok(mut child) => {
            thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Err(error) => store.log("Error", &format!("toast | am failed: {}", error)),
    }
}

struct Pending {
    profile: Option<String>,
    package: String,
    deadline: Instant,
}

struct Engine {
    store: Store,
    profiles: HashMap<String, String>,
    runtime: Runtime,
    front: Option<String>,
    pending: Option<Pending>,
    warm_at: Option<Instant>,
    resolve_at: Option<Instant>,
    resolve_due: bool,
    screen_on: bool,
}

impl Engine {
    fn new(store: Store) -> Engine {
        Engine {
            profiles: store.profiles(),
            runtime: load_runtime(&store),
            store,
            front: None,
            pending: None,
            warm_at: None,
            resolve_at: None,
            resolve_due: false,
            screen_on: true,
        }
    }

    fn run(&mut self) {
        self.store.log(
            "Info",
            &format!(
                "daemon started | pid {} | mapped apps {}",
                std::process::id(),
                self.profiles.len()
            ),
        );
        if !self.runtime.applied.is_empty() {
            self.revert_guarded();
            self.store
                .log("Info", "recovered previous session, tweaks restored");
        }
        self.screen_on = screen_on();
        probe_overlay_ready();
        if self.screen_on {
            self.resolve();
        }

        let mut logcat: Option<Child> = None;
        let mut receiver: Option<Receiver<String>> = None;
        let mut retry_at = Instant::now();
        let mut map_mtime = fs::metadata(self.store.path(PREF_FILE))
            .and_then(|meta| meta.modified())
            .ok();
        let mut map_checked = Instant::now();
        let mut monitor = Monitor::new();

        loop {
            monitor.tick(&self.store);
            if map_checked.elapsed() >= Duration::from_secs(5) {
                map_checked = Instant::now();
                let mtime = fs::metadata(self.store.path(PREF_FILE))
                    .and_then(|meta| meta.modified())
                    .ok();
                if mtime != map_mtime {
                    map_mtime = mtime;
                    let next = self.store.profiles();
                    if next != self.profiles {
                        self.profiles = next;
                        self.store.log(
                            "Info",
                            &format!("profiles reloaded | {}", self.profiles.len()),
                        );
                        if let Some(top) = top_package().filter(|package| usable_package(package)) {
                            self.front = None;
                            self.foreground(top);
                        }
                    }
                }
            }

            if self.profiles.is_empty() {
                self.pending = None;
                self.front = None;
                self.revert_guarded();
                if let Some(mut child) = logcat.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                receiver = None;
                thread::sleep(Duration::from_secs(2));
                continue;
            }

            if logcat.is_none() && Instant::now() >= retry_at {
                let (sender, incoming) = mpsc::channel();
                match spawn_logcat(sender) {
                    Some(child) => {
                        logcat = Some(child);
                        receiver = Some(incoming);
                        self.store
                            .log("Info", "foreground detector | logcat events");
                    }
                    None => {
                        retry_at = Instant::now() + RETRY_LOGCAT;
                        self.store
                            .log("Error", "foreground detector | logcat unavailable, polling");
                    }
                }
            }

            if let Some(child) = logcat.as_mut()
                && let Ok(Some(_)) = child.try_wait()
            {
                logcat = None;
                receiver = None;
                retry_at = Instant::now() + RETRY_LOGCAT;
            }

            if let Some(incoming) = &receiver {
                let wait = if self.pending.is_some() || self.resolve_due {
                    Duration::from_millis(200)
                } else {
                    Duration::from_millis(2000)
                };
                match incoming.recv_timeout(wait) {
                    Ok(line) => {
                        if let Some(event) = parse_event(&line) {
                            self.handle_event(event);
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => {
                        if let Some(mut child) = logcat.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                        receiver = None;
                        retry_at = Instant::now() + Duration::from_secs(5);
                    }
                }
            } else {
                thread::sleep(Duration::from_millis(500));
            }

            if self.screen_on && self.resolve_due {
                let free = self
                    .resolve_at
                    .map(|at| at.elapsed() >= RESOLVE_GAP)
                    .unwrap_or(true);
                if free {
                    self.resolve();
                }
            }

            if let Some(deadline) = self.pending.as_ref().map(|pending| pending.deadline)
                && Instant::now() >= deadline
                && let Some(pending) = self.pending.take()
                && self.screen_on
            {
                self.commit(pending);
            }
        }
    }

    fn handle_event(&mut self, event: Event) {
        match event {
            Event::Screen(true) => {
                if !self.screen_on {
                    self.screen_on = true;
                    self.store.log("Info", "screen on, detection resumed");
                    self.front = None;
                    self.resolve();
                }
            }
            Event::Screen(false) => {
                if self.screen_on {
                    self.screen_on = false;
                    self.pending = None;
                    self.store.log("Info", "screen off, detection paused");
                    self.revert_guarded();
                    self.front = None;
                }
            }
            Event::Foreground(package) => {
                if !self.screen_on {
                    return;
                }
                self.foreground(package);
            }
            Event::Resume => {
                if !self.screen_on {
                    return;
                }
                if let Some(at) = self.resolve_at
                    && at.elapsed() < RESOLVE_GAP
                {
                    self.resolve_due = true;
                    return;
                }
                self.resolve();
            }
        }
    }

    fn resolve(&mut self) {
        self.resolve_at = Some(Instant::now());
        self.resolve_due = false;
        if let Some(package) = top_package() {
            self.foreground(package);
        }
    }

    fn foreground(&mut self, package: String) {
        if !self.screen_on {
            return;
        }
        if !usable_package(&package) {
            return;
        }
        if self.front.as_deref() == Some(package.as_str()) {
            return;
        }
        self.front = Some(package.clone());
        let desired = self.profiles.get(&package).cloned();
        self.want(desired, package);
    }

    fn want(&mut self, desired: Option<String>, package: String) {
        if desired == self.runtime.profile {
            self.pending = None;
            return;
        }
        if matches!(&self.pending, Some(pending) if pending.profile == desired) {
            return;
        }
        self.warm(desired.is_some() || self.runtime.profile.is_some());
        self.pending = Some(Pending {
            profile: desired,
            package,
            deadline: Instant::now() + SETTLE,
        });
    }

    fn commit(&mut self, pending: Pending) {
        let (package, desired) = match top_package().filter(|package| usable_package(package)) {
            Some(package) => {
                let desired = self.profiles.get(&package).cloned();
                (package, desired)
            }
            None => (pending.package, pending.profile),
        };
        self.front = Some(package.clone());
        if desired == self.runtime.profile {
            return;
        }
        self.assess(&package, true);
    }

    fn warm(&mut self, wanted: bool) {
        if !wanted {
            return;
        }
        if let Some(at) = self.warm_at
            && at.elapsed() < Duration::from_secs(1)
        {
            return;
        }
        self.warm_at = Some(Instant::now());
        let store = self.store.clone();
        thread::spawn(move || warm_toast(&store));
    }

    fn assess(&mut self, package: &str, toast: bool) {
        if !usable_package(package) {
            return;
        }
        if self.profiles.is_empty() {
            return;
        }
        let desired = self.profiles.get(package).cloned();
        let current = self.runtime.profile.clone();

        if desired.is_some() && desired == current {
            if self.runtime.package.as_deref() != Some(package) {
                self.runtime.package = Some(package.to_string());
                save_runtime(&self.store, &self.runtime);
                if toast {
                    show_toast(
                        &self.store,
                        &toast_text(&self.store, current.as_deref().unwrap_or("")),
                        current.as_deref().unwrap_or(""),
                    );
                }
            }
            return;
        }

        let had_profile = current.is_some();
        if toast {
            match desired.as_deref() {
                Some(profile) => {
                    show_toast(&self.store, &toast_text(&self.store, profile), profile)
                }
                None if had_profile => {
                    show_toast(&self.store, &toast_text(&self.store, "None"), "None")
                }
                None => {}
            }
        }
        {
            let _lock = self.store.lock();
            if !self.runtime.applied.is_empty() {
                self.revert_locked();
            }
            match desired {
                Some(ref profile) => {
                    let applied = self.apply_class(profile);
                    self.runtime.profile = Some(profile.clone());
                    self.runtime.package = Some(package.to_string());
                    save_runtime(&self.store, &self.runtime);
                    self.store.log(
                        "Info",
                        &format!(
                            "profile {} applied for {} | {} tweaks",
                            profile, package, applied
                        ),
                    );
                }
                None => {
                    self.runtime.profile = None;
                    self.runtime.package = None;
                    save_runtime(&self.store, &self.runtime);
                    if had_profile {
                        self.store
                            .log("Info", &format!("profile cleared for {}", package));
                    }
                }
            }
        }
    }

    fn apply_class(&mut self, profile: &str) -> usize {
        let mut applied = 0;
        for tweak in TWEAKS {
            if tweak.class.as_str() != profile {
                continue;
            }
            let value = match self.store.pref(tweak.id) {
                Some(value) => value,
                None => continue,
            };
            if !value_allowed(tweak.id, &value) {
                self.store.log(
                    "Error",
                    &format!("{} | invalid preference {}", tweak.id, value),
                );
                continue;
            }
            let prior = match capture_prior(&self.store, tweak.id) {
                Some(prior) => prior,
                None => {
                    self.store.log(
                        "Error",
                        &format!("{} | current state unreadable, skipped", tweak.id),
                    );
                    continue;
                }
            };
            record_baseline(&self.store, tweak.id, &prior);
            self.runtime.applied.push(Applied {
                id: tweak.id.to_string(),
                prior: prior.clone(),
            });
            save_runtime(&self.store, &self.runtime);

            match apply_tweak(&self.store, tweak.id, &value, "all") {
                Ok(()) => {
                    if verify_tweak(&self.store, tweak.id, &value) {
                        applied += 1;
                        self.store
                            .log("Info", &format!("{} | {} applied", tweak.id, value));
                    } else {
                        self.store.log(
                            "Error",
                            &format!(
                                "{} | {} not verified (live {:?})",
                                tweak.id,
                                value,
                                live_state(&self.store, tweak.id)
                            ),
                        );
                    }
                }
                Err(error) => {
                    self.store.log(
                        "Error",
                        &format!("{} | {} failed: {}", tweak.id, value, error),
                    );
                }
            }
        }
        applied
    }

    fn revert_guarded(&mut self) {
        if self.runtime.applied.is_empty() {
            return;
        }
        let _lock = self.store.lock();
        self.revert_locked();
    }

    fn revert_locked(&mut self) {
        let applied = std::mem::take(&mut self.runtime.applied);
        for entry in applied.iter().rev() {
            match restore_prior(&self.store, &entry.id, &entry.prior) {
                Ok(()) => {
                    if !verify_prior(&self.store, &entry.id, &entry.prior) {
                        self.store
                            .log("Error", &format!("{} | restore not verified", entry.id));
                    }
                }
                Err(error) => self.store.log(
                    "Error",
                    &format!("{} | restore failed: {}", entry.id, error),
                ),
            }
        }
        self.runtime.profile = None;
        self.runtime.package = None;
        save_runtime(&self.store, &self.runtime);
    }
}

fn epoch() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or(0)
}

static ZONE_OFFSET: OnceLock<i64> = OnceLock::new();

fn zone_offset() -> i64 {
    *ZONE_OFFSET.get_or_init(|| {
        let text = Command::new("/system/bin/date")
            .arg("+%z")
            .stdin(Stdio::null())
            .output()
            .ok()
            .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
            .unwrap_or_default();
        let bytes = text.as_bytes();
        if bytes.len() != 5 {
            return 0;
        }
        let sign = if bytes[0] == b'-' { -1 } else { 1 };
        let hours: i64 = text[1..3].parse().unwrap_or(0);
        let minutes: i64 = text[3..5].parse().unwrap_or(0);
        sign * (hours * 3600 + minutes * 60)
    })
}

fn stamp_text() -> String {
    let now = epoch() as i64 + zone_offset();
    let days = now.div_euclid(86400);
    let secs = now.rem_euclid(86400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        year,
        month,
        day,
        secs / 3600,
        (secs % 3600) / 60,
        secs % 60
    )
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

fn pid_path(store: &Store) -> PathBuf {
    store.path(PID_FILE)
}

fn daemon_pid(store: &Store) -> Option<u32> {
    let text = fs::read_to_string(pid_path(store)).ok()?;
    let pid: u32 = text.trim().parse().ok()?;
    if pid == 0 {
        return None;
    }
    let proc_dir = PathBuf::from(format!("/proc/{}", pid));
    if !proc_dir.exists() {
        return None;
    }
    if let Ok(cmdline) = fs::read(proc_dir.join("cmdline")) {
        return String::from_utf8_lossy(&cmdline)
            .contains("VinNet")
            .then_some(pid);
    }
    Some(pid)
}

fn write_pid(store: &Store) {
    let _ = atomic_write(
        &pid_path(store),
        format!("{}\n", std::process::id()).as_bytes(),
    );
}

fn wait_boot() {
    for _ in 0..120 {
        if let Some(output) = run_command("getprop", &["sys.boot_completed"]) {
            if stdout_trim(&output) == "1" {
                return;
            }
        } else {
            return;
        }
        thread::sleep(Duration::from_secs(1));
    }
}

fn start_daemon(store: &Store) -> bool {
    if daemon_pid(store).is_some() {
        println!("OK");
        return true;
    }
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(error) => {
            println!("FAIL:{}", error);
            return false;
        }
    };
    let log_path = store.path(LOG_FILE);
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .ok();
    let stderr = file.as_ref().and_then(|handle| handle.try_clone().ok());
    let mut command = Command::new(&exe);
    command
        .arg("run")
        .stdin(Stdio::null())
        .stdout(file.map(Stdio::from).unwrap_or_else(Stdio::null))
        .stderr(stderr.map(Stdio::from).unwrap_or_else(Stdio::null));
    #[cfg(unix)]
    command.process_group(0);
    let spawned = command.spawn().is_ok();
    if !spawned {
        println!("FAIL:spawn");
        return false;
    }
    for _ in 0..40 {
        thread::sleep(Duration::from_millis(100));
        if daemon_pid(store).is_some() {
            println!("OK");
            return true;
        }
    }
    println!("FAIL:not-started");
    false
}

fn run_daemon(store: Store) {
    let _instance = match store.instance_lock() {
        Some(lock) => lock,
        None => {
            println!("ALREADY_RUNNING");
            return;
        }
    };
    write_pid(&store);
    wait_boot();
    loop {
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut engine = Engine::new(store.clone());
            engine.run();
        }));
        if outcome.is_ok() {
            return;
        }
        store.log("Error", "daemon restarted after a panic");
        thread::sleep(Duration::from_secs(1));
    }
}

fn cmd_status(store: &Store) {
    match daemon_pid(store) {
        Some(pid) => println!("{}", pid),
        None => {
            let _ = fs::remove_file(pid_path(store));
            println!("STOPPED");
        }
    }
}

fn cmd_profile(store: &Store, args: &[String]) {
    match args.first().map(String::as_str) {
        Some("get") => {
            let profiles = store.profiles();
            let mut entries: Vec<_> = profiles.into_iter().collect();
            entries.sort();
            for (package, profile) in entries {
                println!("{}={}", package, profile);
            }
        }
        Some("set") if args.len() >= 3 => {
            let package = args[1].trim();
            let profile = args[2].trim();
            if !valid_package(package) {
                println!("FAIL:invalid package");
                return;
            }
            if profile != "Gaming" && profile != "Multitasking" && profile != "None" {
                println!("FAIL:invalid profile");
                return;
            }
            if store.set_profile(package, profile) {
                println!("OK");
            } else {
                println!("FAIL:save");
            }
        }
        Some("clear") if args.len() >= 2 => {
            let package = args[1].trim();
            if !valid_package(package) {
                println!("FAIL:invalid package");
                return;
            }
            println!(
                "{}",
                if store.set_profile(package, "None") {
                    "OK"
                } else {
                    "FAIL:save"
                }
            );
        }
        _ => println!(
            "usage: profile get | set <package> <Gaming|Multitasking|None> | clear <package>"
        ),
    }
}

fn test_tweak(store: &Store, id: &str, value: &str) -> String {
    if find_tweak(id).is_none() {
        return "FAIL:unknown tweak".to_string();
    }
    if !value_allowed(id, value) {
        return "FAIL:invalid value".to_string();
    }
    let _lock = match store.lock() {
        Some(lock) => lock,
        None => return "FAIL:lock".to_string(),
    };

    let prior = match capture_prior(store, id) {
        Some(prior) => prior,
        None => return "FAIL:current state unreadable".to_string(),
    };
    record_baseline(store, id, &prior);

    if let Err(error) = apply_tweak(store, id, value, "all") {
        let _ = restore_prior(store, id, &prior);
        return format!("FAIL:{}", error);
    }
    thread::sleep(Duration::from_millis(300));

    if !verify_tweak(store, id, value) {
        let live = live_state(store, id).unwrap_or_else(|| "unreadable".to_string());
        let _ = restore_prior(store, id, &prior);
        return format!("FAIL:system reports {} instead of {}", live, value);
    }
    if !store.set_pref_locked(id, value) {
        let _ = restore_prior(store, id, &prior);
        return "FAIL:save".to_string();
    }
    "OK".to_string()
}

fn cmd_pref(store: &Store, args: &[String]) {
    match args.first().map(String::as_str) {
        Some("get") if args.len() >= 2 => {
            println!("{}", store.pref(&args[1]).unwrap_or_default());
        }
        Some("set") if args.len() >= 3 => {
            if !value_allowed(&args[1], &args[2]) {
                println!("FAIL:invalid value");
                return;
            }
            println!(
                "{}",
                if store.set_pref(&args[1], &args[2]) {
                    "OK"
                } else {
                    "FAIL:save"
                }
            );
        }
        Some("clear") if args.len() >= 2 => {
            println!(
                "{}",
                if store.clear_pref(&args[1]) {
                    "OK"
                } else {
                    "FAIL:save"
                }
            );
        }
        Some("test") if args.len() >= 3 => {
            let id = args[1].clone();
            let value = args[2].clone();
            if find_tweak(&id).is_none() || !value_allowed(&id, &value) {
                println!("FAIL:invalid request");
                return;
            }
            let result = if matches!(find_tweak(&id).map(|tweak| tweak.kind), Some(Kind::Legacy)) {
                let prior = capture_prior(store, &id);
                let output = match legacy(store, &["test-tweak", &id, &value]) {
                    Some(output) if output.status.success() => stdout_trim(&output),
                    Some(output) => {
                        let error = String::from_utf8_lossy(&output.stderr).trim().to_string();
                        format!(
                            "FAIL:{}",
                            if error.is_empty() {
                                "shell test"
                            } else {
                                &error
                            }
                        )
                    }
                    None => "FAIL:shell test".to_string(),
                };
                if let Some(prior) = prior {
                    let _ = restore_prior(store, &id, &prior);
                }
                output
            } else {
                test_tweak(store, &id, &value)
            };
            println!("{}", result);
        }
        _ => println!("usage: pref get <id> | set <id> <value> | clear <id> | test <id> <value>"),
    }
}

fn safe_boot_value(value: &str) -> String {
    value.replace('\r', "").replace('\n', " ")
}

fn cmd_bootstrap(store: &Store) {
    let mut profiles: Vec<_> = store.profiles().into_iter().collect();
    profiles.sort();
    for (package, profile) in profiles {
        println!("PROFILE:{}={}", package, safe_boot_value(&profile));
    }

    let map = store.read_map(PREF_FILE);
    let mut preferences: Vec<(String, String)> = Vec::new();
    for (key, value) in &map {
        if let Some(id) = key.strip_prefix("Pref:") {
            preferences.push((id.to_string(), value.clone()));
        }
    }
    for tweak in TWEAKS {
        if preferences.iter().any(|(id, _)| id == tweak.id) {
            continue;
        }
        if let Some(value) = map.get(tweak.id) {
            preferences.push((tweak.id.to_string(), value.clone()));
        }
    }
    preferences.sort();
    for (id, value) in preferences {
        println!("PREF:{}={}", id, safe_boot_value(&value));
    }
}

fn cmd_tweaks() {
    for tweak in TWEAKS {
        println!("{}={}", tweak.id, tweak.class.as_str());
    }
}

fn cmd_log(store: &Store, args: &[String]) {
    let count: usize = args
        .first()
        .and_then(|value| value.parse().ok())
        .unwrap_or(60);
    match fs::read_to_string(store.path(LOG_FILE)) {
        Ok(text) => {
            let lines: Vec<&str> = text.lines().collect();
            let start = lines.len().saturating_sub(count);
            for line in &lines[start..] {
                println!("{}", line);
            }
        }
        Err(_) => println!("EMPTY"),
    }
}

fn cmd_stop(store: &Store) {
    if let Some(pid) = daemon_pid(store) {
        let _ = Command::new("kill")
            .arg("-TERM")
            .arg(pid.to_string())
            .status();
        for _ in 0..30 {
            thread::sleep(Duration::from_millis(100));
            if daemon_pid(store).is_none() {
                break;
            }
        }
        let _ = fs::remove_file(pid_path(store));
    }
    let runtime = load_runtime(store);
    if !runtime.applied.is_empty() {
        let lock = store.lock();
        let mut engine = Engine::new(store.clone());
        engine.runtime = runtime;
        engine.revert_locked();
        drop(lock);
    }
    println!("OK");
}

fn cmd_revert(store: &Store) {
    let lock = store.lock();
    let mut engine = Engine::new(store.clone());
    engine.revert_locked();
    drop(lock);
    println!("OK");
}

fn cmd_state(store: &Store) {
    let runtime = load_runtime(store);
    println!("pid={:?}", daemon_pid(store));
    println!("package={}", runtime.package.unwrap_or_default());
    println!("profile={}", runtime.profile.unwrap_or_default());
    println!("applied={}", runtime.applied.len());
    for applied in &runtime.applied {
        println!("  {} | {:?}", applied.id, applied.prior);
    }
    println!("profiles={}", store.profiles().len());
}

fn usage() {
    println!("VinNet {}", env!("CARGO_PKG_VERSION"));
    println!("  start | stop | status | run");
    println!("  bootstrap");
    println!("  profile get | set <package> <Gaming|Multitasking|None> | clear <package>");
    println!("  pref get <id> | set <id> <value> | clear <id> | test <id> <value>");
    println!("  tweaks | foreground | state | revert | log [lines] | baseline");
    println!("  toast <message>");
}

fn main() {
    let store = Store::new();
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("run") => run_daemon(store),
        Some("start") => {
            start_daemon(&store);
        }
        Some("stop") => cmd_stop(&store),
        Some("status") => cmd_status(&store),
        Some("foreground") => match top_package() {
            Some(package) => println!("{}", package),
            None => println!("—"),
        },
        Some("bootstrap") => cmd_bootstrap(&store),
        Some("profile") => cmd_profile(&store, &args[1..]),
        Some("pref") => cmd_pref(&store, &args[1..]),
        Some("tweaks") => cmd_tweaks(),
        Some("toast") if args.len() >= 2 => {
            probe_overlay_ready();
            quiet_overlay_notification();
            show_toast(&store, &args[1..].join(" "), "");
            println!("OK");
        }
        Some("log") => cmd_log(&store, &args[1..]),
        Some("state") => cmd_state(&store),
        Some("revert") => cmd_revert(&store),
        Some("baseline") => baseline_show(&store),
        Some("version") => println!("VinNet {} ({})", env!("CARGO_PKG_VERSION"), epoch()),
        _ => usage(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_round_trip() {
        let text = "{\"A\":\"ON\",\"B\":\"quote \\\" and \\\\ slash\",\"C\":\"line\\nbreak\"}";
        let map = parse_flat(text);
        assert_eq!(map.get("A").map(String::as_str), Some("ON"));
        assert_eq!(
            map.get("B").map(String::as_str),
            Some("quote \" and \\ slash")
        );
        assert_eq!(map.get("C").map(String::as_str), Some("line\nbreak"));
        let again = parse_flat(&serialize_flat(&map));
        assert_eq!(map, again);
    }

    #[test]
    fn json_escapes_control_characters() {
        let mut map = HashMap::new();
        map.insert("K".to_string(), "bell\u{7} end".to_string());
        let text = serialize_flat(&map);
        assert!(text.contains("\\u0007"), "{}", text);
        assert_eq!(parse_flat(&text), map);
    }

    #[test]
    fn json_tolerates_numbers_and_trailing_comma() {
        let map = parse_flat("{\"PID\":123,\"X\":\"y\",}");
        assert_eq!(map.get("PID").map(String::as_str), Some("123"));
        assert_eq!(map.get("X").map(String::as_str), Some("y"));
    }

    #[test]
    fn package_parsing() {
        assert_eq!(
            package_from_text("I am_focused_activity: [0,com.miHoYo.GenshinImpact/.Main]"),
            Some("com.miHoYo.GenshinImpact".to_string())
        );
        assert_eq!(
            package_from_text("  topResumedActivity=ActivityRecord{1 u0 com.foo/.Main t12}"),
            Some("com.foo".to_string())
        );
        assert_eq!(package_from_text("screen_toggled: 0"), None);
        assert!(!valid_package("no-dot"));
        assert!(valid_package("com.foo_bar"));
    }

    #[test]
    fn prior_round_trip() {
        let value = Prior::Value {
            norm: "ON".into(),
            raw: Some("ble_scan_always_enabled=1".into()),
        };
        assert_eq!(
            Prior::decode(&value.encode()).unwrap().encode(),
            value.encode()
        );
        let qdisc = Prior::Qdisc(vec![("wlan0".into(), "cake".into())]);
        assert_eq!(
            Prior::decode(&qdisc.encode()).unwrap().encode(),
            qdisc.encode()
        );
    }

    #[test]
    fn global_normalization() {
        let entries = &[
            ("network_avoid_bad_wifi", "0", "1"),
            ("mobile_data_always_on", "0", "1"),
        ];
        assert_eq!(
            normalize_global("network_avoid_bad_wifi=0;mobile_data_always_on=0", entries),
            "ON"
        );
        assert_eq!(
            normalize_global("network_avoid_bad_wifi=1;mobile_data_always_on=1", entries),
            "OFF"
        );
        assert_eq!(
            normalize_global("network_avoid_bad_wifi=0;mobile_data_always_on=1", entries),
            "MIXED"
        );
    }

    #[test]
    fn values_are_allowlisted() {
        assert!(value_allowed("QDISC", "cake"));
        assert!(!value_allowed("QDISC", "cake; rm -rf /"));
        assert!(value_allowed("NetDev Budget + Budget Usecs", "1200+8000"));
        assert!(value_allowed("NetDev Budget + Budget Usecs", "300+8000"));
        assert!(!value_allowed("NetDev Budget + Budget Usecs", "300"));
        assert!(!value_allowed("NetDev Budget + Budget Usecs", "1+2+3"));
        assert!(!value_allowed("NetDev Max Backlog", "999"));
        assert!(value_allowed("Wi-Fi Scan Throttle", "ON"));
    }

    #[test]
    fn set_profile_preserves_other_apps() {
        let dir = std::env::temp_dir().join(format!("vinnet_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let store = Store { dir: dir.clone() };
        assert!(store.set_profile("com.one.app", "Gaming"));
        assert!(store.set_profile("com.two.app", "Multitasking"));
        let profiles = store.profiles();
        assert_eq!(
            profiles.get("com.one.app").map(String::as_str),
            Some("Gaming")
        );
        assert_eq!(
            profiles.get("com.two.app").map(String::as_str),
            Some("Multitasking")
        );
        assert!(store.set_profile("com.one.app", "None"));
        let after = store.profiles();
        assert_eq!(after.get("com.one.app"), None);
        assert_eq!(
            after.get("com.two.app").map(String::as_str),
            Some("Multitasking")
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
