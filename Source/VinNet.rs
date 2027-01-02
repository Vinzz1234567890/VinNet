use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt::Write as _;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, OnceLock};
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
const OVERLAY_PACKAGE: &str = "org.VinNet.Toast";
const SAMPLE_INTERVAL: Duration = Duration::from_secs(5);
const UI_WINDOW: Duration = Duration::from_secs(20);
const IDLE_POLL: Duration = Duration::from_millis(500);
const LOSS_WINDOW: usize = 20;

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
enum Backend {
    Settings,
    Sysctl,
}

#[derive(Clone, Copy)]
enum Kind {
    Qdisc,
    Switch(
        Backend,
        &'static [(&'static str, &'static str, &'static str)],
    ),
    SysctlValue(&'static [&'static str]),
    IpReach,
    LowLatency,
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
        kind: Kind::IpReach,
    },
    Tweak {
        id: "QDISC",
        class: Class::Gaming,
        kind: Kind::Qdisc,
    },
    Tweak {
        id: "Wi-Fi Force Low Latency Mode",
        class: Class::Gaming,
        kind: Kind::LowLatency,
    },
    Tweak {
        id: "Network Avoid Bad Wi-Fi & Mobile Data Always ON",
        class: Class::Gaming,
        kind: Kind::Switch(
            Backend::Settings,
            &[
                ("network_avoid_bad_wifi", "0", "1"),
                ("mobile_data_always_on", "0", "1"),
            ],
        ),
    },
    Tweak {
        id: "BLE Scan Always Enabled",
        class: Class::Gaming,
        kind: Kind::Switch(Backend::Settings, &[("ble_scan_always_enabled", "0", "1")]),
    },
    Tweak {
        id: "Wi-Fi Scan Throttle",
        class: Class::Gaming,
        kind: Kind::Switch(
            Backend::Settings,
            &[("wifi_scan_throttle_enabled", "1", "0")],
        ),
    },
    Tweak {
        id: "NetDev Max Backlog",
        class: Class::Multitasking,
        kind: Kind::SysctlValue(&["net.core.netdev_max_backlog"]),
    },
    Tweak {
        id: "NetDev Budget + Budget Usecs",
        class: Class::Multitasking,
        kind: Kind::SysctlValue(&["net.core.netdev_budget", "net.core.netdev_budget_usecs"]),
    },
    Tweak {
        id: "TCP Slow Start After Idle",
        class: Class::Multitasking,
        kind: Kind::Switch(
            Backend::Sysctl,
            &[("net.ipv4.tcp_slow_start_after_idle", "0", "1")],
        ),
    },
    Tweak {
        id: "TCP Congestion Control",
        class: Class::Multitasking,
        kind: Kind::SysctlValue(&["net.ipv4.tcp_congestion_control"]),
    },
    Tweak {
        id: "TCP Thin Linear Timeouts",
        class: Class::Multitasking,
        kind: Kind::Switch(
            Backend::Sysctl,
            &[("net.ipv4.tcp_thin_linear_timeouts", "1", "0")],
        ),
    },
];

const BOOT_LIVE_IDS: &[&str] = &[
    "IP Reach Disconnect",
    "Wi-Fi Force Low Latency Mode",
    "Network Avoid Bad Wi-Fi & Mobile Data Always ON",
    "BLE Scan Always Enabled",
    "Wi-Fi Scan Throttle",
    "NetDev Max Backlog",
    "NetDev Budget + Budget Usecs",
    "TCP Slow Start After Idle",
    "TCP Congestion Control",
    "TCP Thin Linear Timeouts",
];

fn find_tweak(id: &str) -> Option<&'static Tweak> {
    TWEAKS.iter().find(|t| t.id == id)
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
    const TCP_CC: &[&str] = &[
        "bbr", "bbr3", "westwood", "cubic", "bbr2", "illinois", "veno", "bbrplus",
    ];
    match id {
        "QDISC" => Some(QDISC),
        "NetDev Max Backlog" => Some(BACKLOG),
        "TCP Congestion Control" => Some(TCP_CC),
        "IP Reach Disconnect"
        | "Wi-Fi Force Low Latency Mode"
        | "Network Avoid Bad Wi-Fi & Mobile Data Always ON"
        | "BLE Scan Always Enabled"
        | "Wi-Fi Scan Throttle"
        | "TCP Slow Start After Idle"
        | "TCP Thin Linear Timeouts" => Some(ONOFF),
        _ => None,
    }
}

fn budget_allowed(value: &str) -> bool {
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    value
        .split_once('+')
        .is_some_and(|(budget, usecs)| digits(budget) && digits(usecs))
}

fn value_allowed(id: &str, value: &str) -> bool {
    if id == "NetDev Budget + Budget Usecs" {
        return budget_allowed(value);
    }
    allowed_values(id).is_some_and(|values| values.contains(&value))
}

fn push_utf8_lossy(out: &mut String, bytes: &[u8]) {
    match std::str::from_utf8(bytes) {
        Ok(text) => out.push_str(text),
        Err(_) => out.push_str(&String::from_utf8_lossy(bytes)),
    }
}

fn read_json_string(bytes: &[u8], start: usize) -> (String, usize) {
    let mut value = String::new();
    let mut i = start + 1;
    let mut chunk = i;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                if i > chunk {
                    push_utf8_lossy(&mut value, &bytes[chunk..i]);
                }
                if i + 1 >= bytes.len() {
                    i += 1;
                    chunk = i;
                    break;
                }
                match bytes[i + 1] {
                    b'n' => value.push('\n'),
                    b't' => value.push('\t'),
                    b'r' => value.push('\r'),
                    b'b' => value.push('\u{8}'),
                    b'f' => value.push('\u{c}'),
                    b'u' => {
                        let (mut code, mut used) = (0u32, 0);
                        for offset in 0..4 {
                            let Some(digit) = bytes
                                .get(i + 2 + offset)
                                .and_then(|b| (*b as char).to_digit(16))
                            else {
                                break;
                            };
                            code = code * 16 + digit;
                            used = offset + 1;
                        }
                        if let Some(ch) = char::from_u32(code) {
                            value.push(ch);
                        }
                        i += 2 + used;
                        chunk = i;
                        continue;
                    }
                    other => value.push(other as char),
                }
                i += 2;
                chunk = i;
            }
            b'"' => {
                if chunk == start + 1 {
                    return (
                        String::from_utf8_lossy(&bytes[chunk..i]).into_owned(),
                        i + 1,
                    );
                }
                if i > chunk {
                    push_utf8_lossy(&mut value, &bytes[chunk..i]);
                }
                return (value, i + 1);
            }
            _ => i += 1,
        }
    }
    if chunk == start + 1 {
        return (String::from_utf8_lossy(&bytes[chunk..i]).into_owned(), i);
    }
    if i > chunk {
        push_utf8_lossy(&mut value, &bytes[chunk..i]);
    }
    (value, i)
}

fn parse_flat(text: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let bytes = text.as_bytes();
    let skip = |bytes: &[u8], mut at: usize| {
        while at < bytes.len() && (bytes[at] as char).is_whitespace() {
            at += 1;
        }
        at
    };
    let mut i = skip(bytes, 0);
    if i >= bytes.len() || bytes[i] != b'{' {
        return map;
    }
    i += 1;
    loop {
        i = skip(bytes, i);
        if i >= bytes.len() || bytes[i] == b'}' {
            break;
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
        let value = if i < bytes.len() && bytes[i] == b'"' {
            let (text, next) = read_json_string(bytes, i);
            i = next;
            text
        } else {
            let start = i;
            while i < bytes.len() && bytes[i] != b',' && bytes[i] != b'}' {
                i += 1;
            }
            String::from_utf8_lossy(&bytes[start..i]).trim().to_string()
        };
        map.insert(key, value);
    }
    map
}

fn push_json_escaped(out: &mut String, value: &str) {
    if !value.bytes().any(|b| b < b' ' || b == b'"' || b == b'\\') {
        out.push_str(value);
        return;
    }
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other if other < ' ' => {
                let _ = write!(out, "\\u{:04x}", other as u32);
            }
            other => out.push(other),
        }
    }
}

fn serialize_flat(map: &HashMap<String, String>) -> String {
    let mut keys: Vec<&str> = map.keys().map(String::as_str).collect();
    keys.sort_unstable();
    let cap = 3 + keys
        .iter()
        .map(|k| k.len() + map[*k].len() + 6)
        .sum::<usize>();
    let mut out = String::with_capacity(cap);
    out.push('{');
    for (idx, key) in keys.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push('"');
        push_json_escaped(&mut out, key);
        out.push_str("\":\"");
        push_json_escaped(&mut out, &map[*key]);
        out.push('"');
    }
    out.push_str("}\n");
    out
}

struct LogLock {
    path: PathBuf,
}
impl Drop for LogLock {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.path);
    }
}

fn log_key(line: &str) -> &str {
    line.find("] ").map_or(line, |at| &line[at + 2..])
}

struct LogIndex {
    len: u64,
    lines: usize,
    offsets: HashMap<String, u64>,
}
static LOG_INDEX: Mutex<Option<LogIndex>> = Mutex::new(None);

fn build_log_index(path: &Path) -> LogIndex {
    let (mut offsets, mut lines, mut len) = (HashMap::new(), 0usize, 0u64);
    if let Ok(bytes) = fs::read(path) {
        len = bytes.len() as u64;
        let text = String::from_utf8_lossy(&bytes);
        let mut offset = 0u64;
        for line in text.split_inclusive('\n') {
            offsets.insert(log_key(line.trim_end_matches('\n')).to_string(), offset);
            offset += line.len() as u64;
            lines += 1;
        }
    }
    LogIndex {
        len,
        lines,
        offsets,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    ino: u64,
}

fn stamp_from_meta(meta: &fs::Metadata) -> FileStamp {
    #[cfg(unix)]
    let ino = {
        use std::os::unix::fs::MetadataExt;
        meta.ino()
    };
    FileStamp {
        len: meta.len(),
        modified: meta.modified().ok(),
        #[cfg(unix)]
        ino,
    }
}

fn file_stamp(path: &Path) -> Option<FileStamp> {
    fs::metadata(path).ok().map(|m| stamp_from_meta(&m))
}

#[derive(Default)]
struct PrefCache {
    valid: bool,
    stamp: Option<FileStamp>,
    map: HashMap<String, String>,
    log_rank: u8,
    log_cap: usize,
}

impl PrefCache {
    fn update(&mut self, stamp: Option<FileStamp>, map: HashMap<String, String>) {
        self.log_rank = level_rank(map.get("LogLevel").map_or("Error", String::as_str));
        self.log_cap = log_buffer_cap(map.get("LogBuffer").map(String::as_str));
        self.stamp = stamp;
        self.map = map;
        self.valid = true;
    }
}

#[derive(Clone)]
struct Store {
    dir: PathBuf,
    pref_cache: Arc<Mutex<PrefCache>>,
}

impl Store {
    fn new() -> Store {
        Store::with_dir(PathBuf::from(
            std::env::var("VINNET_CORE").unwrap_or_else(|_| CORE_DEFAULT.to_string()),
        ))
    }

    fn with_dir(dir: PathBuf) -> Store {
        let store = Store {
            dir,
            pref_cache: Arc::new(Mutex::new(PrefCache::default())),
        };
        let _ = fs::create_dir_all(&store.dir);
        store
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    fn with_prefs<T>(&self, read: impl FnOnce(&PrefCache) -> T) -> T {
        let path = self.path(PREF_FILE);
        let current = file_stamp(&path);
        let mut guard = self
            .pref_cache
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        if !guard.valid || guard.stamp != current {
            let (stamp, map) = match File::open(&path) {
                Ok(mut file) => {
                    let stamp = file.metadata().ok().map(|m| stamp_from_meta(&m));
                    let mut text = String::new();
                    let map = file
                        .read_to_string(&mut text)
                        .map_or_else(|_| HashMap::new(), |_| parse_flat(&text));
                    (stamp, map)
                }
                Err(_) => (None, HashMap::new()),
            };
            guard.update(stamp, map);
        }
        read(&guard)
    }

    fn read_map_raw(&self, name: &str) -> HashMap<String, String> {
        fs::read_to_string(self.path(name))
            .map(|t| parse_flat(&t))
            .unwrap_or_default()
    }

    fn read_map(&self, name: &str) -> HashMap<String, String> {
        if name == PREF_FILE {
            self.with_prefs(|c| c.map.clone())
        } else {
            self.read_map_raw(name)
        }
    }

    fn write_map(&self, name: &str, map: &HashMap<String, String>) -> bool {
        let path = self.path(name);
        let ok = atomic_write(&path, serialize_flat(map).as_bytes());
        if ok && name == PREF_FILE {
            let stamp = file_stamp(&path);
            self.pref_cache
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .update(stamp, map.clone());
        }
        ok
    }

    fn update_map(&self, name: &str, change: impl FnOnce(&mut HashMap<String, String>)) -> bool {
        let _lock = self.lock();
        let mut map = self.read_map_raw(name);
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
        let prefixed = format!("Pref:{id}");
        self.with_prefs(|c| c.map.get(&prefixed).or_else(|| c.map.get(id)).cloned())
    }

    fn set_pref(&self, id: &str, value: &str) -> bool {
        self.update_map(PREF_FILE, |map| {
            map.insert(format!("Pref:{id}"), value.to_string());
            map.remove(id);
        })
    }

    fn set_pref_locked(&self, id: &str, value: &str) -> bool {
        let mut map = self.read_map_raw(PREF_FILE);
        map.insert(format!("Pref:{id}"), value.to_string());
        map.remove(id);
        self.write_map(PREF_FILE, &map)
    }

    fn clear_pref(&self, id: &str) -> bool {
        self.update_map(PREF_FILE, |map| {
            map.remove(&format!("Pref:{id}"));
            map.remove(id);
        })
    }

    fn language(&self) -> String {
        self.with_prefs(|c| {
            c.map
                .get("Language")
                .cloned()
                .unwrap_or_else(|| "English".to_string())
        })
    }

    fn toast_disabled(&self) -> bool {
        self.with_prefs(|c| c.map.get("DisableToast").is_some_and(|v| v == "1"))
    }

    fn profiles(&self) -> HashMap<String, String> {
        self.with_prefs(|c| {
            c.map
                .iter()
                .filter_map(|(k, v)| {
                    if v != "Gaming" && v != "Multitasking" {
                        return None;
                    }
                    k.strip_prefix("Profile:")
                        .filter(|p| valid_package(p))
                        .map(|p| (p.to_string(), v.clone()))
                })
                .collect()
        })
    }

    fn set_profile(&self, package: &str, profile: &str) -> bool {
        self.update_map(PREF_FILE, |map| {
            let key = format!("Profile:{package}");
            if profile == "None" {
                map.remove(&key);
                map.remove(&format!("Priority:{package}"));
            } else {
                map.insert(key, profile.to_string());
                if profile != "Gaming" {
                    map.remove(&format!("Priority:{package}"));
                }
            }
        })
    }

    fn priorities(&self) -> HashSet<String> {
        self.with_prefs(|c| {
            c.map
                .iter()
                .filter_map(|(k, v)| {
                    if v != "1" {
                        return None;
                    }
                    k.strip_prefix("Priority:")
                        .filter(|p| valid_package(p))
                        .map(str::to_string)
                })
                .collect()
        })
    }

    fn set_priority(&self, package: &str, on: bool) -> bool {
        self.update_map(PREF_FILE, |map| {
            let key = format!("Priority:{package}");
            if on {
                map.insert(key, "1".to_string());
            } else {
                map.remove(&key);
            }
        })
    }

    fn log(&self, level: &str, message: &str) {
        let (should_log, cap, rank) =
            self.with_prefs(|c| (level_rank(level) <= c.log_rank, c.log_cap, c.log_rank));
        if !should_log {
            return;
        }
        let stamp = stamp_text();
        let lock_path = self.path(&format!("{LOG_FILE}.lock"));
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
        let key = format!("{} {message}", level.chars().next().unwrap_or('I'));
        let line = format!("[{stamp}] {key}\n");
        let mut leftovers = false;
        if let Ok(mut file) = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .open(self.path(LOG_FILE))
        {
            let len = file.metadata().map_or(0, |m| m.len());
            let mut index = LOG_INDEX.lock().unwrap_or_else(|e| e.into_inner());
            if index.as_ref().map(|k| k.len) != Some(len) {
                *index = Some(build_log_index(&self.path(LOG_FILE)));
            }
            if let Some(known) = index.as_mut() {
                leftovers = known.lines > known.offsets.len();
                let mut refreshed = false;
                if let Some(offset) = known.offsets.get(&key).copied() {
                    let mut probe = vec![0u8; 22 + key.len()];
                    if file.seek(SeekFrom::Start(offset)).is_ok()
                        && file.read_exact(&mut probe).is_ok()
                        && log_key(String::from_utf8_lossy(&probe).trim_end_matches('\n')) == key
                    {
                        if file.seek(SeekFrom::Start(offset)).is_ok() {
                            let _ = file.write_all(line.as_bytes());
                        }
                        refreshed = true;
                    }
                }
                if !refreshed
                    && file.seek(SeekFrom::End(0)).is_ok()
                    && file.write_all(line.as_bytes()).is_ok()
                {
                    known.offsets.insert(key, len);
                    known.len = len + line.len() as u64;
                    known.lines += 1;
                }
            }
        }
        self.compact_log(cap, rank, leftovers);
    }

    fn compact_log(&self, cap: usize, max_rank: u8, force: bool) {
        let path = self.path(LOG_FILE);
        if !force {
            let Ok(meta) = fs::metadata(&path) else {
                return;
            };
            if meta.len() <= cap as u64 {
                return;
            }
        }
        let Ok(bytes) = fs::read(&path) else {
            return;
        };
        let text = String::from_utf8_lossy(&bytes);
        let kept: Vec<&str> = text
            .lines()
            .filter(|line| match log_key(line).chars().next() {
                Some('E') => max_rank >= 1,
                Some('I') => max_rank >= 2,
                Some('D') => max_rank >= 3,
                _ => true,
            })
            .collect();
        let mut last: HashMap<&str, usize> = HashMap::with_capacity(kept.len());
        for (i, line) in kept.iter().enumerate() {
            last.insert(log_key(line), i);
        }
        let unique: Vec<&str> = kept
            .iter()
            .enumerate()
            .filter_map(|(i, &l)| (last.get(log_key(l)) == Some(&i)).then_some(l))
            .collect();
        let (budget, mut used, mut start) = (cap / 2, 0usize, unique.len());
        while start > 0 {
            let next = unique[start - 1].len() + 1;
            if used + next > budget {
                break;
            }
            used += next;
            start -= 1;
        }
        let mut out = String::with_capacity(used);
        let mut offsets = HashMap::with_capacity(unique.len() - start);
        let mut offset = 0u64;
        for line in &unique[start..] {
            offsets.insert(log_key(line).to_string(), offset);
            out.push_str(line);
            out.push('\n');
            offset += line.len() as u64 + 1;
        }
        if atomic_write_opt(&path, out.as_bytes(), false) {
            *LOG_INDEX.lock().unwrap_or_else(|e| e.into_inner()) = Some(LogIndex {
                len: offset,
                lines: unique.len() - start,
                offsets,
            });
        }
    }
}

fn log_buffer_cap(value: Option<&str>) -> usize {
    match value {
        Some("2k") => 2048,
        Some("8k") => 8192,
        Some("128k") => 131072,
        Some("512k") => 524288,
        _ => 32768,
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

fn atomic_write_opt(path: &Path, data: &[u8], sync: bool) -> bool {
    let temporary = path.with_extension(format!("tmp{}", std::process::id()));
    let result = (|| -> std::io::Result<()> {
        let mut file = File::create(&temporary)?;
        file.write_all(data)?;
        if sync {
            file.sync_all()?;
        }
        fs::rename(&temporary, path)?;
        if sync && let Some(parent) = path.parent() {
            let _ = File::open(parent).and_then(|dir| dir.sync_all());
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result.is_ok()
}

fn atomic_write(path: &Path, data: &[u8]) -> bool {
    atomic_write_opt(path, data, true)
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
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(path)
        .ok()?;
    (unsafe { flock(file.as_raw_fd(), 2) } == 0).then_some(FileLock { _file: file })
}

#[cfg(not(unix))]
fn lock_exclusive(path: &Path) -> Option<FileLock> {
    OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(path)
        .ok()
        .map(|_file| FileLock { _file })
}

#[derive(Clone, Debug)]
enum Prior {
    Value { norm: String, raw: Option<String> },
    Qdisc(Vec<(String, String)>),
}

impl Prior {
    fn encode(&self) -> String {
        match self {
            Prior::Value {
                norm,
                raw: Some(raw),
            } => format!("V|{norm}|{raw}"),
            Prior::Value { norm, raw: None } => format!("V|{norm}|"),
            Prior::Qdisc(list) => format!(
                "Q|{}",
                list.iter()
                    .map(|(i, d)| format!("{i}={d}"))
                    .collect::<Vec<_>>()
                    .join(",")
            ),
        }
    }

    fn decode(text: &str) -> Option<Prior> {
        let mut parts = text.splitn(3, '|');
        match parts.next()? {
            "V" => Some(Prior::Value {
                norm: parts.next()?.to_string(),
                raw: parts.next().filter(|r| !r.is_empty()).map(str::to_string),
            }),
            "Q" => Some(Prior::Qdisc(
                parts
                    .next()
                    .unwrap_or("")
                    .split(',')
                    .filter_map(|e| e.split_once('='))
                    .map(|(i, d)| (i.to_string(), d.to_string()))
                    .collect(),
            )),
            _ => None,
        }
    }
}

#[derive(Clone, Debug)]
struct Applied {
    id: String,
    prior: Prior,
}

#[derive(Clone)]
struct PriorityRuntime {
    package: String,
    ifaces: Vec<String>,
    uid: Option<u32>,
    ds_enabled: bool,
    wl_added: bool,
    detail: String,
}

#[derive(Default)]
struct Runtime {
    package: Option<String>,
    profile: Option<String>,
    priority: Option<PriorityRuntime>,
    applied: Vec<Applied>,
}

fn load_runtime(store: &Store) -> Runtime {
    let mut runtime = Runtime::default();
    let Ok(text) = fs::read_to_string(store.path("Runtime.state")) else {
        return runtime;
    };
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("package=") {
            runtime.package = Some(v.to_string());
        } else if let Some(v) = line.strip_prefix("profile=") {
            runtime.profile = Some(v.to_string());
        } else if let Some(v) = line.strip_prefix("priority=") {
            let mut parts = v.split('|');
            if let (Some(package), Some(ifaces), Some(uid_raw), Some(ds_raw), Some(wl_raw), None) = (
                parts.next(),
                parts.next(),
                parts.next(),
                parts.next(),
                parts.next(),
                parts.next(),
            ) && valid_package(package)
                && let Ok(uid) = uid_raw.parse::<u32>()
                && matches!(ds_raw, "0" | "1")
                && matches!(wl_raw, "0" | "1")
            {
                let ifaces: Vec<String> = ifaces
                    .split(',')
                    .filter(|n| valid_iface(n))
                    .map(str::to_string)
                    .collect();
                if !ifaces.is_empty() {
                    runtime.priority = Some(PriorityRuntime {
                        package: package.to_string(),
                        ifaces,
                        uid: Some(uid),
                        ds_enabled: ds_raw == "1",
                        wl_added: wl_raw == "1",
                        detail: String::new(),
                    });
                }
            }
        } else if let Some(v) = line.strip_prefix("apply=")
            && let Some((id, raw)) = v.split_once('|')
            && let Some(prior) = Prior::decode(raw)
        {
            runtime.applied.push(Applied {
                id: id.to_string(),
                prior,
            });
        }
    }
    runtime
}

fn save_runtime_mode(store: &Store, runtime: &Runtime, sync: bool) {
    let mut text = String::with_capacity(32 + runtime.applied.len() * 64);
    if let Some(package) = &runtime.package {
        let _ = writeln!(text, "package={package}");
    }
    if let Some(profile) = &runtime.profile {
        let _ = writeln!(text, "profile={profile}");
    }
    if let Some(priority) = &runtime.priority {
        let uid = priority.uid.map_or_else(String::new, |u| u.to_string());
        let _ = writeln!(
            text,
            "priority={}|{}|{uid}|{}|{}",
            priority.package,
            priority.ifaces.join(","),
            u8::from(priority.ds_enabled),
            u8::from(priority.wl_added),
        );
    }
    for applied in &runtime.applied {
        let _ = writeln!(text, "apply={}|{}", applied.id, applied.prior.encode());
    }
    let _ = atomic_write_opt(&store.path("Runtime.state"), text.as_bytes(), sync);
}

fn save_runtime(store: &Store, runtime: &Runtime) {
    save_runtime_mode(store, runtime, true);
}

struct Monitor {
    last: Option<Instant>,
    loss: VecDeque<bool>,
    last_values: Option<(i64, i64, usize)>,
    last_write: Option<Instant>,
    prefix_cache: Option<(Option<FileStamp>, String)>,
}

impl Monitor {
    fn new() -> Self {
        Self {
            last: None,
            loss: VecDeque::with_capacity(LOSS_WINDOW),
            last_values: None,
            last_write: None,
            prefix_cache: None,
        }
    }

    fn heartbeat(&self, store: &Store) -> bool {
        !store.path(".UIHidden").exists()
            && fs::metadata(pid_path(store))
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age <= UI_WINDOW)
    }

    fn push_sample(&mut self, ok: bool) {
        if self.loss.len() == LOSS_WINDOW {
            self.loss.pop_front();
        }
        self.loss.push_back(ok);
    }

    fn tick(&mut self, store: &Store) {
        if !self.heartbeat(store) {
            self.last = None;
            return;
        }
        if let Some(last) = self.last
            && last.elapsed() < SAMPLE_INTERVAL
        {
            return;
        }
        self.last = Some(Instant::now());

        let (rtts, count) = ping_pair("1.1.1.1");
        for _ in 0..count {
            self.push_sample(true);
        }
        for _ in count..2 {
            self.push_sample(false);
        }
        if count == 0 {
            store.log("Debug", "monitor | no reply");
            return;
        }

        let loss = self.loss.iter().filter(|ok| !**ok).count() * 100 / self.loss.len();
        let latency = (rtts[..count].iter().sum::<f64>() / count as f64).round() as i64;
        let jitter = if count > 1 {
            (rtts[1] - rtts[0]).abs().round() as i64
        } else {
            0
        };
        let values = (latency, jitter, loss);
        let due = self
            .last_write
            .is_none_or(|at| at.elapsed() >= Duration::from_secs(20));
        if due || self.last_values != Some(values) {
            self.write_metrics(store, latency, jitter, loss);
            self.last_values = Some(values);
            self.last_write = Some(Instant::now());
        }
        store.log(
            "Debug",
            &format!("monitor | latency {latency} ms, jitter {jitter} ms, loss {loss}%"),
        );
    }

    fn next_due(&self) -> Option<Duration> {
        Some(
            self.last
                .map_or(IDLE_POLL, |at| SAMPLE_INTERVAL.saturating_sub(at.elapsed())),
        )
    }

    fn write_metrics(&mut self, store: &Store, latency: i64, jitter: i64, loss: usize) {
        let path = store.path("Data.json");
        let stamp = file_stamp(&path);
        let prefix = match &self.prefix_cache {
            Some((cached_stamp, cached_prefix)) if *cached_stamp == stamp => cached_prefix.clone(),
            _ => {
                let text = fs::read_to_string(&path).unwrap_or_default();
                let inner = text
                    .find(",\"Latency\"")
                    .map_or("", |idx| text[..idx].trim_start_matches('{'));
                if inner.is_empty() {
                    String::new()
                } else {
                    format!("{inner},")
                }
            }
        };
        let json = format!(
            "{{{prefix}\"Latency\":{latency},\"Jitter\":{jitter},\"Loss\":{loss},\"Timestamp\":{}}}\n",
            epoch()
        );
        if atomic_write_opt(&path, json.as_bytes(), false) {
            self.prefix_cache = Some((file_stamp(&path), prefix));
        }
    }
}

fn parse_ping_rtts(text: &str) -> ([f64; 2], usize) {
    let (mut rtts, mut count) = ([0.0; 2], 0);
    for line in text.lines() {
        let Some(pos) = line.find("time=") else {
            continue;
        };
        let rest = &line[pos + 5..];
        let end = rest
            .find(|c: char| !(c.is_ascii_digit() || c == '.'))
            .unwrap_or(rest.len());
        if let Ok(value) = rest[..end].parse::<f64>() {
            rtts[count] = value;
            count += 1;
            if count == 2 {
                break;
            }
        }
    }
    (rtts, count)
}

fn ping_pair(host: &str) -> ([f64; 2], usize) {
    let Ok(output) = Command::new("/system/bin/ping")
        .args(["-c", "2", "-i", "0.2", "-W", "1", host])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return ([0.0; 2], 0);
    };
    parse_ping_rtts(&String::from_utf8_lossy(&output.stdout))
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
fn sysctl_path(key: &str) -> PathBuf {
    PathBuf::from("/proc/sys").join(key.replace('.', "/"))
}
fn sysctl_read(key: &str) -> Option<String> {
    let text = fs::read_to_string(sysctl_path(key)).ok()?;
    let value = text.trim();
    (!value.is_empty()).then(|| value.to_string())
}

fn sysctl_write(key: &str, value: &str) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .write(true)
        .open(sysctl_path(key))
        .map_err(|e| format!("sysctl {key} failed: {e}"))?;
    file.write_all(format!("{value}\n").as_bytes())
        .map_err(|e| format!("sysctl {key} failed: {e}"))
}

fn cmd_wifi(args: &[&str]) -> Result<(), String> {
    let mut all = Vec::with_capacity(args.len() + 1);
    all.push("wifi");
    all.extend_from_slice(args);
    let output = run_command("cmd", &all).ok_or_else(|| "cmd unavailable".to_string())?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    if output.status.success() && !text.contains("Command execution failed") {
        Ok(())
    } else {
        Err(text.trim().to_string())
    }
}

fn ip_reach_apply(value: &str) -> Result<(), String> {
    cmd_wifi(&[
        "set-ipreach-disconnect",
        if value == "ON" { "disabled" } else { "enabled" },
    ])
}

fn ip_reach_live() -> Option<String> {
    let output = run_command("cmd", &["wifi", "get-ipreach-disconnect"])?;
    let text = output
        .status
        .success()
        .then(|| stdout_trim(&output))
        .filter(|s| !s.is_empty())?;
    Some(if text.contains("false") { "ON" } else { "OFF" }.to_string())
}

fn low_latency_apply(store: &Store, value: &str) -> Result<(), String> {
    if value == "ON" {
        let _ = cmd_wifi(&["force-low-latency-mode", "disabled"]);
        if cmd_wifi(&["force-low-latency-mode", "enabled"]).is_ok() {
            return Ok(());
        }
        let _ = cmd_wifi(&["force-hi-perf-mode", "disabled"]);
        let result = cmd_wifi(&["force-hi-perf-mode", "enabled"]);
        if result.is_ok() {
            store.log(
                "Debug",
                "Wi-Fi Force Low Latency Mode | low-latency rejected, hi-perf used",
            );
        }
        return result;
    }
    match (
        cmd_wifi(&["force-low-latency-mode", "disabled"]),
        cmd_wifi(&["force-hi-perf-mode", "disabled"]),
    ) {
        (Err(low), Err(high)) => Err(format!("{low} | {high}")),
        _ => Ok(()),
    }
}

fn low_latency_mask(text: &str) -> Option<u64> {
    let mut records = text.split("Dump of ClientModeImpl");
    records.next();
    for record in records {
        if record.contains("curState=<QUIT>") || !record.contains("Supplicant state: COMPLETED") {
            continue;
        }
        let mut mask = None;
        for line in record.lines() {
            if !line.contains("mPowerSaveDisableRequests") {
                continue;
            }
            let mut fields = line
                .trim_start()
                .split(|ch: char| ch.is_whitespace() || ch == ':' || ch == '=')
                .filter(|p| !p.is_empty());
            fields.next();
            if let Some(value) = fields.next() {
                mask = Some(value.parse::<u64>().unwrap_or(0));
            }
        }
        return mask;
    }
    None
}

fn low_latency_live() -> Option<String> {
    let output = run_command("dumpsys", &["wifi"])?;
    if !output.status.success() {
        return None;
    }
    let mask = low_latency_mask(&String::from_utf8_lossy(&output.stdout))?;
    Some(
        if matches!(mask % 4, 2 | 3) {
            "ON"
        } else {
            "OFF"
        }
        .to_string(),
    )
}

fn tc_bin() -> Option<&'static str> {
    static TC: OnceLock<Option<&'static str>> = OnceLock::new();
    *TC.get_or_init(|| {
        [
            "tc",
            "/sbin/tc",
            "/product/bin/tc",
            "/system_ext/bin/tc",
            "/system/bin/tc",
            "/system/xbin/tc",
            "/odm/bin/tc",
            "/vendor/bin/tc",
        ]
        .into_iter()
        .find(|path| {
            Command::new(path)
                .arg("-V")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        })
    })
}

fn tc(args: &[&str]) -> Option<Output> {
    let mut all = Vec::with_capacity(args.len() + 1);
    all.push("qdisc");
    all.extend_from_slice(args);
    run_command(tc_bin()?, &all)
}

fn interface_eligible(name: &str) -> bool {
    const SKIP: &[&str] = &[
        "dummy",
        "tun",
        "tap",
        "sit",
        "ip6tnl",
        "veth",
        "bond",
        "bridge",
        "vxlan",
        "geneve",
        "gre",
        "erspan",
        "ipsec",
        "xfrm",
        "wg",
        "ifb",
        "v4-",
        "v6-",
        "clat",
        "464",
        "p2p",
        "ap",
        "swlan",
        "wlan0h",
        "wlan0bss",
        "aware",
        "nan",
        "ccmni-lan",
        "ccmni_lan",
        "r_rmnet",
        "ncm",
        "rndis",
        "usb",
        "radio",
        "rmtfs",
    ];
    const ALLOW: &[&str] = &[
        "wlan", "rmnet", "ccmni", "seth_lte", "sipa", "pdp", "ppp", "wwan", "eth", "enp", "ens",
        "eno",
    ];
    if name == "lo" || name == "rmnet_ctl" || SKIP.iter().any(|p| name.starts_with(p)) {
        return false;
    }
    name == "gprs" || ALLOW.iter().any(|p| name.starts_with(p))
}

fn interface_up(name: &str) -> bool {
    let Ok(text) = fs::read_to_string(format!("/sys/class/net/{name}/flags")) else {
        return false;
    };
    let text = text.trim();
    let flags = text
        .strip_prefix("0x")
        .map_or_else(|| text.parse::<u32>(), |hex| u32::from_str_radix(hex, 16));
    flags.is_ok_and(|value| value & 1 == 1)
}

fn net_interfaces() -> Vec<String> {
    let Ok(entries) = fs::read_dir("/sys/class/net") else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| interface_eligible(n) && interface_up(n))
        .collect();
    names.sort();
    names
}

fn qdisc_spec(store: &Store, key: &str, iface: &str) -> Option<String> {
    let spec = match key {
        "pfifo_fast" => "pfifo_fast".to_string(),
        "fq_codel" => "fq_codel limit 1024 quantum 314".to_string(),
        "cake" => {
            let up = store.pref("UpMbit").unwrap_or_default();
            let up = up.trim();
            if up.is_empty() || !up.bytes().all(|b| b.is_ascii_digit()) {
                "cake diffserv4".to_string()
            } else {
                format!(
                    "cake bandwidth {}kbit diffserv4",
                    up.parse::<u64>().unwrap_or(0) * 900
                )
            }
        }
        "fq" => "fq limit 1000 flow_limit 50".to_string(),
        "sfq" => "sfq divisor 4096 headdrop".to_string(),
        "codel" => "codel".to_string(),
        "pie" => "pie bytemode".to_string(),
        "fq_pie" => "fq_pie limit 1024 quantum 314b".to_string(),
        "hhf" => "hhf admit_bytes 32768 non_hh_weight 4".to_string(),
        "sfb" => {
            match fs::read_to_string(format!("/sys/class/net/{iface}/tx_queue_len"))
                .ok()
                .and_then(|t| t.trim().parse::<u64>().ok())
            {
                Some(len) => format!("sfb limit {} penalty_rate 500 penalty_burst 100", len / 5),
                None => "sfb penalty_rate 500 penalty_burst 100".to_string(),
            }
        }
        _ => return None,
    };
    Some(spec)
}

fn is_handle(text: &str) -> bool {
    text.find(':')
        .is_some_and(|at| at > 0 && text[..at].bytes().all(|b| b.is_ascii_hexdigit()))
}

fn egress_lines(text: &str) -> Vec<(String, String)> {
    let mut lines = Vec::new();
    for line in text.lines() {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 2 {
            continue;
        }
        let kind = fields[1];
        let mut place = "";
        for i in 2..fields.len() {
            if fields[i] == "parent" {
                place = fields.get(i + 1).copied().unwrap_or("");
                break;
            }
            if fields[i] == "root" {
                place = "root";
                break;
            }
        }
        if place == "root" {
            lines.push((kind.to_string(), "root".to_string()));
        } else if place.is_empty()
            || kind == "clsact"
            || kind == "ingress"
            || place.starts_with("ffff:")
        {
            continue;
        } else if is_handle(place) {
            lines.push((kind.to_string(), place.to_string()));
        } else {
            lines.push((kind.to_string(), "lossy".to_string()));
        }
    }
    lines
}

fn qdisc_kind(lines: &[(String, String)]) -> String {
    let kids: Vec<&(String, String)> = lines.iter().filter(|(_, p)| p != "root").collect();
    if !kids.is_empty() {
        let first = &kids[0].0;
        return if kids.iter().all(|(k, _)| k == first) {
            first.clone()
        } else {
            "custom".to_string()
        };
    }
    lines
        .iter()
        .find(|(_, p)| p == "root")
        .map_or_else(|| "none".to_string(), |(k, _)| k.clone())
}

fn tc_replace(args: &[&str]) -> bool {
    tc(args).is_some_and(|o| o.status.success())
}

fn qdisc_apply_interface(iface: &str, spec: &str) -> Result<(), String> {
    let output = tc(&["show", "dev", iface]).ok_or_else(|| "structure unreadable".to_string())?;
    if !output.status.success() {
        return Err("structure unreadable".to_string());
    }
    let mut lines = egress_lines(&String::from_utf8_lossy(&output.stdout));
    let mut kids: Vec<(String, String)> = lines
        .iter()
        .filter(|(_, p)| p != "root" && p != "lossy")
        .cloned()
        .collect();
    let root_kind = lines
        .iter()
        .find(|(_, p)| p == "root")
        .map(|(k, _)| k.clone())
        .unwrap_or_default();
    let lossy = lines.iter().any(|(_, p)| p == "lossy");
    if !kids.is_empty() || lossy {
        if kids.is_empty()
            && root_kind == "mq"
            && tc_replace(&["replace", "dev", iface, "root", "mq"])
            && let Some(output) = tc(&["show", "dev", iface])
        {
            lines = egress_lines(&String::from_utf8_lossy(&output.stdout));
            kids = lines
                .iter()
                .filter(|(_, p)| p != "root" && p != "lossy")
                .cloned()
                .collect();
        }
        if kids.is_empty() {
            return Err(format!("queues unaddressable | root {root_kind}"));
        }
        let mut changed = false;
        for (_, handle) in &kids {
            if handle.is_empty() {
                continue;
            }
            let mut args = vec!["replace", "dev", iface, "parent", handle.as_str()];
            args.extend(spec.split_whitespace());
            if tc_replace(&args) {
                changed = true;
            }
        }
        return if changed {
            Ok(())
        } else {
            Err("no parent accepted the discipline".to_string())
        };
    }
    let mut args = vec!["replace", "dev", iface, "root"];
    args.extend(spec.split_whitespace());
    if tc_replace(&args) {
        Ok(())
    } else {
        Err("tc rejected the discipline".to_string())
    }
}

fn qdisc_apply_leaf(iface: &str, key: &str, spec: &str) -> Result<(), String> {
    let tuned = qdisc_apply_interface(iface, spec);
    if tuned.is_ok() || key != "cake" {
        return tuned;
    }
    qdisc_apply_interface(iface, "cake")
}

fn apply_qdisc(store: &Store, key: &str, target: &str) -> Result<(), String> {
    tc_bin().ok_or_else(|| "tc unavailable".to_string())?;
    qdisc_spec(store, key, "").ok_or_else(|| format!("{key} is not a supported value"))?;
    if target != "all" {
        return qdisc_spec(store, key, target)
            .ok_or_else(|| format!("{key} is not a supported value"))
            .and_then(|spec| qdisc_apply_leaf(target, key, &spec));
    }
    let interfaces = net_interfaces();
    if interfaces.is_empty() {
        return Err("no eligible interface".to_string());
    }
    let mut changed = false;
    for iface in &interfaces {
        if let Some(spec) = qdisc_spec(store, key, iface)
            && qdisc_apply_leaf(iface, key, &spec).is_ok()
        {
            changed = true;
        }
    }
    if changed {
        Ok(())
    } else {
        Err("tc rejected the discipline".to_string())
    }
}

fn qdisc_list() -> Vec<(String, String)> {
    if tc_bin().is_none() {
        return Vec::new();
    }
    net_interfaces()
        .into_iter()
        .map(|iface| {
            let kind = match tc(&["show", "dev", iface.as_str()]) {
                Some(out) if out.status.success() => {
                    qdisc_kind(&egress_lines(&String::from_utf8_lossy(&out.stdout)))
                }
                _ => "unknown".to_string(),
            };
            (iface, kind)
        })
        .collect()
}

fn real_disc(disc: &str) -> bool {
    disc != "none" && disc != "unknown"
}

fn read_switch_raw(backend: Backend, entries: &[(&str, &str, &str)]) -> Option<String> {
    let mut parts = Vec::new();
    for (key, _, _) in entries {
        let value = match backend {
            Backend::Settings => {
                let output = run_command("settings", &["get", "global", key])?;
                if !output.status.success() {
                    return None;
                }
                stdout_trim(&output)
            }
            Backend::Sysctl => sysctl_read(key)?,
        };
        if value.is_empty() {
            return None;
        }
        parts.push(format!("{key}={value}"));
    }
    Some(parts.join(";"))
}

fn normalize_switch(raw: &str, entries: &[(&str, &str, &str)]) -> String {
    let map: HashMap<&str, &str> = raw.split(';').filter_map(|p| p.split_once('=')).collect();
    let (mut all_on, mut all_off) = (true, true);
    for (key, on, off) in entries {
        match map.get(key).copied() {
            Some(v) if v == *on => all_off = false,
            Some(v) if v == *off => all_on = false,
            _ => {
                all_on = false;
                all_off = false;
            }
        }
    }
    if all_on {
        "ON"
    } else if all_off {
        "OFF"
    } else {
        "MIXED"
    }
    .to_string()
}

fn write_switch(
    backend: Backend,
    entries: &[(&str, &str, &str)],
    value: &str,
) -> Result<(), String> {
    for (key, on, off) in entries {
        let raw = if value == "ON" { *on } else { *off };
        match backend {
            Backend::Settings => {
                let output = run_command("settings", &["put", "global", key, raw])
                    .ok_or_else(|| format!("settings unavailable for {key}"))?;
                if !output.status.success() {
                    return Err(format!(
                        "settings {key} failed: {}",
                        String::from_utf8_lossy(&output.stderr).trim()
                    ));
                }
            }
            Backend::Sysctl => sysctl_write(key, raw)?,
        }
    }
    Ok(())
}

fn restore_switch(backend: Backend, raw: &str) -> Result<(), String> {
    for part in raw.split(';') {
        let (key, value) = part
            .split_once('=')
            .ok_or_else(|| "bad stored value".to_string())?;
        match backend {
            Backend::Settings => {
                let output = if value == "null" {
                    run_command("settings", &["delete", "global", key])
                } else {
                    run_command("settings", &["put", "global", key, value])
                }
                .ok_or_else(|| "settings unavailable".to_string())?;
                if !output.status.success() {
                    return Err(format!("restore {key} failed"));
                }
            }
            Backend::Sysctl => sysctl_write(key, value)?,
        }
    }
    Ok(())
}

fn live_state(id: &str) -> Option<String> {
    match find_tweak(id)?.kind {
        Kind::Switch(backend, entries) => Some(normalize_switch(
            &read_switch_raw(backend, entries)?,
            entries,
        )),
        Kind::SysctlValue(keys) => keys
            .iter()
            .map(|k| sysctl_read(k))
            .collect::<Option<Vec<_>>>()
            .map(|p| p.join("+")),
        Kind::Qdisc => {
            let mut current: Option<String> = None;
            for (_, disc) in qdisc_list() {
                if !real_disc(&disc) {
                    continue;
                }
                match &current {
                    None => current = Some(disc),
                    Some(v) if *v != disc => return Some("MIXED".to_string()),
                    _ => {}
                }
            }
            current
        }
        Kind::IpReach => ip_reach_live(),
        Kind::LowLatency => low_latency_live(),
    }
}

fn capture_prior(id: &str) -> Option<Prior> {
    match find_tweak(id)?.kind {
        Kind::Qdisc => {
            let list = qdisc_list();
            (!list.is_empty()).then_some(Prior::Qdisc(list))
        }
        Kind::Switch(backend, entries) => {
            let raw = read_switch_raw(backend, entries)?;
            Some(Prior::Value {
                norm: normalize_switch(&raw, entries),
                raw: Some(raw),
            })
        }
        _ => live_state(id).map(|norm| Prior::Value { norm, raw: None }),
    }
}

fn apply_tweak(store: &Store, id: &str, value: &str, target: &str) -> Result<(), String> {
    match find_tweak(id)
        .ok_or_else(|| "unknown tweak".to_string())?
        .kind
    {
        Kind::Qdisc => apply_qdisc(store, value, target),
        Kind::Switch(backend, entries) => write_switch(backend, entries, value),
        Kind::SysctlValue(keys) => {
            let parts: Vec<&str> = value.split('+').collect();
            if parts.len() != keys.len() {
                return Err("value does not match the sysctl keys".to_string());
            }
            for (key, part) in keys.iter().zip(parts) {
                sysctl_write(key, part)?;
            }
            Ok(())
        }
        Kind::IpReach => ip_reach_apply(value),
        Kind::LowLatency => low_latency_apply(store, value),
    }
}

fn is_safe_disc(disc: &str) -> bool {
    !disc.is_empty() && disc.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn restore_prior(store: &Store, id: &str, prior: &Prior) -> Result<(), String> {
    match prior {
        Prior::Qdisc(list) => {
            for (iface, disc) in list {
                if !real_disc(disc) {
                    continue;
                }
                let ok = if qdisc_spec(store, disc, iface).is_some() {
                    apply_qdisc(store, disc, iface).is_ok()
                } else {
                    is_safe_disc(disc) && qdisc_apply_interface(iface, disc).is_ok()
                };
                if !ok {
                    return Err(format!("restore {disc} on {iface} failed"));
                }
            }
            Ok(())
        }
        Prior::Value { norm, raw } => match (raw, find_tweak(id).map(|t| t.kind)) {
            (Some(raw), Some(Kind::Switch(backend, _))) => restore_switch(backend, raw),
            _ => apply_tweak(store, id, norm, "all"),
        },
    }
}

fn verify_tweak(id: &str, value: &str) -> bool {
    live_state(id).as_deref() == Some(value)
}

fn verify_prior(id: &str, prior: &Prior) -> bool {
    match prior {
        Prior::Qdisc(expected) => {
            let current = qdisc_list();
            expected.iter().all(|(iface, disc)| {
                !real_disc(disc)
                    || current
                        .iter()
                        .find(|(n, _)| n == iface)
                        .is_none_or(|(_, v)| v == disc)
            })
        }
        Prior::Value { norm, .. } => live_state(id).as_deref() == Some(norm.as_str()),
    }
}

const PRIO_CHAIN: &str = "GamePrio";

fn parse_package_uid(text: &str) -> Option<u32> {
    text.lines().find_map(|line| {
        let (_, rest) = line.split_once("uid:")?;
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        digits.parse().ok()
    })
}

fn package_uid(package: &str) -> Option<u32> {
    let output = run_command("pm", &["list", "packages", "-U", package])?;
    output
        .status
        .success()
        .then(|| parse_package_uid(&String::from_utf8_lossy(&output.stdout)))
        .flatten()
}

fn netfilter_bin(name: &str) -> Option<String> {
    static IPTABLES: OnceLock<Option<String>> = OnceLock::new();
    static IP6TABLES: OnceLock<Option<String>> = OnceLock::new();
    let slot = match name {
        "iptables" => &IPTABLES,
        "ip6tables" => &IP6TABLES,
        _ => return None,
    };
    slot.get_or_init(|| {
        let mut candidates = vec![name.to_string()];
        for dir in [
            "/system/bin",
            "/system/xbin",
            "/vendor/bin",
            "/product/bin",
            "/system_ext/bin",
        ] {
            candidates.push(format!("{dir}/{name}"));
        }
        candidates.into_iter().find(|path| {
            Command::new(path)
                .arg("-V")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        })
    })
    .clone()
}

fn netfilter_target_ok(targets: &str, name: &str) -> bool {
    match fs::read_to_string(targets) {
        Ok(text) => text.split_whitespace().any(|t| t == name),
        Err(_) => true,
    }
}

fn nf(bin: &str, args: &[&str]) -> bool {
    Command::new(bin)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn priority_hook_clear(bin: &str, iface: &str) {
    for _ in 0..8 {
        if !nf(
            bin,
            &[
                "-w", "-t", "mangle", "-D", "OUTPUT", "-o", iface, "-j", PRIO_CHAIN,
            ],
        ) {
            break;
        }
    }
}

fn priority_chain_clear(bin: &str) {
    nf(bin, &["-w", "-t", "mangle", "-F", PRIO_CHAIN]);
    nf(bin, &["-w", "-t", "mangle", "-X", PRIO_CHAIN]);
}

fn priority_clear(ifaces: &[String]) {
    for name in ["iptables", "ip6tables"] {
        let Some(bin) = netfilter_bin(name) else {
            continue;
        };
        for iface in ifaces {
            priority_hook_clear(&bin, iface);
        }
        priority_chain_clear(&bin);
    }
}

fn priority_hook_apply(bin: &str, iface: &str) -> bool {
    nf(
        bin,
        &[
            "-w", "-t", "mangle", "-C", "OUTPUT", "-o", iface, "-j", PRIO_CHAIN,
        ],
    ) || nf(
        bin,
        &[
            "-w", "-t", "mangle", "-A", "OUTPUT", "-o", iface, "-j", PRIO_CHAIN,
        ],
    )
}

fn priority_rules_ok(text: &str) -> bool {
    ["udp", "tcp"].iter().all(|proto| {
        text.lines().any(|line| {
            line.contains(" -j DSCP ")
                && line.contains(&format!(" -p {proto} "))
                && (line.contains("0x2e") || line.contains("EF"))
        })
    })
}

fn priority_chain_ok(bin: &str) -> bool {
    let Some(out) = run_command(bin, &["-w", "-t", "mangle", "-S", PRIO_CHAIN]) else {
        return false;
    };
    out.status.success() && priority_rules_ok(&String::from_utf8_lossy(&out.stdout))
}

fn priority_active(state: &PriorityRuntime) -> bool {
    let mut active = 0;
    for (name, targets) in [
        ("iptables", "/proc/net/ip_tables_targets"),
        ("ip6tables", "/proc/net/ip6_tables_targets"),
    ] {
        let Some(bin) = netfilter_bin(name) else {
            continue;
        };
        if !netfilter_target_ok(targets, "DSCP") {
            continue;
        }
        let hooks_ok = priority_chain_ok(&bin)
            && state.ifaces.iter().all(|iface| {
                nf(
                    &bin,
                    &[
                        "-w", "-t", "mangle", "-C", "OUTPUT", "-o", iface, "-j", PRIO_CHAIN,
                    ],
                )
            });
        if !hooks_ok {
            return false;
        }
        active += 1;
    }
    active > 0
}

fn prio_rule<'a>(uid: &'a str, proto: &'a str) -> [&'a str; 15] {
    [
        "-w",
        "-t",
        "mangle",
        "-A",
        PRIO_CHAIN,
        "-m",
        "owner",
        "--uid-owner",
        uid,
        "-p",
        proto,
        "-j",
        "DSCP",
        "--set-dscp-class",
        "EF",
    ]
}

fn prio_return_rule(uid: &str) -> [&str; 11] {
    [
        "-w",
        "-t",
        "mangle",
        "-A",
        PRIO_CHAIN,
        "-m",
        "owner",
        "--uid-owner",
        uid,
        "-j",
        "RETURN",
    ]
}

fn parse_netpolicy_enabled(text: &str) -> bool {
    text.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|t| t.eq_ignore_ascii_case("enabled") || t.eq_ignore_ascii_case("true"))
}

fn parse_netpolicy_whitelist_has(text: &str, uid: u32) -> bool {
    let target = uid.to_string();
    text.split(|c: char| !c.is_ascii_digit())
        .any(|tok| tok == target)
}

fn cmd_netpolicy(args: &[&str]) -> Option<Output> {
    let mut all = Vec::with_capacity(args.len() + 1);
    all.push("netpolicy");
    all.extend_from_slice(args);
    run_command("cmd", &all).filter(|o| o.status.success())
}

fn netpolicy_apply(uid: u32) -> (bool, bool) {
    let Some(get_out) = cmd_netpolicy(&["get", "restrict-background"]) else {
        return (false, false);
    };
    let Some(wl_out) = cmd_netpolicy(&["list", "restrict-background-whitelist"]) else {
        return (false, false);
    };
    let was_enabled = parse_netpolicy_enabled(&stdout_trim(&get_out));
    let uid_text = uid.to_string();
    let wl_added = if parse_netpolicy_whitelist_has(&stdout_trim(&wl_out), uid) {
        false
    } else if cmd_netpolicy(&["add", "restrict-background-whitelist", &uid_text]).is_some() {
        true
    } else {
        return (false, false);
    };
    let ds_enabled = if was_enabled {
        false
    } else if cmd_netpolicy(&["set", "restrict-background", "true"]).is_some() {
        true
    } else {
        if wl_added {
            let _ = cmd_netpolicy(&["remove", "restrict-background-whitelist", &uid_text]);
        }
        return (false, false);
    };
    (ds_enabled, wl_added)
}

fn netpolicy_revert(uid: Option<u32>, ds_enabled: bool, wl_added: bool) {
    if ds_enabled {
        let _ = cmd_netpolicy(&["set", "restrict-background", "false"]);
    }
    if wl_added && let Some(u) = uid {
        let uid_text = u.to_string();
        let _ = cmd_netpolicy(&["remove", "restrict-background-whitelist", &uid_text]);
    }
}

fn priority_chain_apply(bin: &str, uid: u32, gms_uid: Option<u32>, targets: &str) -> Option<bool> {
    let uid_text = uid.to_string();
    nf(bin, &["-w", "-t", "mangle", "-N", PRIO_CHAIN]);
    if !nf(bin, &["-w", "-t", "mangle", "-F", PRIO_CHAIN]) {
        return None;
    }
    let installed = netfilter_target_ok(targets, "DSCP")
        && ["udp", "tcp"]
            .iter()
            .all(|proto| nf(bin, &prio_rule(&uid_text, proto)));
    if !installed {
        priority_chain_clear(bin);
        return None;
    }
    let gms_ok = match gms_uid.filter(|&g| g != uid) {
        Some(gms) => nf(bin, &prio_return_rule(&gms.to_string())),
        None => true,
    };
    let cs1_ok = nf(bin, &prio_return_rule(&uid_text))
        && gms_ok
        && nf(bin, &prio_return_rule("0-9999"))
        && nf(
            bin,
            &[
                "-w",
                "-t",
                "mangle",
                "-A",
                PRIO_CHAIN,
                "-j",
                "DSCP",
                "--set-dscp-class",
                "CS1",
            ],
        );
    Some(cs1_ok)
}

fn priority_apply(package: &str, keep_ds: bool) -> Result<PriorityRuntime, String> {
    let ifaces = net_interfaces();
    if ifaces.is_empty() {
        return Err("no eligible interface".to_string());
    }
    let uid = package_uid(package).ok_or_else(|| "uid unavailable".to_string())?;
    let gms_uid = package_uid("com.google.android.gms");
    let mut active = 0;
    let mut cs1_active = false;
    for (name, targets) in [
        ("iptables", "/proc/net/ip_tables_targets"),
        ("ip6tables", "/proc/net/ip6_tables_targets"),
    ] {
        let Some(bin) = netfilter_bin(name) else {
            continue;
        };
        let Some(cs1_ok) = priority_chain_apply(&bin, uid, gms_uid, targets) else {
            continue;
        };
        let mut hooks = 0;
        for iface in &ifaces {
            if priority_hook_apply(&bin, iface) {
                hooks += 1;
            }
        }
        if hooks == 0 {
            for iface in &ifaces {
                priority_hook_clear(&bin, iface);
            }
            priority_chain_clear(&bin);
            continue;
        }
        active += 1;
        cs1_active |= cs1_ok;
    }
    if active == 0 {
        priority_clear(&ifaces);
        return Err("netfilter DSCP rules unavailable".to_string());
    }
    let (ds_enabled, wl_added) = netpolicy_apply(uid);
    let ds_enabled = ds_enabled || keep_ds;
    let mut detail = format!("dscp EF on {}", ifaces.join(", "));
    if cs1_active {
        detail.push_str(" + CS1");
    }
    if ds_enabled {
        detail.push_str(" + data-saver");
    } else if wl_added {
        detail.push_str(" + wl");
    }
    Ok(PriorityRuntime {
        package: package.to_string(),
        uid: Some(uid),
        ds_enabled,
        wl_added,
        detail,
        ifaces,
    })
}

fn priority_revert(state: &PriorityRuntime) {
    netpolicy_revert(state.uid, state.ds_enabled, state.wl_added);
    let mut seen = HashSet::new();
    let mut names = state.ifaces.clone();
    if let Ok(entries) = fs::read_dir("/sys/class/net") {
        names.extend(
            entries
                .filter_map(Result::ok)
                .map(|e| e.file_name().to_string_lossy().into_owned()),
        );
    }
    let ifaces: Vec<String> = names
        .into_iter()
        .filter(|n| valid_iface(n) && seen.insert(n.clone()))
        .collect();
    priority_clear(&ifaces);
}

fn baseline_path(store: &Store) -> PathBuf {
    store.path("Baseline.state")
}
fn has_baseline_id(text: &str, id: &str) -> bool {
    text.lines().any(|line| {
        line.strip_prefix(id)
            .is_some_and(|rest| rest.starts_with('|'))
    })
}

fn kernel_fingerprint() -> String {
    fs::read_to_string("/proc/version")
        .map(|text| text.trim().to_string())
        .unwrap_or_default()
}

fn baseline_matches(text: &str, kernel: &str) -> bool {
    !kernel.is_empty()
        && text
            .lines()
            .next()
            .and_then(|line| line.strip_prefix("KERNEL|"))
            .is_some_and(|saved| saved == kernel)
}

fn ensure_baseline_current(store: &Store) -> String {
    let path = baseline_path(store);
    let kernel = kernel_fingerprint();
    if let Ok(text) = fs::read_to_string(&path) {
        if kernel.is_empty() || baseline_matches(&text, &kernel) {
            return text;
        }
        let _ = fs::remove_file(&path);
        store.log("Info", "baseline cleared | kernel changed");
    }
    String::new()
}

fn record_baseline_with(store: &Store, id: &str, prior: &Prior, kernel: &str) {
    let path = baseline_path(store);
    let mut text = fs::read_to_string(&path).unwrap_or_default();
    if !text.is_empty() && !kernel.is_empty() && !baseline_matches(&text, kernel) {
        let _ = fs::remove_file(&path);
        text.clear();
    }
    if has_baseline_id(&text, id) {
        return;
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        if text.is_empty() && !kernel.is_empty() {
            let _ = writeln!(file, "KERNEL|{kernel}");
        }
        let _ = writeln!(file, "{id}|{}", prior.encode());
    }
}

fn record_baseline(store: &Store, id: &str, prior: &Prior) {
    record_baseline_with(store, id, prior, &kernel_fingerprint());
}

fn baseline_prior(store: &Store, id: &str) -> Option<Prior> {
    let text = ensure_baseline_current(store);
    let prefix = format!("{id}|");
    text.lines()
        .find_map(|line| line.strip_prefix(&prefix))
        .and_then(Prior::decode)
}

fn baseline_show(store: &Store) {
    let text = ensure_baseline_current(store);
    if text.is_empty() {
        println!("EMPTY");
    } else {
        print!("{text}");
    }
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
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_')
}

fn valid_iface(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 16
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_' || b == b'-')
}

fn usable_package(package: &str) -> bool {
    valid_package(package) && !transient_package(package)
}

fn package_from_text(text: &str) -> Option<String> {
    text.split(|ch: char| {
        ch.is_whitespace() || matches!(ch, ',' | '[' | ']' | '{' | '}' | '"' | '(' | ')')
    })
    .find_map(|token| {
        token
            .split_once('/')
            .filter(|(p, _)| valid_package(p))
            .map(|(p, _)| p.to_string())
    })
}

fn stream_lines<T>(
    program: &str,
    args: &[&str],
    mut check: impl FnMut(&str) -> Option<T>,
) -> Option<T> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut reader = BufReader::new(child.stdout.take()?);
    let mut buf = Vec::with_capacity(256);
    let mut found = None;
    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf).unwrap_or(0) == 0 {
            break;
        }
        let line = String::from_utf8_lossy(&buf);
        if let Some(value) = check(line.trim_end_matches(&['\r', '\n'][..])) {
            found = Some(value);
            break;
        }
    }
    drop(reader);
    if found.is_some() {
        let _ = child.kill();
    }
    let _ = child.wait();
    found
}

fn top_package() -> Option<String> {
    stream_lines("dumpsys", &["activity", "activities"], |l| {
        (l.contains("topResumedActivity")
            || l.contains("mResumedActivity")
            || l.contains("topVisibleActivity"))
        .then(|| package_from_text(l))
        .flatten()
    })
    .or_else(|| {
        stream_lines("dumpsys", &["window", "windows"], |l| {
            (l.contains("mCurrentFocus") || l.contains("mFocusedApp"))
                .then(|| package_from_text(l))
                .flatten()
        })
    })
}

fn screen_on() -> bool {
    stream_lines("dumpsys", &["power"], |line| {
        if line.contains("Display Power") || line.contains("mWakefulness=") {
            if line.contains("state=OFF") || line.contains("Asleep") {
                return Some(false);
            }
            if line.contains("state=ON") || line.contains("Awake") {
                return Some(true);
            }
        }
        None
    })
    .unwrap_or(true)
}

enum Event {
    Foreground(String),
    Resume,
    Screen(bool),
}

fn parse_event(line: &str) -> Option<Event> {
    if line.contains("screen_toggled:") {
        return Some(Event::Screen(
            line.rsplit(':').next().unwrap_or("").trim() != "0",
        ));
    }
    if line.contains("am_focused_activity")
        || line.contains("am_resume_activity")
        || line.contains("wm_on_resume_called")
    {
        return Some(package_from_text(line).map_or(Event::Resume, Event::Foreground));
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
    match (profile, store.language() == "Indonesian") {
        ("Gaming", true) => "Profil Gaming diterapkan",
        ("Multitasking", true) => "Profil Multitasking diterapkan",
        ("Gaming", false) => "Gaming profile applied",
        ("Multitasking", false) => "Multitasking profile applied",
        (_, true) => "Profil None diterapkan",
        (_, false) => "None profile applied",
    }
    .to_string()
}

static OVERLAY_READY: AtomicBool = AtomicBool::new(false);
static OVERLAY_PROBED_AT: AtomicU64 = AtomicU64::new(0);
static QUIET_DONE: AtomicBool = AtomicBool::new(false);
static OVERLAY_APK: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

fn overlay_apk_uncached() -> Option<PathBuf> {
    let output = Command::new("/system/bin/pm")
        .args(["path", OVERLAY_PACKAGE])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let path = PathBuf::from(text.lines().next()?.trim().strip_prefix("package:")?);
    path.exists().then_some(path)
}

fn overlay_apk() -> Option<PathBuf> {
    let cell = OVERLAY_APK.get_or_init(|| Mutex::new(None));
    if let Some(path) = cell
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .filter(|p| p.exists())
    {
        return Some(path.clone());
    }
    let found = overlay_apk_uncached();
    if let Some(ref path) = found {
        *cell.lock().unwrap_or_else(|e| e.into_inner()) = Some(path.clone());
        OVERLAY_READY.store(true, Ordering::Relaxed);
    }
    found
}

fn overlay_probe_cooldown_active() -> bool {
    if OVERLAY_READY.load(Ordering::Relaxed) {
        return false;
    }
    let last = OVERLAY_PROBED_AT.load(Ordering::Relaxed);
    last != 0 && epoch().saturating_sub(last) < 30
}

fn probe_overlay_ready() {
    if OVERLAY_READY.load(Ordering::Relaxed) || overlay_probe_cooldown_active() {
        return;
    }
    OVERLAY_PROBED_AT.store(epoch(), Ordering::Relaxed);
    let found = overlay_apk_uncached();
    let ready = found.is_some();
    if let Some(path) = found {
        *OVERLAY_APK
            .get_or_init(|| Mutex::new(None))
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(path);
    }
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
    if QUIET_DONE.swap(true, Ordering::Relaxed) {
        return;
    }
    let Some(apk) = overlay_apk() else {
        QUIET_DONE.store(false, Ordering::Relaxed);
        return;
    };
    match Command::new("/system/bin/app_process")
        .args(["/system/bin", "org.VinNet.Toast.Quiet"])
        .env("CLASSPATH", apk)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => wait_bounded(child, Duration::from_millis(2000)),
        Err(_) => QUIET_DONE.store(false, Ordering::Relaxed),
    }
}

fn warm_toast(store: &Store) {
    let started = Instant::now();
    probe_overlay_ready();
    if !OVERLAY_READY.load(Ordering::Relaxed) {
        return;
    }
    quiet_overlay_notification();
    if let Ok(child) = Command::new("/system/bin/am")
        .args([
            "broadcast",
            "-a",
            "org.VinNet.Toast.WARM",
            "-n",
            "org.VinNet.Toast/.ToastReceiver",
            "--include-stopped-packages",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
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
            &format!("toast | {OVERLAY_PACKAGE} not installed, skipped: {text}"),
        );
        return;
    }
    store.log("Info", &format!("toast | {text}"));
    match Command::new("/system/bin/am")
        .args([
            "broadcast",
            "-a",
            "org.VinNet.Toast.SHOW",
            "-n",
            "org.VinNet.Toast/.ToastReceiver",
            "--include-stopped-packages",
        ])
        .args([
            "--es", "text", text, "--es", "profile", profile, "--ei", "ms", TOAST_MS,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(mut child) => {
            thread::spawn(move || {
                let _ = child.wait();
            });
        }
        Err(error) => store.log("Error", &format!("toast | am failed: {error}")),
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
    priorities: HashSet<String>,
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
            priorities: store.priorities(),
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
        if self.runtime.priority.is_none() {
            priority_clear(&net_interfaces());
        }
        if self.runtime.priority.is_some() || !self.runtime.applied.is_empty() {
            self.revert_guarded();
            self.store
                .log("Info", "recovered previous session, tweaks restored");
        }
        self.screen_on = screen_on();
        if !self.store.toast_disabled() {
            probe_overlay_ready();
        }
        if self.screen_on {
            self.resolve();
        }

        let (mut logcat, mut receiver): (Option<Child>, Option<Receiver<String>>) = (None, None);
        let mut retry_at = Instant::now();
        let mut map_stamp = file_stamp(&self.store.path(PREF_FILE));
        let mut map_checked = Instant::now();
        let mut monitor = Monitor::new();

        let base_wait = |checked: Instant, mon: &Monitor| {
            let w = Duration::from_secs(5).saturating_sub(checked.elapsed());
            mon.next_due().map_or(w, |due| w.min(due))
        };

        loop {
            monitor.tick(&self.store);
            if map_checked.elapsed() >= Duration::from_secs(5) {
                map_checked = Instant::now();
                let stamp = file_stamp(&self.store.path(PREF_FILE));
                if stamp != map_stamp {
                    map_stamp = stamp;
                    let next = self.store.profiles();
                    let next_priority = self.store.priorities();
                    let changed = next != self.profiles || next_priority != self.priorities;
                    self.profiles = next;
                    self.priorities = next_priority;
                    if changed {
                        self.store.log(
                            "Info",
                            &format!(
                                "profiles reloaded | {} | priority {}",
                                self.profiles.len(),
                                self.priorities.len()
                            ),
                        );
                        if let Some(top) = top_package().filter(|p| usable_package(p)) {
                            self.front = None;
                            self.foreground(top);
                        } else {
                            self.sync_priority();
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
                thread::sleep(base_wait(map_checked, &monitor));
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
                        self.store.log(
                            "Error",
                            "foreground detector | logcat unavailable, retrying",
                        );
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
                let mut wait = base_wait(map_checked, &monitor);
                if self.screen_on {
                    if self.resolve_due {
                        wait = wait.min(self.resolve_at.map_or(Duration::ZERO, |at| {
                            RESOLVE_GAP.saturating_sub(at.elapsed())
                        }));
                    }
                    if let Some(pending) = &self.pending {
                        wait = wait.min(pending.deadline.saturating_duration_since(Instant::now()));
                    }
                }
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
                thread::sleep(
                    base_wait(map_checked, &monitor)
                        .min(retry_at.saturating_duration_since(Instant::now())),
                );
            }

            if self.screen_on
                && self.resolve_due
                && self.resolve_at.is_none_or(|at| at.elapsed() >= RESOLVE_GAP)
            {
                self.resolve();
            }
            if let Some(deadline) = self.pending.as_ref().map(|p| p.deadline)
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
            Event::Screen(true) if !self.screen_on => {
                self.screen_on = true;
                self.store.log("Info", "screen on, detection resumed");
                self.front = None;
                self.resolve();
            }
            Event::Screen(false) if self.screen_on => {
                self.screen_on = false;
                self.pending = None;
                self.store.log("Info", "screen off, detection paused");
                self.revert_guarded();
                self.front = None;
            }
            Event::Foreground(package) if self.screen_on => self.foreground(package),
            Event::Resume if self.screen_on => {
                if self.resolve_at.is_some_and(|at| at.elapsed() < RESOLVE_GAP) {
                    self.resolve_due = true;
                    return;
                }
                self.resolve();
            }
            _ => {}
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
        if !self.screen_on
            || !usable_package(&package)
            || self.front.as_deref() == Some(package.as_str())
        {
            return;
        }
        self.front = Some(package.clone());
        let desired = self.profiles.get(&package).cloned();
        self.want(desired, package);
    }

    fn want(&mut self, desired: Option<String>, package: String) {
        if desired == self.runtime.profile {
            self.pending = None;
            self.assess(&package, false);
            self.sync_priority();
            return;
        }
        if matches!(&self.pending, Some(p) if p.profile == desired) {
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
        let package = top_package()
            .filter(|p| usable_package(p))
            .unwrap_or(pending.package);
        self.front = Some(package.clone());
        let desired = self.profiles.get(&package).cloned();
        self.assess(&package, desired != self.runtime.profile);
        self.sync_priority();
    }

    fn warm(&mut self, wanted: bool) {
        if !wanted
            || self.store.toast_disabled()
            || overlay_probe_cooldown_active()
            || self
                .warm_at
                .is_some_and(|at| at.elapsed() < Duration::from_secs(1))
        {
            return;
        }
        self.warm_at = Some(Instant::now());
        let store = self.store.clone();
        thread::spawn(move || warm_toast(&store));
    }

    fn assess(&mut self, package: &str, toast: bool) {
        if !usable_package(package) || self.profiles.is_empty() {
            return;
        }
        let toast = toast && !self.store.toast_disabled();
        let desired = self.profiles.get(package).cloned();
        let current = self.runtime.profile.clone();

        if desired.is_some() && desired == current {
            if self.runtime.package.as_deref() != Some(package) {
                self.runtime.package = Some(package.to_string());
                save_runtime(&self.store, &self.runtime);
                if toast {
                    let cur = current.as_deref().unwrap_or("");
                    show_toast(&self.store, &toast_text(&self.store, cur), cur);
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
        let _lock = self.store.lock();
        let reverted = !self.runtime.applied.is_empty();
        if reverted {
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
                    &format!("profile {profile} applied for {package} | {applied} tweaks"),
                );
            }
            None => {
                let cleared = self.runtime.profile.is_some() || self.runtime.package.is_some();
                self.runtime.profile = None;
                self.runtime.package = None;
                if !reverted && cleared {
                    save_runtime(&self.store, &self.runtime);
                }
                if had_profile {
                    self.store
                        .log("Info", &format!("profile cleared for {package}"));
                }
            }
        }
    }

    fn apply_class(&mut self, profile: &str) -> usize {
        let mut applied = 0;
        let baseline_file_path = baseline_path(&self.store);
        let kernel = kernel_fingerprint();
        let mut baseline_text = ensure_baseline_current(&self.store);
        let mut baseline_file: Option<File> = None;
        for tweak in TWEAKS {
            if tweak.class.as_str() != profile {
                continue;
            }
            let Some(value) = self.store.pref(tweak.id) else {
                continue;
            };
            if !value_allowed(tweak.id, &value) {
                self.store.log(
                    "Error",
                    &format!("{} | invalid preference {value}", tweak.id),
                );
                continue;
            }
            let Some(prior) = capture_prior(tweak.id) else {
                self.store.log(
                    "Error",
                    &format!("{} | current state unreadable, skipped", tweak.id),
                );
                continue;
            };
            if !has_baseline_id(&baseline_text, tweak.id) {
                baseline_file = baseline_file.or_else(|| {
                    OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(&baseline_file_path)
                        .ok()
                });
                if let Some(file) = baseline_file.as_mut() {
                    if baseline_text.is_empty() && !kernel.is_empty() {
                        let _ = writeln!(file, "KERNEL|{kernel}");
                        let _ = writeln!(baseline_text, "KERNEL|{kernel}");
                    }
                    let _ = writeln!(file, "{}|{}", tweak.id, prior.encode());
                }
                let _ = writeln!(baseline_text, "{}|{}", tweak.id, prior.encode());
            }
            self.runtime.applied.push(Applied {
                id: tweak.id.to_string(),
                prior,
            });
            save_runtime_mode(&self.store, &self.runtime, false);
            match apply_tweak(&self.store, tweak.id, &value, "all") {
                Ok(()) if verify_tweak(tweak.id, &value) => {
                    applied += 1;
                    self.store
                        .log("Info", &format!("{} | {value} applied", tweak.id));
                }
                Ok(()) => self.store.log(
                    "Error",
                    &format!(
                        "{} | {value} not verified (live {:?})",
                        tweak.id,
                        live_state(tweak.id)
                    ),
                ),
                Err(error) => self
                    .store
                    .log("Error", &format!("{} | {value} failed: {error}", tweak.id)),
            }
        }
        applied
    }

    fn revert_guarded(&mut self) {
        if self.runtime.applied.is_empty() && self.runtime.priority.is_none() {
            return;
        }
        let _lock = self.store.lock();
        self.revert_locked();
    }

    fn revert_priority(&mut self) {
        let Some(state) = self.runtime.priority.take() else {
            return;
        };
        priority_revert(&state);
        self.store
            .log("Info", &format!("priority | {} cleared", state.package));
        save_runtime(&self.store, &self.runtime);
    }

    fn priority_target(&self) -> Option<String> {
        if !self.screen_on || self.runtime.profile.as_deref() != Some("Gaming") {
            return None;
        }
        self.runtime
            .package
            .clone()
            .filter(|p| self.priorities.contains(p))
    }

    fn sync_priority(&mut self) {
        if let Some(package) = self.priority_target() {
            if let Some(state) = &self.runtime.priority
                && state.package == package
                && state.ifaces == net_interfaces()
                && priority_active(state)
            {
                return;
            }
            let prev_ds = if let Some(mut prev) = self.runtime.priority.take() {
                let keep_ds = prev.ds_enabled;
                prev.ds_enabled = false;
                priority_revert(&prev);
                save_runtime(&self.store, &self.runtime);
                keep_ds
            } else {
                false
            };
            match priority_apply(&package, prev_ds) {
                Ok(state) => {
                    self.store
                        .log("Info", &format!("priority | {package} | {}", state.detail));
                    self.runtime.priority = Some(state);
                    save_runtime(&self.store, &self.runtime);
                }
                Err(error) => {
                    if prev_ds {
                        netpolicy_revert(None, true, false);
                    }
                    self.store
                        .log("Error", &format!("priority | {package} failed: {error}"));
                }
            }
        } else if self.runtime.priority.is_some() {
            self.revert_priority();
        }
    }

    fn revert_locked(&mut self) {
        self.revert_priority();
        let applied = std::mem::take(&mut self.runtime.applied);
        for entry in applied.iter().rev() {
            match restore_prior(&self.store, &entry.id, &entry.prior) {
                Ok(()) => {
                    if !verify_prior(&entry.id, &entry.prior) {
                        self.store
                            .log("Error", &format!("{} | restore not verified", entry.id));
                    }
                }
                Err(error) => self
                    .store
                    .log("Error", &format!("{} | restore failed: {error}", entry.id)),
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
        .map_or(0, |v| v.as_secs())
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
        if text.len() != 5 {
            return 0;
        }
        let sign = if text.as_bytes()[0] == b'-' { -1 } else { 1 };
        sign * (text[1..3].parse::<i64>().unwrap_or(0) * 3600
            + text[3..5].parse::<i64>().unwrap_or(0) * 60)
    })
}

fn stamp_text() -> String {
    let now = epoch() as i64 + zone_offset();
    let (year, month, day) = civil_from_days(now.div_euclid(86400));
    let secs = now.rem_euclid(86400);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}",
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
    let pid: u32 = fs::read_to_string(pid_path(store))
        .ok()?
        .trim()
        .parse()
        .ok()?;
    if pid == 0 {
        return None;
    }
    let proc_dir = PathBuf::from(format!("/proc/{pid}"));
    if !proc_dir.exists() {
        return None;
    }
    fs::read(proc_dir.join("cmdline")).map_or(Some(pid), |cmd| {
        String::from_utf8_lossy(&cmd)
            .contains("VinNet")
            .then_some(pid)
    })
}

fn write_pid(store: &Store) {
    let _ = atomic_write(
        &pid_path(store),
        format!("{}\n", std::process::id()).as_bytes(),
    );
}

fn wait_boot() {
    for _ in 0..120 {
        let Some(output) = run_command("getprop", &["sys.boot_completed"]) else {
            return;
        };
        if stdout_trim(&output) == "1" {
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
        Err(e) => {
            println!("FAIL:{e}");
            return false;
        }
    };
    let file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(store.path(LOG_FILE))
        .ok();
    let stderr = file.as_ref().and_then(|h| h.try_clone().ok());
    let mut command = Command::new(&exe);
    command
        .arg("run")
        .stdin(Stdio::null())
        .stdout(file.map_or_else(Stdio::null, Stdio::from))
        .stderr(stderr.map_or_else(Stdio::null, Stdio::from));
    #[cfg(unix)]
    command.process_group(0);
    if command.spawn().is_err() {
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
    let Some(_instance) = store.instance_lock() else {
        println!("ALREADY_RUNNING");
        return;
    };
    write_pid(&store);
    wait_boot();
    loop {
        if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            Engine::new(store.clone()).run()
        }))
        .is_ok()
        {
            return;
        }
        store.log("Error", "daemon restarted after a panic");
        thread::sleep(Duration::from_secs(1));
    }
}

fn cmd_status(store: &Store) {
    match daemon_pid(store) {
        Some(pid) => println!("{pid}"),
        None => {
            let _ = fs::remove_file(pid_path(store));
            println!("STOPPED");
        }
    }
}

fn cmd_profile(store: &Store, args: &[String]) {
    match args.first().map(String::as_str) {
        Some("get") => {
            let mut entries: Vec<_> = store.profiles().into_iter().collect();
            entries.sort();
            for (package, profile) in entries {
                println!("{package}={profile}");
            }
        }
        Some("set") if args.len() >= 3 => {
            let (package, profile) = (args[1].trim(), args[2].trim());
            if !valid_package(package) {
                println!("FAIL:invalid package");
                return;
            }
            if !matches!(profile, "Gaming" | "Multitasking" | "None") {
                println!("FAIL:invalid profile");
                return;
            }
            println!(
                "{}",
                if store.set_profile(package, profile) {
                    "OK"
                } else {
                    "FAIL:save"
                }
            );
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

fn cmd_priority(store: &Store, args: &[String]) {
    match args.first().map(String::as_str) {
        Some("get") => {
            let mut entries: Vec<_> = store.priorities().into_iter().collect();
            entries.sort();
            for package in entries {
                println!("{package}=1");
            }
        }
        Some("set") if args.len() >= 3 => {
            let (package, state) = (args[1].trim(), args[2].trim());
            let on = match state {
                "on" | "1" => true,
                "off" | "0" => false,
                _ => {
                    println!("FAIL:invalid state");
                    return;
                }
            };
            if !valid_package(package) {
                println!("FAIL:invalid package");
                return;
            }
            if on && store.profiles().get(package).map(String::as_str) != Some("Gaming") {
                println!("FAIL:not gaming");
                return;
            }
            println!(
                "{}",
                if store.set_priority(package, on) {
                    "OK"
                } else {
                    "FAIL:save"
                }
            );
        }
        _ => println!("usage: priority get | set <package> <on|off>"),
    }
}

fn test_tweak(store: &Store, id: &str, value: &str) -> String {
    if find_tweak(id).is_none() {
        return "FAIL:unknown tweak".to_string();
    }
    if !value_allowed(id, value) {
        return "FAIL:invalid value".to_string();
    }
    let Some(_lock) = store.lock() else {
        return "FAIL:lock".to_string();
    };
    let Some(prior) = capture_prior(id) else {
        return "FAIL:current state unreadable".to_string();
    };
    record_baseline(store, id, &prior);
    if let Err(error) = apply_tweak(store, id, value, "all") {
        let _ = restore_prior(store, id, &prior);
        return format!("FAIL:{error}");
    }
    thread::sleep(Duration::from_millis(300));
    if !verify_tweak(id, value) {
        let live = live_state(id).unwrap_or_else(|| "unreadable".to_string());
        let _ = restore_prior(store, id, &prior);
        return format!("FAIL:system reports {live} instead of {value}");
    }
    if !store.set_pref_locked(id, value) {
        let _ = restore_prior(store, id, &prior);
        return "FAIL:save".to_string();
    }
    "OK".to_string()
}

fn cmd_pref(store: &Store, args: &[String]) {
    match args.first().map(String::as_str) {
        Some("get") if args.len() >= 2 => println!("{}", store.pref(&args[1]).unwrap_or_default()),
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
        Some("clear") if args.len() >= 2 => println!(
            "{}",
            if store.clear_pref(&args[1]) {
                "OK"
            } else {
                "FAIL:save"
            }
        ),
        Some("test") if args.len() >= 3 => {
            if find_tweak(&args[1]).is_none() || !value_allowed(&args[1], &args[2]) {
                println!("FAIL:invalid request");
                return;
            }
            println!("{}", test_tweak(store, &args[1], &args[2]));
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
        println!("PROFILE:{package}={}", safe_boot_value(&profile));
    }

    let map = store.read_map(PREF_FILE);
    let mut preferences: Vec<(String, String)> = map
        .iter()
        .filter_map(|(k, v)| {
            k.strip_prefix("Pref:")
                .map(|id| (id.to_string(), v.clone()))
        })
        .collect();
    for tweak in TWEAKS {
        if !preferences.iter().any(|(id, _)| id == tweak.id)
            && let Some(value) = map.get(tweak.id)
        {
            preferences.push((tweak.id.to_string(), value.clone()));
        }
    }
    preferences.sort();
    for (id, value) in preferences {
        println!("PREF:{id}={}", safe_boot_value(&value));
    }
}

fn cmd_tweaks() {
    for t in TWEAKS {
        println!("{}={}", t.id, t.class.as_str());
    }
}

fn cmd_log(store: &Store, args: &[String]) {
    let count = args.first().and_then(|v| v.parse().ok()).unwrap_or(60usize);
    match fs::read_to_string(store.path(LOG_FILE)) {
        Ok(text) => {
            let lines: Vec<&str> = text.lines().collect();
            for line in &lines[lines.len().saturating_sub(count)..] {
                println!("{line}");
            }
        }
        Err(_) => println!("EMPTY"),
    }
}

fn cmd_stop(store: &Store) {
    if let Some(pid) = daemon_pid(store) {
        let _ = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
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
    if !runtime.applied.is_empty() || runtime.priority.is_some() {
        let _lock = store.lock();
        let mut engine = Engine::new(store.clone());
        engine.runtime = runtime;
        engine.revert_locked();
    }
    println!("OK");
}

fn cmd_revert(store: &Store) {
    let _lock = store.lock();
    Engine::new(store.clone()).revert_locked();
    println!("OK");
}

fn cmd_state(store: &Store) {
    let runtime = load_runtime(store);
    println!("pid={:?}", daemon_pid(store));
    println!("package={}", runtime.package.unwrap_or_default());
    println!("profile={}", runtime.profile.unwrap_or_default());
    println!("applied={}", runtime.applied.len());
    for a in &runtime.applied {
        println!("  {} | {:?}", a.id, a.prior);
    }
    match &runtime.priority {
        Some(priority) => println!(
            "priority={} ({})",
            priority.package,
            priority.ifaces.join(",")
        ),
        None => println!("priority="),
    }
    println!("profiles={}", store.profiles().len());
}

fn plain_pref(store: &Store, key: &str) -> String {
    store.with_prefs(|c| c.map.get(key).cloned().unwrap_or_default())
}
fn plain_pref_or(store: &Store, key: &str, fallback: &str) -> String {
    let value = plain_pref(store, key);
    if value.is_empty() {
        fallback.to_string()
    } else {
        value
    }
}

fn save_pref_key(store: &Store, key: &str, value: &str) -> bool {
    store.update_map(PREF_FILE, |map| {
        if key == "Pref:QDISC" {
            map.retain(|n, _| !(n.starts_with("Pref:QDISC:") || n.starts_with("QDISC:")));
        }
        map.insert(key.to_string(), value.to_string());
    })
}

fn raw_live(id: &str) -> Option<String> {
    match find_tweak(id)?.kind {
        Kind::IpReach => {
            let output = run_command("cmd", &["wifi", "get-ipreach-disconnect"])?;
            output
                .status
                .success()
                .then(|| stdout_trim(&output))
                .filter(|s| !s.is_empty())
        }
        Kind::LowLatency => {
            let output = run_command("dumpsys", &["wifi"])?;
            if !output.status.success() {
                return None;
            }
            Some((low_latency_mask(&String::from_utf8_lossy(&output.stdout))? % 4).to_string())
        }
        Kind::Switch(backend, entries) => {
            let raw = read_switch_raw(backend, entries)?;
            let map: HashMap<&str, &str> =
                raw.split(';').filter_map(|p| p.split_once('=')).collect();
            if entries.len() == 1 {
                return map.get(entries[0].0).map(|v| (*v).to_string());
            }
            let all_on = entries
                .iter()
                .all(|(k, on, _)| map.get(k).copied() == Some(*on));
            Some(if all_on { entries[0].1 } else { entries[0].2 }.to_string())
        }
        Kind::SysctlValue(keys) => keys
            .iter()
            .map(|k| sysctl_read(k))
            .collect::<Option<Vec<_>>>()
            .map(|p| p.join("+")),
        Kind::Qdisc => None,
    }
}

fn cmd_check(store: &Store, id: &str) {
    if id == "QDISC" {
        let list = qdisc_list();
        if list.is_empty() {
            println!("- -");
        } else {
            for (i, d) in list {
                println!("{i} {d}");
            }
        }
        return;
    }
    if let Some(value) = raw_live(id) {
        store.log("Debug", &format!("check | {id} | live {value}"));
        println!("{value}");
    }
}

fn cmd_probe_qdisc() {
    if tc_bin().is_none() {
        return;
    }
    for key in [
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
    ] {
        if tc_replace(&["replace", "dev", "lo", "root", key]) {
            println!("{key}");
        }
    }
    let _ = tc(&["del", "dev", "lo", "root"]);
}

fn parse_tcp_cc_available(text: &str) -> Vec<String> {
    text.split_whitespace().map(str::to_string).collect()
}

fn tcp_cc_available() -> Vec<String> {
    sysctl_read("net.ipv4.tcp_available_congestion_control")
        .map(|text| parse_tcp_cc_available(&text))
        .unwrap_or_default()
}

fn cmd_probe_tcp_cc() {
    for algo in tcp_cc_available() {
        println!("{algo}");
    }
}

fn cmd_uplink(store: &Store, args: &[String]) {
    let Some(value) = args
        .first()
        .filter(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()))
    else {
        std::process::exit(1);
    };
    if !save_pref_key(store, "UpMbit", value) {
        std::process::exit(1);
    }
    store.log(
        "Info",
        &format!("uplink | {value} Mbps saved for cake bandwidth"),
    );
}

fn cmd_setting(store: &Store, name: &str, args: &[String]) {
    match (name, args.first().map(String::as_str)) {
        ("log_level", None) => println!("{}", plain_pref_or(store, "LogLevel", "Error")),
        ("log_level", Some("Off")) => {
            if save_pref_key(store, "LogLevel", "Off") {
                let _ = fs::remove_file(store.path(LOG_FILE));
            } else {
                std::process::exit(1);
            }
        }
        ("log_level", Some(level @ ("Error" | "Info" | "Debug"))) => {
            if !save_pref_key(store, "LogLevel", level) {
                std::process::exit(1);
            }
            let buffer = plain_pref_or(store, "LogBuffer", "32k");
            store.compact_log(
                log_buffer_cap(Some(buffer.as_str())),
                level_rank(level),
                true,
            );
            store.log("Info", &format!("settings | log level {level}"));
        }
        ("log_buffer", None) => println!("{}", plain_pref_or(store, "LogBuffer", "32k")),
        ("log_buffer", Some(size @ ("2k" | "8k" | "32k" | "128k" | "512k"))) => {
            if !save_pref_key(store, "LogBuffer", size) {
                std::process::exit(1);
            }
        }
        ("theme", None) => println!("{}", plain_pref_or(store, "Theme", "Material")),
        ("theme", Some(theme @ ("Material" | "MiuiX"))) => {
            if !save_pref_key(store, "Theme", theme) {
                std::process::exit(1);
            }
        }
        ("language", None) => {
            let value = plain_pref(store, "Language");
            println!(
                "{}",
                if value == "Indonesia" {
                    "Indonesian"
                } else {
                    &value
                }
            );
        }
        ("language", Some(lang @ ("English" | "Indonesian" | "Indonesia"))) => {
            if !save_pref_key(
                store,
                "Language",
                if lang == "Indonesia" {
                    "Indonesian"
                } else {
                    lang
                },
            ) {
                std::process::exit(1);
            }
        }
        ("disable_toast", None) => println!("{}", plain_pref_or(store, "DisableToast", "0")),
        ("disable_toast", Some(val @ ("0" | "1"))) => {
            if !save_pref_key(store, "DisableToast", val) {
                std::process::exit(1);
            }
        }
        _ => std::process::exit(1),
    }
}

fn cmd_export_log(store: &Store) {
    let text = fs::read_to_string(store.path(LOG_FILE)).unwrap_or_default();
    if text.trim().is_empty() {
        eprintln!("EMPTY");
        std::process::exit(2);
    }
    let sent = Command::new("am")
        .args([
            "start",
            "--user",
            "0",
            "-a",
            "android.intent.action.SEND",
            "-t",
            "text/plain",
            "--es",
            "android.intent.extra.TEXT",
        ])
        .arg(text)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    if !sent {
        std::process::exit(1);
    }
}

fn cmd_log_append(store: &Store, args: &[String]) {
    for line in args {
        let (level, rest) = line
            .split_once(' ')
            .unwrap_or((line.as_str(), line.as_str()));
        let (tag, message) = rest.split_once(": ").unwrap_or((rest, rest));
        store.log(level, &format!("{tag}: {message}"));
    }
}

fn cmd_save(store: &Store, args: &[String]) {
    let (Some(id), Some(value)) = (args.first(), args.get(1)) else {
        println!("FAIL:invalid request");
        std::process::exit(1);
    };
    let target = args.get(2).map_or("all", String::as_str);
    if id == "QDISC" {
        if qdisc_spec(store, value, "").is_none() {
            println!("FAIL:unsupported value");
            std::process::exit(1);
        }
        let key = if target == "all" {
            "Pref:QDISC".to_string()
        } else {
            format!("Pref:QDISC:{target}")
        };
        if !save_pref_key(store, &key, value) {
            println!("FAIL:save");
            std::process::exit(1);
        }
    } else if id == "TCP Congestion Control" {
        if !value_allowed(id, value) || !tcp_cc_available().iter().any(|algo| algo == value) {
            println!("FAIL:unsupported value");
            std::process::exit(1);
        }
        if !store.set_pref(id, value) {
            println!("FAIL:save");
            std::process::exit(1);
        }
    } else if !value_allowed(id, value) || !store.set_pref(id, value) {
        println!("FAIL:invalid request");
        std::process::exit(1);
    }
    let active = load_runtime(store).profile.unwrap_or_default();
    let class = find_tweak(id).map_or("", |t| t.class.as_str());
    if !active.is_empty() && active == class {
        if let Some(prior) = capture_prior(id) {
            record_baseline(store, id, &prior);
        }
        if let Err(error) = apply_tweak(store, id, value, target) {
            store.log(
                "Error",
                &format!("{id} | {value} saved, immediate apply failed: {error}"),
            );
        }
    } else {
        store.log(
            "Debug",
            &format!(
                "{id} | {value} saved, {} inactive",
                if class.is_empty() {
                    "no profile"
                } else {
                    class
                }
            ),
        );
    }
    println!("OK");
}

fn cmd_apply(store: &Store, args: &[String]) {
    let (Some(id), Some(value)) = (args.first(), args.get(1)) else {
        println!("FAIL:invalid request");
        std::process::exit(1);
    };
    let target = args.get(2).map_or("all", String::as_str);
    if find_tweak(id).is_none() || !value_allowed(id, value) {
        println!("FAIL:invalid request");
        std::process::exit(1);
    }
    if id == "TCP Congestion Control" && !tcp_cc_available().iter().any(|algo| algo == value) {
        println!("FAIL:unsupported value");
        std::process::exit(1);
    }
    let key = if id == "QDISC" {
        if target == "all" {
            "Pref:QDISC".to_string()
        } else {
            format!("Pref:QDISC:{target}")
        }
    } else {
        format!("Pref:{id}")
    };
    if let Some(prior) = capture_prior(id) {
        record_baseline(store, id, &prior);
    }
    if !save_pref_key(store, &key, value) {
        println!("FAIL:save");
        std::process::exit(1);
    }
    if let Err(error) = apply_tweak(store, id, value, target) {
        store.log("Error", &format!("{id} | {value} failed: {error}"));
        println!("FAIL:{error}");
        std::process::exit(1);
    }
    let verified = matches!(
        find_tweak(id).map(|t| t.kind),
        Some(Kind::Qdisc | Kind::LowLatency)
    ) || verify_tweak(id, value);
    if !verified {
        let live = live_state(id).unwrap_or_else(|| "unreadable".to_string());
        store.log(
            "Error",
            &format!("{id} | {value} not verified (live {live})"),
        );
        println!("FAIL:system reports {live} instead of {value}");
        std::process::exit(1);
    }
    store.log("Info", &format!("{id} | {value} applied"));
    println!("OK");
}

fn cmd_reset(store: &Store, args: &[String]) {
    let Some(id) = args.first() else {
        println!("FAIL:invalid request");
        std::process::exit(1);
    };
    let Some(tweak) = find_tweak(id) else {
        println!("FAIL:invalid request");
        std::process::exit(1);
    };
    let target = args.get(1).map_or("all", String::as_str);
    let _lock = store.lock();
    let mut runtime = load_runtime(store);
    let active = runtime.profile.as_deref() == Some(tweak.class.as_str());
    let direct_qdisc = id == "QDISC" && target != "all";
    if active || direct_qdisc {
        let base = runtime
            .applied
            .iter()
            .find(|entry| entry.id == *id)
            .map(|entry| entry.prior.clone())
            .or_else(|| baseline_prior(store, id));
        if let Some(prior) = base {
            let scoped = match (prior, direct_qdisc) {
                (Prior::Qdisc(list), true) => {
                    let one: Vec<(String, String)> =
                        list.into_iter().filter(|(i, _)| i == target).collect();
                    (!one.is_empty()).then_some(Prior::Qdisc(one))
                }
                (other, _) => Some(other),
            };
            if let Some(target_prior) = scoped
                && let Err(error) = restore_prior(store, id, &target_prior)
            {
                store.log("Error", &format!("{id} | reset failed: {error}"));
                println!("FAIL:{error}");
                std::process::exit(1);
            }
            if active {
                if direct_qdisc {
                    runtime.applied.retain_mut(|entry| {
                        if entry.id != *id {
                            return true;
                        }
                        if let Prior::Qdisc(list) = &mut entry.prior {
                            list.retain(|(i, _)| i != target);
                            return !list.is_empty();
                        }
                        true
                    });
                } else {
                    runtime.applied.retain(|entry| entry.id != *id);
                }
                save_runtime(store, &runtime);
            }
        } else {
            store.log("Debug", &format!("{id} | reset without baseline"));
        }
    }

    let mut map = store.read_map_raw(PREF_FILE);
    if id == "QDISC" && target == "all" {
        map.retain(|k, _| {
            k != "Pref:QDISC"
                && k != "QDISC"
                && !k.starts_with("Pref:QDISC:")
                && !k.starts_with("QDISC:")
        });
    } else if id == "QDISC" {
        let global = map
            .remove("Pref:QDISC")
            .or_else(|| map.remove("QDISC"));
        if let Some(value) = global {
            for (iface, _) in qdisc_list() {
                if iface != target {
                    map.entry(format!("Pref:QDISC:{iface}"))
                        .or_insert_with(|| value.clone());
                }
            }
        }
        map.remove(&format!("Pref:QDISC:{target}"));
        map.remove(&format!("QDISC:{target}"));
    } else {
        map.remove(&format!("Pref:{id}"));
        map.remove(id.as_str());
    }
    if !store.write_map(PREF_FILE, &map) {
        println!("FAIL:save");
        std::process::exit(1);
    }
    store.log("Info", &format!("{id} | reset ({target})"));
    println!("OK");
}

fn cmd_boot_state(store: &Store) {
    let _ = ensure_baseline_current(store);
    let status = daemon_pid(store).map(|p| p.to_string()).unwrap_or_else(|| {
        start_daemon(store);
        daemon_pid(store).map_or_else(|| "STOPPED".to_string(), |p| p.to_string())
    });
    println!(
        "STATUS:{}",
        if status.is_empty() {
            "STOPPED"
        } else {
            &status
        }
    );
    let runtime = load_runtime(store);
    println!("STATE:package={}", runtime.package.unwrap_or_default());
    println!("STATE:profile={}", runtime.profile.unwrap_or_default());
    println!("STATE:applied={}", runtime.applied.len());
    println!("SETTING:language={}", plain_pref(store, "Language"));
    println!(
        "SETTING:disable_toast={}",
        plain_pref_or(store, "DisableToast", "0")
    );
    println!("SETTING:theme={}", plain_pref(store, "Theme"));
    println!(
        "SETTING:log_level={}",
        plain_pref_or(store, "LogLevel", "Error")
    );
    println!(
        "SETTING:log_buffer={}",
        plain_pref_or(store, "LogBuffer", "32k")
    );
    cmd_bootstrap(store);
    for (iface, disc) in qdisc_list() {
        println!("QDISC:{iface} {disc}");
    }
    let tcp_cc = tcp_cc_available();
    if !tcp_cc.is_empty() {
        println!("TCPCC:{}", tcp_cc.join(" "));
    }
    for id in BOOT_LIVE_IDS {
        if let Some(value) = raw_live(id) {
            println!("LIVE:{id}={}", value.lines().next().unwrap_or(""));
        }
    }
}

fn which(program: &str) -> Option<PathBuf> {
    std::env::var("PATH")
        .unwrap_or_default()
        .split(':')
        .filter(|d| !d.is_empty())
        .chain([
            "/sbin",
            "/system/bin",
            "/system/xbin",
            "/vendor/bin",
            "/product/bin",
            "/system_ext/bin",
        ])
        .map(|d| Path::new(d).join(program))
        .find(|p| p.is_file())
}

fn module_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()?
        .parent()?
        .parent()?
        .parent()
        .map(Path::to_path_buf)
}
fn getprop(key: &str) -> String {
    run_command("getprop", &[key])
        .map(|o| stdout_trim(&o))
        .unwrap_or_default()
}

fn diagnose(store: &Store) {
    let abi = getprop("ro.product.cpu.abi");
    let arch = if abi.starts_with("arm64") {
        "Supported (arm64)"
    } else if abi.starts_with("armeabi") {
        "Supported (arm)"
    } else {
        "Unsupported"
    };
    store.log("Info", &format!("diagnose | ABI={abi} Architecture={arch}"));
    let kernel = run_command("uname", &["-r"])
        .map(|o| stdout_trim(&o))
        .unwrap_or_default();
    store.log(
        "Info",
        &format!(
            "diagnose | device={} {} android={} kernel={kernel}",
            getprop("ro.product.brand"),
            getprop("ro.product.model"),
            getprop("ro.build.version.release")
        ),
    );
    let version = module_dir()
        .map(|d| d.join("module.prop"))
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|t| {
            t.lines()
                .find_map(|l| l.strip_prefix("version="))
                .map(str::to_string)
        })
        .unwrap_or_default();
    store.log("Info", &format!("diagnose | module={version}"));
    for binary in ["ping", "awk", "tc", "resetprop"] {
        match which(binary) {
            Some(path) => store.log(
                "Debug",
                &format!("diagnose | {binary} found at {}", path.display()),
            ),
            None => store.log("Error", &format!("diagnose | {binary} MISSING")),
        }
    }
    let probe = store.dir.join(".WriteProbe");
    if fs::write(&probe, b"").is_ok() {
        let _ = fs::remove_file(&probe);
        store.log(
            "Debug",
            &format!("diagnose | {} writable", store.dir.display()),
        );
    } else {
        store.log(
            "Error",
            &format!("diagnose | {} NOT writable", store.dir.display()),
        );
    }
}

fn write_data_head(store: &Store) {
    let meta = module_dir()
        .map(|d| d.join("module.prop"))
        .and_then(|p| fs::read_to_string(p).ok())
        .unwrap_or_default();
    let field = |key: &str| meta.lines().find_map(|l| l.strip_prefix(key)).unwrap_or("");
    let root = if which("ksud").is_some() {
        "KernelSU"
    } else if which("apd").is_some() {
        "APatch"
    } else if which("magisk").is_some() {
        "Magisk"
    } else {
        "Unknown"
    };
    let kernel = run_command("uname", &["-r"])
        .map(|o| stdout_trim(&o))
        .unwrap_or_default();
    let mut json = String::with_capacity(512);
    json.push('{');
    let mut first = true;
    let mut push = |json: &mut String, key: &str, value: &str| {
        if !first {
            json.push(',');
        }
        first = false;
        let _ = write!(json, "\"{key}\":\"");
        push_json_escaped(json, value);
        json.push('"');
    };
    for (k, v) in [
        ("ID", field("id=")),
        ("Name", field("name=")),
        ("Version", field("version=")),
        ("VersionCode", field("versionCode=")),
        ("Author", field("author=")),
        ("Description", field("description=")),
    ] {
        push(&mut json, k, v);
    }
    for (k, v) in [
        ("Brand", getprop("ro.product.brand")),
        ("Model", getprop("ro.product.model")),
        ("Android", getprop("ro.build.version.release")),
        ("Kernel", kernel),
        ("Architecture", getprop("ro.product.cpu.abi")),
        ("Root", root.to_string()),
    ] {
        push(&mut json, k, &v);
    }
    json.push_str(",\"Latency\":\"—\",\"Jitter\":\"—\",\"Loss\":0,\"Timestamp\":0}\n");
    let _ = atomic_write_opt(&store.path("Data.json"), json.as_bytes(), false);
}

fn cmd_boot(store: &Store) {
    wait_boot();
    if daemon_pid(store).is_some() {
        return;
    }
    if fs::write("/proc/self/oom_score_adj", "-1000\n").is_err() {
        let _ = fs::write("/proc/self/oom_score_adj", "0\n");
    }
    start_daemon(store);
    thread::sleep(Duration::from_secs(3));
    let _ = ensure_baseline_current(store);
    diagnose(store);
    write_data_head(store);
}

fn usage() {
    println!("VinNet {}", env!("CARGO_PKG_VERSION"));
    println!("  boot | start | stop | status | run");
    println!("  bootstrap | boot-state");
    println!("  profile get | set <package> <Gaming|Multitasking|None> | clear <package>");
    println!("  priority get | set <package> <on|off>");
    println!("  pref get <id> | set <id> <value> | clear <id> | test <id> <value>");
    println!("  tweaks | foreground | state | revert | baseline | daemon-log [lines]");
    println!("  check <id> | probe-qdisc | probe-tcp-cc | uplink <mbps>");
    println!("  log_level | log_buffer | theme | language | disable_toast [value]");
    println!("  save <id> <value> [target] | apply <id> <value> [target] | reset <id> [target]");
    println!("  log <level> <tag>: <message> ... | export_log | toast <message>");
}

fn main() {
    let store = Store::new();
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("run") => run_daemon(store),
        Some("boot") => cmd_boot(&store),
        Some("start") => {
            start_daemon(&store);
        }
        Some("stop") => cmd_stop(&store),
        Some("status") => cmd_status(&store),
        Some("foreground") => println!("{}", top_package().as_deref().unwrap_or("—")),
        Some("bootstrap") => cmd_bootstrap(&store),
        Some("boot-state") => cmd_boot_state(&store),
        Some("profile") => cmd_profile(&store, &args[1..]),
        Some("priority") => cmd_priority(&store, &args[1..]),
        Some("pref") => cmd_pref(&store, &args[1..]),
        Some("tweaks") => cmd_tweaks(),
        Some("check") => cmd_check(&store, args.get(1).map_or("", String::as_str)),
        Some("probe-qdisc") => cmd_probe_qdisc(),
        Some("probe-tcp-cc") => cmd_probe_tcp_cc(),
        Some("uplink") => cmd_uplink(&store, &args[1..]),
        Some("log_level" | "log_buffer" | "theme" | "language" | "disable_toast") => {
            cmd_setting(&store, &args[0], &args[1..])
        }
        Some("export_log") => cmd_export_log(&store),
        Some("save") => cmd_save(&store, &args[1..]),
        Some("apply") => cmd_apply(&store, &args[1..]),
        Some("reset") => cmd_reset(&store, &args[1..]),
        Some("toast") if args.len() >= 2 => {
            probe_overlay_ready();
            quiet_overlay_notification();
            show_toast(&store, &args[1..].join(" "), "");
            println!("OK");
        }
        Some("log") => cmd_log_append(&store, &args[1..]),
        Some("daemon-log") => cmd_log(&store, &args[1..]),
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
        let map =
            parse_flat("{\"A\":\"ON\",\"B\":\"quote \\\" and \\\\ slash\",\"C\":\"line\\nbreak\"}");
        assert_eq!(map.get("A").map(String::as_str), Some("ON"));
        assert_eq!(
            map.get("B").map(String::as_str),
            Some("quote \" and \\ slash")
        );
        assert_eq!(map.get("C").map(String::as_str), Some("line\nbreak"));
        assert_eq!(map, parse_flat(&serialize_flat(&map)));
    }

    #[test]
    fn json_escapes_control_characters() {
        let mut map = HashMap::new();
        map.insert("K".to_string(), "bell\u{7} end".to_string());
        let text = serialize_flat(&map);
        assert!(text.contains("\\u0007"), "{text}");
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
    fn interface_names_are_validated() {
        assert!(valid_iface("wlan0"));
        assert!(valid_iface("rmnet_data0"));
        assert!(valid_iface("eth0.100"));
        assert!(!valid_iface(""));
        assert!(!valid_iface("wlan0;rm"));
        assert!(!valid_iface("averyveryverylongname"));
    }

    #[test]
    fn priority_runtime_round_trip() {
        let dir = std::env::temp_dir().join(format!("vinnet_priortime_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::with_dir(dir.clone());
        let runtime = Runtime {
            priority: Some(PriorityRuntime {
                package: "com.game.one".into(),
                ifaces: vec!["wlan0".into(), "rmnet_data0".into()],
                uid: Some(10234),
                ds_enabled: true,
                wl_added: true,
                detail: String::new(),
            }),
            ..Runtime::default()
        };
        save_runtime_mode(&store, &runtime, false);
        let loaded = load_runtime(&store);
        let state = loaded.priority.expect("priority state");
        assert_eq!(state.package, "com.game.one");
        assert_eq!(
            state.ifaces,
            vec!["wlan0".to_string(), "rmnet_data0".to_string()]
        );
        assert_eq!(state.uid, Some(10234));
        assert!(state.ds_enabled);
        assert!(state.wl_added);
        fs::write(store.path("Runtime.state"), "priority=com.game.old|wlan0\n").unwrap();
        assert!(load_runtime(&store).priority.is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn priority_follows_applied_profile_state() {
        let dir = std::env::temp_dir().join(format!("vinnet_priotarget_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::with_dir(dir.clone());
        assert!(store.set_profile("com.game.one", "Gaming"));
        assert!(store.set_priority("com.game.one", true));
        let mut engine = Engine::new(store);
        assert_eq!(engine.priority_target(), None);

        engine.runtime.profile = Some("Gaming".into());
        engine.runtime.package = Some("com.game.one".into());
        assert_eq!(engine.priority_target().as_deref(), Some("com.game.one"));

        engine.runtime.package = Some("com.game.two".into());
        assert_eq!(engine.priority_target(), None);

        engine.runtime.package = Some("com.game.one".into());
        engine.runtime.profile = Some("Multitasking".into());
        assert_eq!(engine.priority_target(), None);

        engine.runtime.profile = Some("Gaming".into());
        engine.screen_on = false;
        assert_eq!(engine.priority_target(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn priority_rules_require_both_protocols() {
        let full = "-A GamePrio -p udp -m owner --uid-owner 10344 -j DSCP --set-dscp 0x2e\n\
                    -A GamePrio -p tcp -m owner --uid-owner 10344 -j DSCP --set-dscp 0x2e\n\
                    -A GamePrio -m owner --uid-owner 10344 -j RETURN\n\
                    -A GamePrio -m owner --uid-owner 0-9999 -j RETURN\n\
                    -A GamePrio -j DSCP --set-dscp 0x08\n";
        assert!(priority_rules_ok(full));
        assert!(!priority_rules_ok(
            "-A GamePrio -p udp -m owner --uid-owner 10344 -j DSCP --set-dscp 0x2e\n"
        ));
        assert!(priority_rules_ok(
            "-A GamePrio -p udp -j DSCP --set-dscp-class EF\n\
             -A GamePrio -p tcp -j DSCP --set-dscp-class EF\n\
             -A GamePrio -j DSCP --set-dscp-class CS1\n"
        ));
        assert!(!priority_rules_ok(
            "-A GamePrio -j DSCP --set-dscp 0x08\n\
             -A GamePrio -j DSCP --set-dscp-class CS1\n"
        ));
    }

    #[test]
    fn netpolicy_output_parsing() {
        assert!(parse_netpolicy_enabled(
            "Restrict background status: enabled"
        ));
        assert!(parse_netpolicy_enabled("ENABLED"));
        assert!(parse_netpolicy_enabled("true"));
        assert!(!parse_netpolicy_enabled(
            "Restrict background status: disabled"
        ));
        assert!(!parse_netpolicy_enabled("false"));
        assert!(!parse_netpolicy_enabled(""));

        let wl = "Restrict background whitelisted UIDs: 1012 10123\nUID:10456";
        assert!(parse_netpolicy_whitelist_has(wl, 1012));
        assert!(parse_netpolicy_whitelist_has(wl, 10123));
        assert!(parse_netpolicy_whitelist_has(wl, 10456));
        assert!(!parse_netpolicy_whitelist_has(wl, 101));
        assert!(!parse_netpolicy_whitelist_has(wl, 10124));
        assert!(!parse_netpolicy_whitelist_has("", 10123));
    }

    #[test]
    fn cake_qdisc_uses_diffserv4() {
        let dir = std::env::temp_dir().join(format!("vinnet_cakediff_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::with_dir(dir.clone());
        assert_eq!(
            qdisc_spec(&store, "cake", "wlan0").as_deref(),
            Some("cake diffserv4")
        );
        assert!(store.set_pref("UpMbit", "10"));
        assert_eq!(
            qdisc_spec(&store, "cake", "wlan0").as_deref(),
            Some("cake bandwidth 9000kbit diffserv4")
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn priority_marks_tcp_and_udp() {
        for proto in ["udp", "tcp"] {
            let rule = prio_rule("10123", proto);
            assert_eq!(rule[4], PRIO_CHAIN);
            assert_eq!(&rule[5..9], &["-m", "owner", "--uid-owner", "10123"]);
            assert_eq!(rule[9], "-p");
            assert_eq!(rule[10], proto);
            assert_eq!(&rule[11..], &["-j", "DSCP", "--set-dscp-class", "EF"]);
        }
    }

    #[test]
    fn package_uid_parsing() {
        assert_eq!(
            parse_package_uid("package:com.mobile.legends uid:10234\n"),
            Some(10234)
        );
        assert_eq!(parse_package_uid("package:com.foo\n"), None);
        assert_eq!(parse_package_uid(""), None);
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
    fn switch_normalization() {
        let entries = &[
            ("network_avoid_bad_wifi", "0", "1"),
            ("mobile_data_always_on", "0", "1"),
        ];
        assert_eq!(
            normalize_switch("network_avoid_bad_wifi=0;mobile_data_always_on=0", entries),
            "ON"
        );
        assert_eq!(
            normalize_switch("network_avoid_bad_wifi=1;mobile_data_always_on=1", entries),
            "OFF"
        );
        assert_eq!(
            normalize_switch("network_avoid_bad_wifi=0;mobile_data_always_on=1", entries),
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
        for algo in [
            "bbr", "bbr3", "westwood", "cubic", "bbr2", "illinois", "veno", "bbrplus",
        ] {
            assert!(value_allowed("TCP Congestion Control", algo));
        }
        assert!(!value_allowed("TCP Congestion Control", "reno"));
        assert!(!value_allowed("TCP Congestion Control", "bbr; id"));
        assert!(value_allowed("TCP Thin Linear Timeouts", "ON"));
        assert!(value_allowed("TCP Thin Linear Timeouts", "OFF"));
        assert!(!value_allowed("TCP Thin Linear Timeouts", "1"));
    }

    #[test]
    fn tcp_cc_parser_splits_whitespace() {
        assert_eq!(
            parse_tcp_cc_available("reno cubic bbr\n"),
            vec!["reno", "cubic", "bbr"]
        );
        assert!(parse_tcp_cc_available("  \n").is_empty());
    }

    #[test]
    fn qdisc_safety_and_baseline_prior() {
        assert!(is_safe_disc("prio"));
        assert!(is_safe_disc("pfifo_fast"));
        assert!(!is_safe_disc(""));
        assert!(!is_safe_disc("prio; id"));

        let dir = std::env::temp_dir().join(format!("vinnet_base_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::with_dir(dir.clone());
        record_baseline(
            &store,
            "QDISC",
            &Prior::Qdisc(vec![
                ("wlan0".into(), "pfifo_fast".into()),
                ("rmnet_data0".into(), "prio".into()),
            ]),
        );
        record_baseline(
            &store,
            "NetDev Max Backlog",
            &Prior::Value {
                norm: "1000".into(),
                raw: None,
            },
        );
        assert_eq!(
            baseline_prior(&store, "QDISC").map(|p| p.encode()),
            Some("Q|wlan0=pfifo_fast,rmnet_data0=prio".to_string())
        );
        assert_eq!(
            baseline_prior(&store, "NetDev Max Backlog").map(|p| p.encode()),
            Some("V|1000|".to_string())
        );
        assert!(baseline_prior(&store, "Missing").is_none());

        assert!(baseline_matches("KERNEL|Linux 6.1 #1\nNetDev Max Backlog|V|4096|\n", "Linux 6.1 #1"));
        assert!(!baseline_matches("NetDev Max Backlog|V|4096|\n", "Linux 6.1 #1"));
        assert!(!baseline_matches("KERNEL|Linux 6.1 #1\n", "Linux 6.1 #2"));
        let kdir = std::env::temp_dir().join(format!("vinnet_kern_{}", std::process::id()));
        let _ = fs::remove_dir_all(&kdir);
        let kstore = Store::with_dir(kdir.clone());
        let prior_old = Prior::Value { norm: "4096".into(), raw: None };
        let prior_new = Prior::Value { norm: "10000".into(), raw: None };
        record_baseline_with(&kstore, "NetDev Max Backlog", &prior_old, "Linux 6.1 #1");
        let t1 = fs::read_to_string(baseline_path(&kstore)).unwrap();
        assert!(baseline_matches(&t1, "Linux 6.1 #1"));
        assert!(t1.contains("NetDev Max Backlog|V|4096|"));
        record_baseline_with(&kstore, "NetDev Max Backlog", &prior_new, "Linux 6.1 #2");
        let t2 = fs::read_to_string(baseline_path(&kstore)).unwrap();
        assert!(baseline_matches(&t2, "Linux 6.1 #2"));
        assert!(!t2.contains("4096"));
        assert!(t2.contains("NetDev Max Backlog|V|10000|"));
        let _ = fs::remove_dir_all(&kdir);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn json_preserves_utf8_and_fast_path() {
        let mut map = HashMap::new();
        map.insert("App".to_string(), "Café 🎮".to_string());
        map.insert("Mix".to_string(), "a\"b\\c café\nend".to_string());
        assert_eq!(parse_flat(&serialize_flat(&map)), map);
    }

    #[test]
    fn ping_parser_handles_zero_one_two_replies() {
        let two = "PING 1.1.1.1 (1.1.1.1) 56(84) bytes of data.\n64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=18.4 ms\n64 bytes from 1.1.1.1: icmp_seq=2 ttl=57 time=21.2 ms\n\n--- 1.1.1.1 ping statistics ---\n2 packets transmitted, 2 received, 0% packet loss, time 1001ms\n";
        assert_eq!(parse_ping_rtts(two), ([18.4, 21.2], 2));
        let one = "64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=12.6 ms\n2 packets transmitted, 1 received, 50% packet loss, time 1001ms\n";
        let (rtts, count) = parse_ping_rtts(one);
        assert_eq!(count, 1);
        assert_eq!(rtts[0], 12.6);
        assert_eq!(
            parse_ping_rtts("2 packets transmitted, 0 received, 100% packet loss, time 1001ms\n").1,
            0
        );
    }

    #[test]
    fn priority_follows_gaming_profile() {
        let dir = std::env::temp_dir().join(format!("vinnet_prio_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::with_dir(dir.clone());
        assert!(store.set_profile("com.game.one", "Gaming"));
        assert!(store.set_priority("com.game.one", true));
        assert!(store.priorities().contains("com.game.one"));
        assert!(store.set_profile("com.game.one", "Multitasking"));
        assert!(store.priorities().is_empty());
        assert!(store.set_profile("com.game.one", "Gaming"));
        assert!(store.set_priority("com.game.one", true));
        assert!(store.set_priority("com.game.one", false));
        assert!(store.priorities().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn set_profile_preserves_other_apps_and_refreshes_cache() {
        let dir = std::env::temp_dir().join(format!("vinnet_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::with_dir(dir.clone());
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
        assert!(store.set_pref("QDISC", "cake"));
        assert_eq!(store.pref("QDISC").as_deref(), Some("cake"));
        let mut external = store.read_map_raw(PREF_FILE);
        external.insert("Language".to_string(), "Indonesian".to_string());
        assert!(atomic_write(
            &store.path(PREF_FILE),
            serialize_flat(&external).as_bytes()
        ));
        assert_eq!(store.language(), "Indonesian");
        assert!(!store.toast_disabled());
        assert!(save_pref_key(&store, "DisableToast", "1"));
        assert!(store.toast_disabled());
        assert!(save_pref_key(&store, "DisableToast", "0"));
        assert!(!store.toast_disabled());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn log_trim_keeps_newest_lines_within_cap() {
        let dir = std::env::temp_dir().join(format!("vinnet_log_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::with_dir(dir.clone());
        let mut map = HashMap::new();
        map.insert("LogLevel".to_string(), "Info".to_string());
        map.insert("LogBuffer".to_string(), "2k".to_string());
        assert!(store.write_map(PREF_FILE, &map));
        for index in 0..200 {
            store.log("Info", &format!("line {index} {}", "x".repeat(80)));
        }
        let text = fs::read_to_string(store.path(LOG_FILE)).unwrap();
        assert!(text.len() <= 2048, "log grew past the cap: {}", text.len());
        assert!(text.contains("line 199 "));
        assert!(!text.contains("line 0 "));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sysctl_paths_map_dots_to_directories() {
        assert_eq!(
            sysctl_path("net.core.netdev_max_backlog"),
            PathBuf::from("/proc/sys/net/core/netdev_max_backlog")
        );
    }

    #[test]
    fn interface_filter_matches_the_allowlist() {
        for name in [
            "lo",
            "rmnet_ctl",
            "ap0",
            "wlan0bss0",
            "v4-wlan0",
            "dummy0",
            "usb0",
            "xyz",
        ] {
            assert!(!interface_eligible(name), "{name}");
        }
        for name in ["wlan0", "rmnet_data0", "ccmni0", "eth0", "gprs", "enp0s2"] {
            assert!(interface_eligible(name), "{name}");
        }
    }

    #[test]
    fn egress_lines_classifies_parents() {
        let text = "qdisc mq 0: root\nqdisc fq_codel 0: parent 1:1 limit 1024p\nqdisc clsact ffff: parent ffff:fff1\nqdisc ingress ffff:fff1 parent ffff:fff1\nqdisc fq 0: parent abc\n";
        assert_eq!(
            egress_lines(text),
            vec![
                ("mq".to_string(), "root".to_string()),
                ("fq_codel".to_string(), "1:1".to_string()),
                ("fq".to_string(), "lossy".to_string())
            ]
        );
    }

    #[test]
    fn qdisc_kind_reads_root_and_children() {
        assert_eq!(
            qdisc_kind(&egress_lines("qdisc fq_codel 0: root\n")),
            "fq_codel"
        );
        assert_eq!(
            qdisc_kind(&egress_lines(
                "qdisc mq 0: root\nqdisc fq_codel 0: parent 1:1\n"
            )),
            "fq_codel"
        );
        assert_eq!(
            qdisc_kind(&egress_lines(
                "qdisc mq 0: root\nqdisc fq_codel 0: parent 1:1\nqdisc sfq 0: parent 1:2\n"
            )),
            "custom"
        );
        assert_eq!(qdisc_kind(&[]), "none");
    }

    #[test]
    fn low_latency_mask_takes_the_first_completed_client() {
        let text = "Dump of ClientModeImpl\n  curState=<QUIT>\n  mPowerSaveDisableRequests: 3\n  Supplicant state: COMPLETED\nDump of ClientModeImpl\n  curState=<CONNECTED>\n  mPowerSaveDisableRequests: 2\n  Supplicant state: COMPLETED\n";
        assert_eq!(low_latency_mask(text), Some(2));
        assert_eq!(low_latency_mask("nothing here"), None);
    }

    #[test]
    fn log_compaction_keeps_latest_duplicate_and_current_level() {
        let dir = std::env::temp_dir().join(format!("vinnet_log2_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::with_dir(dir.clone());
        let mut map = HashMap::new();
        map.insert("LogLevel".to_string(), "Debug".to_string());
        map.insert("LogBuffer".to_string(), "2k".to_string());
        assert!(store.write_map(PREF_FILE, &map));
        for index in 0..40 {
            store.log("Debug", &format!("noise {index} {}", "y".repeat(60)));
            store.log("Info", if index % 2 == 0 { "alpha" } else { "beta" });
        }
        map.insert("LogLevel".to_string(), "Info".to_string());
        assert!(store.write_map(PREF_FILE, &map));
        for index in 0..100 {
            store.log("Info", &format!("filler {index}"));
        }
        let text = fs::read_to_string(store.path(LOG_FILE)).unwrap();
        assert!(!text.contains("noise"), "over-level lines survived");
        let mut seen = std::collections::HashSet::new();
        for line in text.lines() {
            let key = log_key(line);
            assert!(seen.insert(key), "duplicate log key: {key}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn repeated_message_refreshes_in_place_without_growing() {
        let dir = std::env::temp_dir().join(format!("vinnet_log3_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::with_dir(dir.clone());
        let mut map = HashMap::new();
        map.insert("LogLevel".to_string(), "Info".to_string());
        map.insert("LogBuffer".to_string(), "128k".to_string());
        assert!(store.write_map(PREF_FILE, &map));
        for _ in 0..50 {
            store.log("Info", "same message");
        }
        let text = fs::read_to_string(store.path(LOG_FILE)).unwrap();
        assert_eq!(text.lines().count(), 1, "{text}");
        let _ = fs::remove_dir_all(&dir);
    }
}
