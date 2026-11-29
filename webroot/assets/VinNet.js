const Core = '/data/adb/VinNet';
const Service = '/data/adb/modules/VinNet/service.sh';

let CallbackCounter = 0;
function exec(cmd, Quiet = false) {
    return new Promise((resolve, reject) => {
        if (window.ksu && typeof ksu.exec === 'function') {
            const CallbackName = `__exec_cb_${++CallbackCounter}`, Start = performance.now();
            window[CallbackName] = (Code, Output, Error) => {
                delete window[CallbackName];
                if (!Quiet) Log('Exec', `${Math.round(performance.now() - Start)} ms | exit ${Code} | ${cmd}`, 'Debug');
                Code === 0 ? resolve((Output || '').trim()) : reject((Error || '').trim());
            };
            try { ksu.exec(cmd, JSON.stringify({}), CallbackName); } catch (e) { delete window[CallbackName]; reject(String(e)); }
        } else {
            resolve('');
        }
    });
}

const LogLevels = ['Off', 'Error', 'Info', 'Debug'];
const LogBufferSizes = ['2k', '8k', '32k', '128k', '512k'];
let LogLevel = null, LogQueue = [], LogFlushing = false, LogFlushTimer = null;
let LogBuffer = null;

const Log = (Tag, Data, Level = 'Error') => {
    const Rank = LogLevels.indexOf(Level);
    if (Data == null || (LogLevel && Rank > LogLevels.indexOf(LogLevel))) return;
    const Content = (typeof Data === 'string' ? Data : JSON.stringify(Data, (K, V) => K === 'Timestamp' ? undefined : V)).replace(/\r?\n/g, ' | ');
    if (!Content) return;
    LogQueue.push([Rank, `${Level[0]} ${Tag}: ${Content}`]);
    ScheduleFlush();
};

function ScheduleFlush() {
    if (LogFlushTimer || LogFlushing || !LogLevel) return;
    LogFlushTimer = setTimeout(() => { LogFlushTimer = null; FlushLog(); }, 1000);
}

function FlushLog() {
    if (LogFlushTimer) { clearTimeout(LogFlushTimer); LogFlushTimer = null; }
    if (LogFlushing || !LogLevel) return;
    const Max = LogLevels.indexOf(LogLevel);
    const Lines = LogQueue.filter(([Rank]) => Rank <= Max).map(([, Line]) => `'${Line.replace(/'/g, "'\\''")}'`);
    LogQueue = [];
    if (!Lines.length) return;
    LogFlushing = true;
    exec(`sh ${Service} log ${Lines.join(' ')}`, true).catch(() => { }).finally(() => {
        LogFlushing = false;
        if (LogQueue.length) ScheduleFlush();
    });
}

addEventListener('error', Event => {
    const Target = Event.target, Source = Event.filename || Target?.src || 'unknown';
    const Stack = Event.error?.stack ? `\n${Event.error.stack}` : '';
    Log('Error:window', `${Event.message || 'resource error'} @ ${Source}:${Event.lineno || 0}:${Event.colno || 0}${Stack}`);
}, true);

addEventListener('unhandledrejection', Event => {
    const Reason = Event.reason;
    Log('Error:promise', `${Reason?.stack || Reason || 'unknown'}`);
});

async function FetchJSON(File, Quiet = false) {
    let Raw = '';
    try { Raw = await exec(`cat ${Core}/${File} 2>/dev/null`, Quiet); } catch { return null; }
    if (!Raw) return null;
    try { return JSON.parse(Raw); }
    catch (Err) { Log(`JSON:${File}`, `${Err || 'parse failed'} | ${Raw.slice(0, 200)}`); return null; }
}

const SnackElement = document.getElementById('Snack');
let SnackTimer;

function Toast(Message) {
    SnackElement.textContent = Message;
    SnackElement.classList.add('Show');
    clearTimeout(SnackTimer);
    SnackTimer = setTimeout(() => SnackElement.classList.remove('Show'), 2400);
}

function OpenLink(URL) {
    exec(`am start -a android.intent.action.VIEW -d "${URL}"`).catch(Err => {
        Log('Link', `${URL} | ${Err || 'failed'}`);
        Toast(T('Unable to open link'));
    });
}

const ElementCache = new Map();
function GetElement(ID) {
    if (!ElementCache.has(ID)) ElementCache.set(ID, document.getElementById(ID));
    return ElementCache.get(ID);
}

const LatencyColor = v => v <= 30 ? 'var(--Good)' : v <= 50 ? 'var(--Warn)' : 'var(--Bad)';
const JitterColor = v => v === 0 ? 'var(--Good)' : v <= 10 ? 'var(--Warn)' : 'var(--Bad)';

const Languages = {
    English: { Label: 'English', File: null, Html: 'en', Codes: ['en'] },
    Indonesian: { Label: 'Indonesian', File: 'Languages/Indonesian.js', Html: 'id', Codes: ['id', 'in'] },
};
const LanguageNames = Object.keys(Languages);
const LanguageLabel = Name => (Languages[Name] && Languages[Name].Label) || Name;
const Strings = window.VinNetStrings || (window.VinNetStrings = {});
const StringsLoading = new Map();

function LoadStrings(Name) {
    const Entry = Languages[Name];
    if (!Entry) return Promise.resolve(false);
    if (!Entry.File || Strings[Name]) return Promise.resolve(true);
    if (StringsLoading.has(Name)) return StringsLoading.get(Name);
    const Loading = new Promise(Resolve => {
        const Script = document.createElement('script');
        Script.src = Entry.File;
        Script.onload = () => Resolve(Boolean(Strings[Name]));
        Script.onerror = () => { Log('Language', `${Entry.File} | load failed`); Resolve(false); };
        document.head.appendChild(Script);
    });
    StringsLoading.set(Name, Loading);
    return Loading;
}

let Language = 'English';

const T = Key => (Strings[Language] && Strings[Language][Key]) || Key;

function MatchLanguage(Tag) {
    const Base = String(Tag || '').toLowerCase().split(/[-_]/)[0];
    return LanguageNames.find(Name => Languages[Name].Codes.includes(Base)) || 'English';
}

function DetectLanguage() {
    const Tags = [];
    try { if (Array.isArray(navigator.languages)) Tags.push(...navigator.languages); } catch (e) { }
    if (navigator.language) Tags.push(navigator.language);
    return Tags.length ? MatchLanguage(Tags[0]) : 'English';
}

function ReadCachedLanguage() {
    try {
        const Cached = localStorage.getItem('VinNet_Language');
        if (Cached === 'Indonesia') return 'Indonesian';
        if (LanguageNames.includes(Cached)) return Cached;
    } catch (e) { }
    return null;
}

function SetLanguage(Name) {
    Language = LanguageNames.includes(Name) ? Name : 'English';
    document.documentElement.lang = Languages[Language].Html;
}

function ApplyStaticText() {
    for (const Element of document.querySelectorAll('[data-i18n]')) Element.textContent = T(Element.dataset.i18n);
    for (const Element of document.querySelectorAll('[data-i18n-aria]')) Element.setAttribute('aria-label', T(Element.dataset.i18nAria));
    for (const Element of document.querySelectorAll('[data-i18n-placeholder]')) Element.placeholder = T(Element.dataset.i18nPlaceholder);
}

SetLanguage(ReadCachedLanguage() || DetectLanguage());

async function ExecFields(Entries) {
    const Results = await Promise.all(Entries.map(async ([ID, , CMD]) => {
        try { return [ID, await exec(CMD) || '—']; }
        catch (Err) { Log(`Exec:${ID}`, `${CMD} | ${Err || 'failed'}`); return [ID, '—']; }
    }));
    requestAnimationFrame(() => {
        for (const [ID, Text] of Results) document.getElementById(ID).textContent = Text;
    });
}

const Page = {
    Dashboard: { Title: 'VinNet', Description: 'Simple Implementation of Network Optimization' },
    Tweaks: { Title: 'Tweaks', Description: 'Apply Network Optimization Tweaks' },
    Profiles: { Title: 'Profiles', Description: 'Manage Application Profiles' },
    Settings: { Title: 'Settings', Description: 'Configure Module Behavior' },
    Info: { Title: 'Info', Description: 'Details about Module' },
};

const PageList = Object.keys(Page);
const PagesElement = document.querySelector('.Pages');
const PageWidth = () => PagesElement.clientWidth || 0;

const CommitRatio = 0.22, CommitMaxPx = 96, CommitMinPx = 64, EdgeResistance = 3;

let CurrentPageID = PageList[0], CurrentPageIndex = 0;
let DragOffset = 0, PendingOffset = 0, DragFrameID = 0, Dragging = false;
let GestureAxis = null, GestureKind = null, GestureStartX = 0, GestureStartY = 0, GesturePointerID = null;

let NavigationButtons = null, NavigationButtonMap = null, NavigationSVGS = null, NavigationSVGButtonMap = null;
let HeaderTitle = null, HeaderDescription = null, HeaderTimer = 0;

function RenderPages() {
    PagesElement.style.setProperty('--page-base', `${CurrentPageIndex * -100}%`);
    PagesElement.style.setProperty('--page-drag', `${DragOffset}px`);
}

function SyncPageAttributes() {
    Array.from(PagesElement.children).forEach((Child, I) => {
        const Active = I === CurrentPageIndex;
        Child.toggleAttribute('inert', !Active);
        Child.setAttribute('aria-hidden', Active ? 'false' : 'true');
    });
}

function UpdateNavigationIcons() {
    if (!NavigationSVGS) {
        NavigationSVGS = document.querySelectorAll('.NavigationBar svg[data-fill], .NavigationBarActive svg[data-fill]');
        NavigationSVGButtonMap = new Map([...NavigationSVGS].map(svg => [svg, svg.closest('.NavigationBar, .NavigationBarActive')]));
    }
    NavigationSVGS.forEach(SVG => {
        const Active = NavigationSVGButtonMap.get(SVG)?.classList.contains('NavigationBarActive');
        SVG.querySelector('path')?.setAttribute('d', SVG.dataset[Active ? 'fill' : 'outline']);
    });
}

function UpdateHeader(Meta) {
    if (!Meta) return;
    if (!HeaderTitle) HeaderTitle = document.querySelector('.HeaderTitle');
    if (!HeaderDescription) HeaderDescription = document.querySelector('.HeaderDescription');
    if (!HeaderTitle || !HeaderDescription) return;
    const HeaderText = HeaderTitle.parentElement;
    if (!HeaderText) {
        HeaderTitle.dataset.i18n = Meta.Title;
        HeaderDescription.dataset.i18n = Meta.Description;
        HeaderTitle.textContent = T(Meta.Title);
        HeaderDescription.textContent = T(Meta.Description);
        return;
    }
    HeaderText.style.opacity = '0';
    clearTimeout(HeaderTimer);
    HeaderTimer = setTimeout(() => {
        HeaderTitle.dataset.i18n = Meta.Title;
        HeaderDescription.dataset.i18n = Meta.Description;
        HeaderTitle.textContent = T(Meta.Title);
        HeaderDescription.textContent = T(Meta.Description);
        HeaderText.style.opacity = '1';
    }, 160);
}

function SetActivePage(ID) {
    const Index = PageList.indexOf(ID);
    if (Index === -1 || ID === CurrentPageID) return;
    CurrentPageID = ID; CurrentPageIndex = Index;
    RenderPages();
    SyncPageAttributes();
    if (!NavigationButtons) {
        NavigationButtons = document.querySelectorAll('.NavigationBar, .NavigationBarActive');
        NavigationButtonMap = new Map([...NavigationButtons].map(B => [B.dataset.page, B]));
    }
    NavigationButtons.forEach(B => {
        const IsActive = B.dataset.page === ID;
        B.classList.toggle('NavigationBarActive', IsActive);
        B.classList.toggle('NavigationBar', !IsActive);
        if (IsActive) B.setAttribute('aria-current', 'page'); else B.removeAttribute('aria-current');
    });
    UpdateNavigationIcons();
    UpdateHeader(Page[ID]);
    if (ID === 'Dashboard') LoadProcessID();
    if (ID === 'Profiles') LoadProfiles();
}

function CommitTargetIndex() {
    const Width = PageWidth();
    const Threshold = Width ? Math.min(Width * CommitRatio, CommitMaxPx) : CommitMinPx;
    const LastIndex = PageList.length - 1;
    if (DragOffset < -Threshold && CurrentPageIndex < LastIndex) return CurrentPageIndex + 1;
    if (DragOffset > Threshold && CurrentPageIndex > 0) return CurrentPageIndex - 1;
    return CurrentPageIndex;
}

function Navigation(ID) {
    if (PageList.indexOf(ID) === -1) return;
    if (DragFrameID) { cancelAnimationFrame(DragFrameID); DragFrameID = 0; }
    ResetGesture();
    SetActivePage(ID);
    RenderPages();
}

function ResetGesture() {
    Dragging = false;
    GestureAxis = null; GestureKind = null; GesturePointerID = null;
    DragOffset = 0; PendingOffset = 0;
    PagesElement.classList.remove('Dragging');
}

function BeginGesture(X, Y, Kind, PointerID) {
    if (DragFrameID) { cancelAnimationFrame(DragFrameID); DragFrameID = 0; }
    ResetGesture();
    GestureKind = Kind; GesturePointerID = PointerID;
    GestureStartX = X; GestureStartY = Y;
    Dragging = true;
    PagesElement.classList.add('Dragging');
    RenderPages();
}

function MoveGesture(X, Y, Event, OnAxisLock) {
    if (!Dragging) return;
    if (GestureAxis === null) {
        const DeltaX = X - GestureStartX, DeltaY = Y - GestureStartY;
        const AbsX = Math.abs(DeltaX), AbsY = Math.abs(DeltaY);
        if (AbsX < 10 && AbsY < 10) return;
        if (AbsY >= AbsX) {
            GestureAxis = 'y';
            Dragging = false;
            PagesElement.classList.remove('Dragging');
            DragOffset = 0;
            PendingOffset = 0;
            RenderPages();
            return;
        }
        GestureAxis = 'x';
        GestureStartX = X;
        if (OnAxisLock) try { OnAxisLock(); } catch { }
    }
    if (GestureAxis !== 'x') return;
    if (Event.cancelable) Event.preventDefault();
    let Offset = X - GestureStartX;
    if ((CurrentPageIndex === 0 && Offset > 0) || (CurrentPageIndex === PageList.length - 1 && Offset < 0)) {
        Offset /= EdgeResistance;
    }
    PendingOffset = Offset;
    if (!DragFrameID) {
        DragFrameID = requestAnimationFrame(() => {
            DragFrameID = 0;
            if (!Dragging) return;
            DragOffset = PendingOffset;
            RenderPages();
        });
    }
}

function EndGesture(Commit, Element) {
    if (!Dragging) return;
    Dragging = false;
    PagesElement.classList.remove('Dragging');
    if (Element && GesturePointerID !== null && Element.hasPointerCapture(GesturePointerID)) {
        Element.releasePointerCapture(GesturePointerID);
    }
    if (DragFrameID) { cancelAnimationFrame(DragFrameID); DragFrameID = 0; DragOffset = PendingOffset; }
    if (Commit && GestureAxis === 'x') SetActivePage(PageList[CommitTargetIndex()]);
    ResetGesture();
    RenderPages();
}

function SetupGestureListeners() {
    PagesElement.addEventListener('pointerdown', E => {
        if (E.pointerType === 'touch' || !E.isPrimary || (E.pointerType === 'mouse' && E.button !== 0)) return;
        if (DropdownOwnsGesture(E.target)) return;
        BeginGesture(E.clientX, E.clientY, 'pointer', E.pointerId);
    });

    PagesElement.addEventListener('pointermove', E => {
        if (GestureKind !== 'pointer' || E.pointerId !== GesturePointerID) return;
        MoveGesture(E.clientX, E.clientY, E, () => {
            if (!E.currentTarget.hasPointerCapture(E.pointerId)) E.currentTarget.setPointerCapture(E.pointerId);
        });
    }, { passive: false });

    PagesElement.addEventListener('pointerup', E => { if (E.pointerId === GesturePointerID) EndGesture(true, E.currentTarget); });
    PagesElement.addEventListener('pointercancel', E => { if (E.pointerId === GesturePointerID) EndGesture(false, E.currentTarget); });

    PagesElement.addEventListener('touchstart', E => {
        if (DropdownOwnsGesture(E.target)) return;
        if (E.touches.length === 1) BeginGesture(E.touches[0].screenX, E.touches[0].screenY, 'touch', null);
    }, { passive: true });

    PagesElement.addEventListener('touchmove', E => {
        if (GestureKind === 'touch' && E.touches.length === 1) MoveGesture(E.touches[0].screenX, E.touches[0].screenY, E, null);
    }, { passive: false });

    PagesElement.addEventListener('touchend', E => { if (GestureKind === 'touch' && E.touches.length === 0) EndGesture(true, E.currentTarget); });
    PagesElement.addEventListener('touchcancel', E => { if (GestureKind === 'touch') EndGesture(false, E.currentTarget); });

    document.addEventListener('dragstart', E => E.preventDefault());

    document.getElementById('Navigation').addEventListener('click', E => {
        const Button = E.target.closest('.NavigationBar, .NavigationBarActive');
        if (Button?.dataset.page) Navigation(Button.dataset.page);
    });

    document.getElementById('Navigation').addEventListener('keydown', E => {
        if (E.key !== 'Enter' && E.key !== ' ') return;
        const Button = E.target.closest('.NavigationBar, .NavigationBarActive');
        if (Button?.dataset.page) { E.preventDefault(); Navigation(Button.dataset.page); }
    });
}

const Environment = [
    ['Brand', 'Brand'],
    ['Model', 'Model'],
    ['Android', 'Android'],
    ['Kernel', 'Kernel'],
    ['Architecture', 'Architecture'],
];

const Vendor = [
    ['Vendor', 'Vendor', '[ "$(resetprop ro.product.device)" = "fog" ] && { grep -q "VinNet" /vendor/etc/wifi/WCNSS_qcom_cfg.ini 2>/dev/null && echo Mounted || echo Unmounted; } || echo "Unsupported"'],
];

async function LoadEnvironment() {
    const Cached = await FetchJSON('Environment.json');
    requestAnimationFrame(() => {
        for (const [ID, Key] of [...Environment, ['Root', 'Root']]) {
            const Value = (Cached && Cached[Key]) || '—';
            document.getElementById(ID).textContent = ID === 'Root' && Value === 'Unknown' ? '—' : Value;
        }
    });
    await ExecFields(Vendor);
}

let ProcessID = null;
let DaemonChecked = false;

async function EnsureDaemon() {
    if (DaemonChecked) return;
    DaemonChecked = true;
    if (await exec(`sh ${Service} status`).catch(() => '')) return;
    await exec(`sh ${Service} start`).catch(Err => Log('Daemon', `start | ${Err || 'failed'}`));
}

async function LoadProcessID() {
    if (!ProcessID) {
        const BannerWrap = document.querySelector('#PageDashboard .BannerWrap');
        if (!BannerWrap) return;
        let Overlay = BannerWrap.querySelector('.ProcessOverlay');
        if (!Overlay) {
            Overlay = document.createElement('div');
            Overlay.className = 'ProcessOverlay';
            Overlay.innerHTML = `<span class="ProcessLabel">PID</span><span class="ProcessValue" id="ProcessID">—</span>`;
            BannerWrap.appendChild(Overlay);
        }
        ProcessID = Overlay.querySelector('#ProcessID');
    }
    const Live = await exec(`sh ${Service} status`).catch(() => '');
    ProcessID.textContent = Live || '—';
}

let LastMonitor = { Latency: null, Jitter: null };
let MonitorUnusable = false;

function SetMonitorValue(ID, Value, Color) {
    const Element = GetElement(ID);
    const Next = (Value == null || Value === '—') ? '—' : Value + ' ms';
    if (Element.textContent !== Next) Element.style.opacity = '0.3';
    Element.textContent = Next;
    const NextColor = (Value == null || Value === '—') ? '' : Color(Value);
    if (Element.style.color !== NextColor) Element.style.color = NextColor;
    requestAnimationFrame(() => { Element.style.opacity = '1'; });
}

function ApplyMonitor(Data) {
    if (Data.Latency === LastMonitor.Latency && Data.Jitter === LastMonitor.Jitter) return;
    LastMonitor = { Latency: Data.Latency, Jitter: Data.Jitter };
    SetMonitorValue('Latency', Data.Latency, LatencyColor);
    SetMonitorValue('Jitter', Data.Jitter, JitterColor);
}

async function FetchMonitor() {
    exec(`touch ${Core}/ProcessID.json`, true).catch(Err => Log('ProcessID', `touch | ${Err || 'failed'}`));
    const Cached = await FetchJSON('Monitor.json', true);
    const Age = Cached && Cached.Timestamp ? Date.now() / 1000 - Cached.Timestamp : null;
    if (Cached && Cached.Latency != null && Cached.Latency !== '—' && Age != null && Age >= 0 && Age <= 30) {
        MonitorUnusable = false;
        ApplyMonitor(Cached);
        return;
    }
    if (!MonitorUnusable) {
        MonitorUnusable = true;
        Log('Monitor', Cached ? 'Monitor.json unusable' : 'Monitor.json missing', 'Debug');
    }
    ApplyMonitor({ Latency: '—', Jitter: '—' });
}

let LiveTickInterval = null;
function LiveTick() {
    FetchMonitor().catch(Err => Log('Monitor', `tick | ${Err || 'failed'}`));
    if (CurrentPageID === 'Dashboard') LoadProcessID().catch(Err => Log('ProcessID', `probe | ${Err || 'failed'}`));
    if (SelectDirty) {
        const ID = SelectDirty; SelectDirty = null;
        RefreshSelect(ID).catch(Err => Log(`Refresh:${ID}`, `${Err || 're-read failed'}`));
    }
}
function StartLiveTicker() {
    if (!LiveTickInterval) LiveTickInterval = setInterval(LiveTick, 5000);
}

function StopLiveTicker() {
    if (LiveTickInterval) { clearInterval(LiveTickInterval); LiveTickInterval = null; }
}

const Tweaks = {
    "IP Reach Disconnect": {
        Label: 'Disable IP Reach Disconnect', Icon: 'Monitor,IPReachDisconnect', Category: 'Gaming',
        Description: 'Stops Wi-Fi from dropping out when the network is unstable.',
        CheckCommand: `sh ${Service} check 'IP Reach Disconnect'`, Expect: 'false', ONLabel: 'Disabled', OFFLabel: 'Enabled',
        Warn: 'Reset after reboot',
    },
    "QDISC": {
        Label: 'Optimize QDISC', Icon: 'QDISC', Category: 'Gaming',
        Description: 'Splits traffic across several paths and prioritizes small packets so large transfers do not hold them back.',
        Type: 'select', HasInterfaces: true,
        Options: {
            pfifo_fast: { Label: 'pfifo_fast' },
            fq_codel: { Label: 'fq_codel' },
            cake: { Label: 'cake' },
            fq: { Label: 'fq' },
            sfq: { Label: 'sfq' },
            codel: { Label: 'codel' },
            pie: { Label: 'pie' },
            fq_pie: { Label: 'fq_pie' },
            hhf: { Label: 'hhf' },
            sfb: { Label: 'sfb' },
        },
        CheckCommand: `sh ${Service} check QDISC`,
        Warn: 'Reset after reboot',
    },
    "Wi-Fi Force Low Latency Mode": {
        Label: 'Enable Wi-Fi Force Low Latency Mode', Icon: 'Wi-FiForceLowLatencyMode', Category: 'Gaming',
        Description: 'Enables Android built-in low-latency Wi-Fi mode, falling back to hi-perf mode when unsupported.',
        CheckCommand: `sh ${Service} check 'Wi-Fi Force Low Latency Mode'`,
        Expect: ['2', '3'], ONLabel: 'Enabled', OFFLabel: 'Disabled',
        Warn: 'Reset after interface changes',
    },
    "Network Avoid Bad Wi-Fi & Mobile Data Always ON": {
        Label: 'Disable Network Avoid Bad Wi-Fi & Mobile Data Always ON', Icon: 'NetworkAvoidBadWi-Fi&MobileDataAlwaysON', Category: 'Gaming',
        Description: 'Keeps the phone on Wi-Fi even when the signal drops, and stops background mobile data from disrupting it.',
        ONCommand: 'settings put global network_avoid_bad_wifi 0 && settings put global mobile_data_always_on 0',
        OFFCommand: 'settings put global network_avoid_bad_wifi 1 && settings put global mobile_data_always_on 1',
        CheckCommand: '[ "$(settings get global network_avoid_bad_wifi)" = "0" ] && [ "$(settings get global mobile_data_always_on)" = "0" ] && echo 0 || echo 1',
        Expect: '0', ONLabel: 'Disabled', OFFLabel: 'Enabled',
    },
    "BLE Scan Always Enabled": {
        Label: 'Disable BLE Scan Always Enabled', Icon: 'BLEScanAlwaysEnabled', Category: 'Gaming',
        Description: 'Reduces jitter and ping spikes when gaming on a 2.4 GHz Wi-Fi network.',
        ONCommand: 'settings put global ble_scan_always_enabled 0', OFFCommand: 'settings put global ble_scan_always_enabled 1',
        CheckCommand: 'settings get global ble_scan_always_enabled', Expect: '0', ONLabel: 'Disabled', OFFLabel: 'Enabled',
    },
    "Wi-Fi Scan Throttle": {
        Label: 'Enable Wi-Fi Scan Throttle', Icon: 'Wi-FiScanThrottle', Category: 'Gaming',
        Description: 'Limits background Wi-Fi scanning to save battery and keep ping stable.',
        ONCommand: 'settings put global wifi_scan_throttle_enabled 1', OFFCommand: 'settings put global wifi_scan_throttle_enabled 0',
        CheckCommand: 'settings get global wifi_scan_throttle_enabled', Expect: '1', ONLabel: 'Enabled', OFFLabel: 'Disabled',
    },
    "Optimize NetDev": {
        Label: 'Optimize NetDev', Icon: 'OptimizeNetworkDevice', Category: 'Multitasking',
        Description: 'Raises the kernel packet budget so networking keeps up during heavy multitasking.',
        Type: 'group', Children: ['NetDev Maximum Backlog', 'NetDev Budget + Microseconds'],
        Warn: 'Reset after reboot',
    },
    "NetDev Maximum Backlog": {
        Label: 'Maximum Backlog', Parent: 'Optimize NetDev', Type: 'select', Plain: true,
        Options: {
            1000: { Label: '1000' },
            2000: { Label: '2000' },
            4000: { Label: '4000' },
            8000: { Label: '8000' },
            10000: { Label: '10000' },
        },
        CheckCommand: `sh ${Service} check 'NetDev Maximum Backlog'`,
    },
    "NetDev Budget + Microseconds": {
        Label: 'Budget + Microseconds', Parent: 'Optimize NetDev', Type: 'select', Plain: true,
        Options: {
            '300+2000': { Label: '300 + 2000' },
            '600+4000': { Label: '600 + 4000' },
            '1200+8000': { Label: '1200 + 8000' },
        },
        CheckCommand: `sh ${Service} check 'NetDev Budget + Microseconds'`,
    },
    "TCP Slow Start After Idle": {
        Label: 'Disable TCP Slow Start After Idle', Icon: 'TCPSlowStartAfterIdle', Category: 'Multitasking',
        Description: 'Stops TCP from resetting after idle, so speed recovers right away.',
        CheckCommand: `sh ${Service} check 'TCP Slow Start After Idle'`, Expect: '0', ONLabel: 'Disabled', OFFLabel: 'Enabled',
        Warn: 'Reset after reboot',
    }
};

let TweakQueue = Promise.resolve();
const SelectDevMaps = new Map(), SelectIfaces = new Map(), SelectChoices = new Map();
let SelectDirty = null;

function ClassifyInterface(Name) {
    if (Name.startsWith('wlan')) return { Label: Name, Icon: 'wifi' };
    if (/^(rmnet|ccmni|pdp|ppp|wwan|v4-rmnet|v6-rmnet|clat)/.test(Name)) return { Label: Name, Icon: 'cellular' };
    if (Name.startsWith('eth') || Name.startsWith('en')) return { Label: Name, Icon: 'ethernet' };
    return { Label: Name, Icon: 'network' };
}

function RenderInterfaceChip(Target, Name, IconName) {
    const Chip = document.createElement('button');
    Chip.type = 'button';
    Chip.className = 'TweakChip' + (Target === 'all' ? ' TweakChipActive' : '');
    Chip.dataset.target = Target;
    let SvgHtml = '';
    if (IconName === 'wifi') SvgHtml = '<svg viewBox="0 0 24 24"><path d="M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z"/></svg>';
    else if (IconName === 'cellular') SvgHtml = '<svg viewBox="0 0 24 24"><path d="M2 22h20V2z"/></svg>';
    else if (IconName === 'ethernet') SvgHtml = '<svg viewBox="0 0 24 24"><path d="M3 8h18v8H3zm3 2v4h2v-4zm4 0v4h2v-4zm4 0v4h2v-4z"/></svg>';
    else if (IconName === 'all') SvgHtml = '<svg viewBox="0 0 24 24"><path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z"/></svg>';
    else SvgHtml = '<svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2z"/></svg>';
    Chip.innerHTML = SvgHtml;
    const Label = document.createElement('span');
    Label.textContent = Name;
    Chip.appendChild(Label);
    return Chip;
}

async function ProbeSelect(Tweak) {
    const Keys = Object.keys(Tweak.Options);
    try {
        const Out = await exec(`sh ${Service} probe-qdisc`);
        const Accepted = new Set(Out.split('\n').map(S => S.trim()).filter(Boolean));
        if (!Accepted.size) return [];
        return Keys.filter(K => K === 'pfifo_fast' || Accepted.has(K));
    } catch (Err) {
        Log('Probe', `${Tweak.Label || 'select'} | ${Err || 'failed'}`);
        return [];
    }
}

function UpdateSelectDisplay(Select, Tweak, Value) {
    Select.dataset.current = Value;
    const Choices = SelectChoices.get(Select.dataset.tweakId) || [];
    Select.classList.toggle('TweakSelectStatic', Choices.filter(Key => Key !== Value).length === 0);
    const Label = Value === 'custom' ? T('Custom') : (Tweak.Options[Value] ? Tweak.Options[Value].Label : Value);
    Select.querySelector('.TweakSelectValue').textContent = Label;
    for (const Item of Select.querySelectorAll('.TweakSelectItem')) {
        Item.classList.toggle('TweakSelectCurrent', Item.dataset.value === Value);
    }
    SyncSelectMenu(Select);
}

function CloseSelectMenus() {
    for (const Select of document.querySelectorAll('.TweakSelect.TweakSelectOpen')) {
        Select.classList.remove('TweakSelectOpen');
        Select.classList.remove('TweakSelectUp');
        Select.querySelector('.TweakSelectMenu').hidden = true;
        Select.querySelector('.TweakSelectField').setAttribute('aria-expanded', 'false');
    }
}

function DropdownOwnsGesture(Target) {
    const Open = document.querySelector('.TweakSelect.TweakSelectOpen');
    if (!Open) return false;
    if (Open.contains(Target)) return true;
    CloseSelectMenus();
    return false;
}

function SyncSelectMenu(Select) {
    let Visible = 0;
    for (const Item of Select.querySelectorAll('.TweakSelectItem')) {
        Item.hidden = Item.dataset.value === Select.dataset.current;
        if (!Item.hidden) Visible++;
    }
    return Visible;
}

function ComputeAll(ID, DevMap) {
    const Ifaces = SelectIfaces.get(ID);
    const Names = (Ifaces && Ifaces.length ? Ifaces : Object.keys(DevMap).filter(Key => Key !== 'all')).filter(Name => DevMap[Name]);
    const Values = Names.map(Name => DevMap[Name]);
    if (!Values.length) return '';
    return Values.every(Value => Value === Values[0]) ? Values[0] : 'custom';
}

function ParseSelectOutput(ID, Out) {
    const DevMap = {};
    for (const Line of Out.split('\n').map(L => L.trim()).filter(Boolean)) {
        const [Dev, Q] = Line.split(/\s+/);
        if (Dev && Q && Dev !== '-' && !DevMap[Dev]) DevMap[Dev] = Q;
    }
    SelectIfaces.set(ID, Object.keys(DevMap));
    DevMap.all = ComputeAll(ID, DevMap);
    return DevMap;
}

async function RefreshSelect(ID) {
    const Tweak = Tweaks[ID];
    const DevMap = Tweak.Plain
        ? { all: (await exec(Tweak.CheckCommand)).trim() }
        : ParseSelectOutput(ID, await exec(Tweak.CheckCommand));
    SelectDevMaps.set(ID, DevMap);
    const Element = document.getElementById('Tweak-' + ID);
    if (Element) UpdateSelectDisplay(Element, Tweak, DevMap[Element.dataset.target || 'all'] || '—');
}

let PersistentOn = false;
let PersistentReady = null;

const ReadPersistent = () => {
    if (!PersistentReady) {
        PersistentReady = exec(`sh ${Service} persistent`).then(State => {
            if (State && State !== 'ON' && State !== 'OFF') throw new Error('Invalid persistent setting');
            PersistentOn = State === 'ON';
        }).catch(Err => {
            PersistentReady = null;
            throw Err;
        });
    }
    return PersistentReady;
};

function WarnFor(ID, UnsupportedNow) {
    if (UnsupportedNow) return 'Unsupported';
    return PersistentOn ? '' : (Tweaks[ID] && Tweaks[ID].Warn) || '';
}

function RefreshWarnings() {
    for (const Warn of document.querySelectorAll('.TweakWarn')) {
        const Text = WarnFor(Warn.dataset.tweak, Warn.classList.contains('TweakUnsupported'));
        Warn.hidden = !Text;
        Warn.dataset.i18n = Text;
        Warn.textContent = T(Text);
    }
}

async function CheckTweaks() {
    const LiveState = new Map(), Unsupported = new Set(), SelectOptions = new Map(), SupportTasks = new Map();
    await ReadPersistent().catch(() => { });
    for (const [ID, Tweak] of Object.entries(Tweaks)) {
        if (Tweak.Type === 'select') SupportTasks.set(ID, ProbeSelect(Tweak));
    }
    await Promise.all(Object.entries(Tweaks).map(async ([ID, Tweak]) => {
        if (!Tweak.CheckCommand) return;
        const Cmd = Tweak.CheckCommand;
        try {
            const Out = await exec(Cmd);
            if (!Out) { Unsupported.add(ID); Log(`Check:${ID}`, `no output | cmd=${Cmd}`); return; }
            if (Tweak.Type === 'select') LiveState.set(ID, Tweak.Plain ? { all: Out.trim() } : ParseSelectOutput(ID, Out));
            else LiveState.set(ID, [].concat(Tweak.Expect).some(E => Out.trim().split(/\s+/).includes(E)));
        } catch (Err) {
            Unsupported.add(ID);
            Log(`Check:${ID}`, `cmd=${Cmd} | ${Err || 'unknown error'}`);
        }
    }));
    await Promise.all(Object.entries(Tweaks).map(async ([ID, Tweak]) => {
        if (Unsupported.has(ID)) return;
        if (Tweak.Type === 'select') {
            if (Tweak.Plain) return;
            try {
                const Choices = await SupportTasks.get(ID);
                if (!Choices.length) throw new Error('no supported value');
                if (Tweak.HasInterfaces && !(SelectIfaces.get(ID) || []).length) throw new Error('no eligible interface');
                SelectOptions.set(ID, Choices);
            } catch (Err) {
                Unsupported.add(ID);
                Log(`Support:${ID}`, `${Err || 'unsupported on this device'}`);
            }
            return;
        }
        if (!Tweak.SupportCommand) return;
        const Cmd = Tweak.SupportCommand;
        try { await exec(Cmd); }
        catch (Err) { Unsupported.add(ID); Log(`Support:${ID}`, `cmd=${Cmd} | ${Err || 'unsupported on this device'}`); }
    }));
    return { LiveState, Unsupported, SelectOptions };
}

function CreateTweakSelect(ID, Tweak, Value, Unsupported) {
    const Select = document.createElement('div');
    Select.className = 'TweakSelect';
    Select.id = 'Tweak-' + ID;
    Select.dataset.tweakId = ID;
    Select.dataset.target = 'all';
    Select.innerHTML = `<button type="button" class="TweakSelectField" aria-haspopup="listbox" aria-expanded="false"><span class="TweakSelectValue"></span><svg class="TweakSelectChevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5z"/></svg></button><div class="TweakSelectMenu" hidden></div>`;
    const Menu = Select.querySelector('.TweakSelectMenu');
    const Keys = Object.keys(Tweak.Options);
    for (const Key of Keys) {
        const Item = document.createElement('button');
        Item.type = 'button';
        Item.className = 'TweakSelectItem';
        Item.dataset.value = Key;
        Item.innerHTML = '<span></span><svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';
        Item.querySelector('span').textContent = Tweak.Options[Key].Label;
        Menu.appendChild(Item);
    }
    SelectChoices.set(ID, Keys);
    UpdateSelectDisplay(Select, Tweak, Value);
    Select.classList.toggle('TweakSelectDisabled', Unsupported);
    Select.querySelector('.TweakSelectField').disabled = Unsupported;
    return Select;
}

function RenderTweakCards(State) {
    const Container = document.getElementById('PageTweaks');
    const Template = document.getElementById('TweakCardTemplate');
    const { LiveState, Unsupported, SelectOptions } = State;

    Container.replaceChildren();
    let LastCategory = null;
    for (const [ID, Tweak] of Object.entries(Tweaks)) {
        if (Tweak.Parent) continue;
        if (Tweak.Category && Tweak.Category !== LastCategory) {
            const Header = document.createElement('div');
            Header.className = 'TweakCategory';
            Header.dataset.i18n = Tweak.Category;
            Header.textContent = T(Tweak.Category);
            Container.appendChild(Header);
            LastCategory = Tweak.Category;
        }
        const Card = Template.content.cloneNode(true);
        Card.querySelector('.TweakIcon use').setAttribute('href', '#' + Tweak.Icon);
        const Name = Card.querySelector('.TweakName'), Description = Card.querySelector('.TweakDescription');
        Name.dataset.i18n = Tweak.Label || ID;
        Name.textContent = T(Tweak.Label || ID);
        Description.dataset.i18n = Tweak.Description;
        Description.textContent = T(Tweak.Description);
        const WarnText = WarnFor(ID, Unsupported.has(ID));
        if (WarnText || Tweak.Warn) {
            const Warn = document.createElement('div');
            Warn.className = Unsupported.has(ID) ? 'TweakWarn TweakUnsupported' : 'TweakWarn';
            Warn.dataset.tweak = ID;
            Warn.hidden = !WarnText;
            Warn.dataset.i18n = WarnText;
            Warn.textContent = T(WarnText);
            Card.querySelector('.TweakBody').appendChild(Warn);
        }
        if (Tweak.Type === 'group') {
            Card.querySelector('.Switch').remove();
            Card.querySelector('.TweakSelect').remove();
            const Group = document.createElement('div');
            Group.className = 'TweakGroup';
            for (const ChildID of Tweak.Children || []) {
                const Child = Tweaks[ChildID];
                if (!Child) continue;
                const Row = document.createElement('div');
                Row.className = 'TweakSub';
                const ChildName = document.createElement('div');
                ChildName.className = 'TweakSubName';
                ChildName.dataset.i18n = Child.Label;
                ChildName.textContent = T(Child.Label);
                Row.appendChild(ChildName);
                const DevMap = (LiveState.get(ChildID) && typeof LiveState.get(ChildID) === 'object') ? LiveState.get(ChildID) : {};
                SelectDevMaps.set(ChildID, DevMap);
                Row.appendChild(CreateTweakSelect(ChildID, Child, DevMap.all || '—', Unsupported.has(ChildID)));
                if (Unsupported.has(ChildID)) {
                    const ChildWarn = document.createElement('div');
                    ChildWarn.className = 'TweakWarn TweakUnsupported';
                    ChildWarn.dataset.tweak = ChildID;
                    ChildWarn.dataset.i18n = 'Unsupported';
                    ChildWarn.textContent = T('Unsupported');
                    Row.appendChild(ChildWarn);
                }
                Group.appendChild(Row);
            }
            Card.querySelector('.TweakBody').appendChild(Group);
            Container.appendChild(Card);
            continue;
        }
        const Input = Card.querySelector('Input');
        if (Tweak.Type === 'select') {
            Input.closest('.Switch').style.display = 'none';
            const Select = Card.querySelector('.TweakSelect');
            Select.hidden = false;
            Select.id = 'Tweak-' + ID;
            Select.dataset.tweakId = ID;
            Select.dataset.target = 'all';

            const DevMap = (LiveState.get(ID) && typeof LiveState.get(ID) === 'object') ? LiveState.get(ID) : {};
            SelectDevMaps.set(ID, DevMap);

            if (Tweak.HasInterfaces) {
                const ChipsContainer = Card.querySelector('.TweakChips');
                const Ifaces = SelectIfaces.get(ID) || [];
                if (ChipsContainer && Ifaces.length > 0) {
                    ChipsContainer.hidden = false;
                    ChipsContainer.replaceChildren();
                    ChipsContainer.appendChild(RenderInterfaceChip('all', T('All'), 'all'));
                    for (const Dev of Ifaces) {
                        const Info = ClassifyInterface(Dev);
                        ChipsContainer.appendChild(RenderInterfaceChip(Dev, Info.Label, Info.Icon));
                    }
                }
            }

            const Menu = Select.querySelector('.TweakSelectMenu');
            Menu.replaceChildren();
            for (const Key of SelectOptions.get(ID) || []) {
                const Item = document.createElement('button');
                Item.type = 'button';
                Item.className = 'TweakSelectItem';
                Item.dataset.value = Key;
                Item.innerHTML = '<span></span><svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';
                Item.querySelector('span').textContent = Tweak.Options[Key].Label;
                Menu.appendChild(Item);
            }

            SelectChoices.set(ID, SelectOptions.get(ID) || []);
            UpdateSelectDisplay(Select, Tweak, DevMap.all || '—');
            Select.classList.toggle('TweakSelectDisabled', Unsupported.has(ID));
            Select.querySelector('.TweakSelectField').disabled = Unsupported.has(ID);
            Container.appendChild(Card);
            continue;
        }
        Input.id = 'Tweak-' + ID;
        Input.setAttribute('aria-label', Tweak.Label || ID);
        const Known = LiveState.has(ID);
        Input.checked = Known ? LiveState.get(ID) : false;
        Input.indeterminate = !Known;
        Input.disabled = Unsupported.has(ID);
        Input.dataset.tweakId = ID;
        Container.appendChild(Card);
    }
}

async function RenderTweaks() {
    RenderTweakCards(await CheckTweaks());
}

async function ApplyTweak(ID, Payload, Target = 'all') {
    const Tweak = Tweaks[ID];
    if (!Tweak) return;
    const Element = document.getElementById('Tweak-' + ID);
    const IsSelect = Tweak.Type === 'select';
    const Control = IsSelect ? Element.querySelector('.TweakSelectField') : Element;
    let PrevDevMap = null;
    if (IsSelect) {
        const DevMap = SelectDevMaps.get(ID) || {};
        PrevDevMap = { ...DevMap };
        const Ifaces = SelectIfaces.get(ID) || Object.keys(DevMap).filter(Key => Key !== 'all');
        if (Target === 'all') {
            for (const Dev of Ifaces) DevMap[Dev] = Payload;
            DevMap.all = Payload;
        } else {
            DevMap[Target] = Payload;
            DevMap.all = ComputeAll(ID, DevMap);
        }
        UpdateSelectDisplay(Element, Tweak, DevMap[Target] || Payload);
    }
    Control.disabled = true;
    TweakQueue = TweakQueue.then(async () => {
        try {
            const Command = Tweak.ONCommand
                ? (Payload ? Tweak.ONCommand : Tweak.OFFCommand)
                : `sh ${Service} apply '${ID}' '${IsSelect ? Payload : (Payload ? 'ON' : 'OFF')}' '${Target}'`;
            const Out = await exec(Command);
            const SaveFailed = Out.split('\n').includes('SAVE_FAILED');
            if (IsSelect) SelectDirty = ID;
            if (Tweak.ONCommand) Log('Apply', `${ID} : ${Payload ? 'ON' : 'OFF'}`, 'Info');
            const TargetLabel = Target === 'all' ? T('All') : Target;
            const Scope = IsSelect && !Tweak.Plain ? ` (${TargetLabel})` : '';
            Toast(SaveFailed ? T('Applied, but unable to save state') : `${T(Tweak.Label || ID)}${Scope} > ${IsSelect ? Tweak.Options[Payload].Label : T(Payload ? Tweak.ONLabel : Tweak.OFFLabel)}`);
        } catch (Err) {
            const Detail = IsSelect
                ? ` value=${Payload} target=${Target}`
                : ` state=${Payload ? 'ON' : 'OFF'}`;
            Log('TweakFail', `${ID}${Detail} | ${Err || 'unknown error'}`);
            Toast(T('Unable to apply tweak'));
            if (IsSelect) {
                SelectDirty = ID;
                if (PrevDevMap) {
                    SelectDevMaps.set(ID, PrevDevMap);
                    UpdateSelectDisplay(Element, Tweak, PrevDevMap[Target] || '—');
                }
            } else {
                Element.checked = !Payload;
            }
        } finally {
            Control.disabled = false;
            if (IsSelect) Control.focus();
        }
    }).catch(() => { });
}

async function MeasureUplink() {
    const Bytes = 2000000;
    const Payload = new Uint8Array(Bytes);
    let Total = 0, Count = 0;
    for (let I = 0; I < 2; I++) {
        const Start = performance.now();
        const Resp = await fetch('https://speed.cloudflare.com/__up', {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: Payload
        });
        if (!Resp.ok) throw new Error('HTTP ' + Resp.status);
        const Elapsed = (performance.now() - Start) / 1000;
        if (Elapsed > 0) { Total += (Bytes * 8) / (Elapsed * 1e6); Count++; }
    }
    if (!Count) throw new Error('invalid timing');
    const Mbps = Math.max(1, Math.round(Total / Count));
    Log('Uplink', `${Mbps} Mbps measured over ${Count} upload(s) of ${Bytes} bytes`, 'Debug');
    await exec(`sh ${Service} uplink ${Mbps}`);
    return Mbps;
}

function UpdateLogLevelDisplay(Level) {
    const Select = document.getElementById('SettingLogLevel');
    Select.dataset.current = Level;
    Select.querySelector('.TweakSelectValue').textContent = Level;
    for (const Item of Select.querySelectorAll('.TweakSelectItem')) {
        Item.classList.toggle('TweakSelectCurrent', Item.dataset.value === Level);
    }
    SyncSelectMenu(Select);
}

async function ApplyLogLevel(Level) {
    const Field = document.querySelector('#SettingLogLevel .TweakSelectField');
    Field.disabled = true;
    try {
        await exec(`sh ${Service} log_level ${Level}`);
        LogLevel = Level;
        UpdateLogLevelDisplay(Level);
        SyncLogBufferState();
        Toast(`${T('Log Level')} > ${Level}`);
    } catch (Err) {
        Log('LogLevel', `${Level} | ${Err || 'save failed'}`);
        Toast(T('Unable to save setting'));
    } finally {
        Field.disabled = false;
        Field.focus();
    }
}

function UpdateLogBufferDisplay(Size) {
    const Select = document.getElementById('SettingLogBuffer');
    Select.dataset.current = Size;
    Select.querySelector('.TweakSelectValue').textContent = Size;
    for (const Item of Select.querySelectorAll('.TweakSelectItem')) {
        Item.classList.toggle('TweakSelectCurrent', Item.dataset.value === Size);
    }
    SyncSelectMenu(Select);
}

function SyncLogBufferState() {
    const Select = document.getElementById('SettingLogBuffer');
    const Btn = document.getElementById('BtnExportLog');
    const Off = LogLevel === 'Off';
    Select.classList.toggle('TweakSelectDisabled', Off);
    Select.querySelector('.TweakSelectField').disabled = Off;
    if (Btn) {
        Btn.classList.toggle('TweakSelectDisabled', Off);
        Btn.disabled = Off;
    }
}

const Themes = ['Material', 'MiuiX'];
let Theme = 'Material';
try {
    const Cached = localStorage.getItem('VinNet_Theme');
    if (Cached && Themes.includes(Cached)) Theme = Cached;
} catch (e) { }

function ApplyTheme(Name) {
    document.documentElement.dataset.theme = Name;
}

function UpdateThemeDisplay(Name) {
    const Select = document.getElementById('SettingTheme');
    Select.dataset.current = Name;
    Select.querySelector('.TweakSelectValue').textContent = Name;
    for (const Item of Select.querySelectorAll('.TweakSelectItem')) {
        Item.classList.toggle('TweakSelectCurrent', Item.dataset.value === Name);
    }
    SyncSelectMenu(Select);
}

async function ApplyThemeSetting(Name) {
    const Field = document.querySelector('#SettingTheme .TweakSelectField');
    Field.disabled = true;
    try {
        await exec(`sh ${Service} theme ${Name}`);
        Theme = Name;
        try { localStorage.setItem('VinNet_Theme', Name); } catch (e) { }
        ApplyTheme(Name);
        UpdateThemeDisplay(Name);
        Toast(`${T('Theme')} > ${Name}`);
    } catch (Err) {
        Log('Theme', `${Name} | ${Err || 'save failed'}`);
        Toast(T('Unable to save setting'));
    } finally {
        Field.disabled = false;
        Field.focus();
    }
}

function UpdateLanguageDisplay(Name) {
    const Select = document.getElementById('SettingLanguage');
    if (!Select) return;
    Select.dataset.current = Name;
    Select.querySelector('.TweakSelectValue').textContent = LanguageLabel(Name);
    for (const Item of Select.querySelectorAll('.TweakSelectItem')) {
        Item.classList.toggle('TweakSelectCurrent', Item.dataset.value === Name);
    }
    SyncSelectMenu(Select);
}

function RenderLanguageOptions() {
    const Select = document.getElementById('SettingLanguage');
    const Menu = Select && Select.querySelector('.TweakSelectMenu');
    if (!Menu) return;
    Menu.textContent = '';
    for (const Name of LanguageNames) {
        const Item = document.createElement('button');
        Item.type = 'button';
        Item.className = 'TweakSelectItem';
        Item.dataset.value = Name;
        Item.innerHTML = '<span></span><svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';
        Item.querySelector('span').textContent = LanguageLabel(Name);
        Menu.appendChild(Item);
    }
}

function RelocalizeTweakSelects() {
    for (const Select of document.querySelectorAll('#PageTweaks .TweakSelect')) {
        const Tweak = Tweaks[Select.dataset.tweakId];
        if (Tweak) UpdateSelectDisplay(Select, Tweak, Select.dataset.current);
    }
}

async function ApplyLanguageSetting(Name) {
    const Field = document.querySelector('#SettingLanguage .TweakSelectField');
    Field.disabled = true;
    try {
        if (!await LoadStrings(Name)) throw new Error(`strings unavailable | ${Name}`);
        await exec(`sh ${Service} language ${Name}`);
        SetLanguage(Name);
        try { localStorage.setItem('VinNet_Language', Name); } catch (e) { }
        ApplyStaticText();
        UpdateLanguageDisplay(Name);
        UpdateHeader(Page[CurrentPageID]);
        RefreshWarnings();
        RelocalizeTweakSelects();
        Toast(`${T('Language')} > ${LanguageLabel(Name)}`);
    } catch (Err) {
        Log('Language', `${Name} | ${Err || 'save failed'}`);
        Toast(T('Unable to save setting'));
    } finally {
        Field.disabled = false;
        Field.focus();
    }
}

async function LoadLanguage() {
    let Saved = null;
    try { Saved = await exec(`sh ${Service} language`); }
    catch (Err) { Log('Language', `read | ${Err || 'failed'}`); }
    if (LanguageNames.includes(Saved)) SetLanguage(Saved);
    else {
        const Detected = DetectLanguage();
        SetLanguage(Detected !== 'English' ? Detected : Language);
    }
    if (!await LoadStrings(Language)) SetLanguage('English');
    ApplyStaticText();
    UpdateLanguageDisplay(Language);
}

async function ApplyLogBuffer(Size) {
    const Field = document.querySelector('#SettingLogBuffer .TweakSelectField');
    Field.disabled = true;
    try {
        await exec(`sh ${Service} log_buffer ${Size}`);
        LogBuffer = Size;
        UpdateLogBufferDisplay(Size);
        Toast(`${T('Log Buffer')} > ${Size}`);
    } catch (Err) {
        Log('LogBuffer', `${Size} | ${Err || 'save failed'}`);
        Toast(T('Unable to save setting'));
    } finally {
        SyncLogBufferState();
        Field.focus();
    }
}

let ExportingLog = false;
async function ExportLog() {
    if (ExportingLog) return;
    ExportingLog = true;
    try {
        if (LogLevel === 'Off') {
            Toast(T('No Log to Export'));
            return;
        }
        await exec(`sh ${Service} export_log`);
    } catch (Err) {
        if (Err === 'EMPTY' || Err?.includes('EMPTY')) {
            Toast(T('No Log to Export'));
        } else {
            Toast(T('Failed to Export Log'));
            Log('ExportLog', `${Err?.message || Err || 'failed'}`);
        }
    } finally {
        ExportingLog = false;
    }
}

async function LoadTheme() {
    if (typeof window.ksu?.exec !== 'function') {
        ApplyTheme(Theme);
        return;
    }
    try {
        const Saved = await exec(`sh ${Service} theme`);
        Theme = Themes.includes(Saved) ? Saved : 'Material';
        try { localStorage.setItem('VinNet_Theme', Theme); } catch (e) { }
    } catch (Err) {
        Theme = 'Material';
        Log('Theme', `read | ${Err || 'failed'}`);
    }
    ApplyTheme(Theme);
    UpdateThemeDisplay(Theme);
}

async function LoadSettings() {
    const Input = document.getElementById('PersistentTweaks');
    const LogSelect = document.getElementById('SettingLogLevel');
    const ExportBtn = document.getElementById('BtnExportLog');
    if (typeof window.ksu?.exec !== 'function') {
        Input.indeterminate = true;
        Input.disabled = true;
        LogSelect.classList.add('TweakSelectDisabled');
        LogSelect.querySelector('.TweakSelectField').disabled = true;
        const BufferSelect = document.getElementById('SettingLogBuffer');
        BufferSelect.classList.add('TweakSelectDisabled');
        BufferSelect.querySelector('.TweakSelectField').disabled = true;
        const ThemeSelect = document.getElementById('SettingTheme');
        if (ThemeSelect) {
            ThemeSelect.classList.add('TweakSelectDisabled');
            ThemeSelect.querySelector('.TweakSelectField').disabled = true;
            ThemeSelect.querySelector('.TweakSelectValue').textContent = '—';
        }
        const LanguageSelect = document.getElementById('SettingLanguage');
        if (LanguageSelect) {
            LanguageSelect.classList.add('TweakSelectDisabled');
            LanguageSelect.dataset.current = '—';
            LanguageSelect.querySelector('.TweakSelectField').disabled = true;
            LanguageSelect.querySelector('.TweakSelectValue').textContent = '—';
        }
        if (ExportBtn) {
            ExportBtn.classList.add('TweakSelectDisabled');
            ExportBtn.disabled = true;
            ExportBtn.innerHTML = '<span>—</span>';
        }
        LogLevel = 'Off';
        LogQueue = [];
        return;
    }
    if (ExportBtn) {
        ExportBtn.innerHTML = `
            <svg viewBox="0 0 24 24" aria-hidden="true">
                <use href="#ExportLog"></use>
            </svg>
            <span data-i18n="Export">${T('Export')}</span>
        `;
    }
    try {
        const Level = await exec(`sh ${Service} log_level`);
        if (!LogLevels.includes(Level)) throw new Error(`invalid level [${Level}]`);
        LogLevel = Level;
    } catch (Err) {
        LogLevel = 'Error';
        Log('LogLevel', `read | ${Err || 'failed'}`);
    }
    UpdateLogLevelDisplay(LogLevel);
    try {
        const Size = await exec(`sh ${Service} log_buffer`);
        LogBuffer = LogBufferSizes.includes(Size) ? Size : '32k';
    } catch (Err) {
        LogBuffer = '32k';
        Log('LogBuffer', `read | ${Err || 'failed'}`);
    }
    UpdateLogBufferDisplay(LogBuffer);
    SyncLogBufferState();
    FlushLog();
    try {
        await ReadPersistent();
        Input.checked = PersistentOn;
        Input.indeterminate = false;
    } catch (Err) {
        Input.indeterminate = true;
        Log('Persistent', `${Err || 'unable to read setting'}`);
    }
}

const Metadata = [
    ['MetadataID', 'ID'], ['MetadataName', 'Name'],
    ['MetadataAuthor', 'Author'], ['MetadataDescription', 'Description'],
];

async function LoadMetadata() {
    const Cached = await FetchJSON('Metadata.json');
    requestAnimationFrame(() => {
        for (const [ID, Key] of Metadata) {
            const Element = document.getElementById(ID);
            if (Element) Element.textContent = (Cached && Cached[Key]) || '—';
        }
        const VersionElement = document.getElementById('MetadataVersion');
        if (VersionElement) {
            VersionElement.textContent = Cached && Cached.Version
                ? (Cached.VersionCode ? `${Cached.Version} (${Cached.VersionCode})` : Cached.Version)
                : '—';
        }
    });
}

const Links = [
    { Label: 'Repository', Href: 'https://github.com/Vinzz1234567890/VinNet', Icon: 'Repository', IconClass: 'ir-icon-github', Text: 'VinNet' },
    { Label: 'Channel', Href: 'https://t.me/VinzzRepository', Icon: 'Telegram', IconClass: 'ir-icon-telegram', Text: 'Vinzz Repository' },
    { Label: 'Feedback', Href: 'https://t.me/Vinzz1234567890', Icon: 'Telegram', IconClass: 'ir-icon-telegram', Text: 'Vinzz' },
];

function RenderLinks() {
    const Container = document.getElementById('LinkRows');
    const Template = document.getElementById('LinkRowTemplate');
    Container.replaceChildren();
    for (const Link of Links) {
        const Row = Template.content.cloneNode(true);
        const RowLabel = Row.querySelector('.IndexRowlabel');
        RowLabel.dataset.i18n = Link.Label;
        RowLabel.textContent = T(Link.Label);
        const Anchor = Row.querySelector('.chip');
        Anchor.href = Link.Href;
        const Icon = Anchor.querySelector('svg');
        Icon.setAttribute('class', 'chip-icon ' + Link.IconClass);
        Icon.querySelector('use').setAttribute('href', '#' + Link.Icon);
        Row.querySelector('.ir-link-label').textContent = Link.Text;
        Container.appendChild(Row);
    }
}

const IndexRowTemplate = document.getElementById('IndexRowTemplate');

function RenderRows(ContainerID, Rows) {
    const Container = document.getElementById(ContainerID);
    for (const [ID, Label] of Rows) {
        const Row = IndexRowTemplate.content.cloneNode(true);
        const RowLabel = Row.querySelector('.IndexRowlabel');
        RowLabel.dataset.i18n = Label;
        RowLabel.textContent = T(Label);
        Row.querySelector('.IndexRowValue').id = ID;
        Container.appendChild(Row);
    }
}

const Profiles = { Apps: [], Loaded: false, Query: '', Expanded: null, Selected: new Map() };
let AppSearchTimer = 0;

function ParseJSON(Text) {
    try { return JSON.parse(Text); } catch { return null; }
}

function PackageNames(Out) {
    return Out.split('\n').map(Line => Line.trim().replace(/^package:/, '')).filter(Boolean);
}

async function LoadApps() {
    const K = window.ksu || {};
    let Names = null;
    if (typeof K.listPackages === 'function') {
        try { Names = ParseJSON(K.listPackages('all')); } catch (Err) { Log('Apps', `listPackages | ${Err || 'failed'}`); }
    }
    if (!Names && typeof K.listAllPackages === 'function') {
        try { Names = ParseJSON(K.listAllPackages()); } catch (Err) { Log('Apps', `listAllPackages | ${Err || 'failed'}`); }
    }
    const Bridge = Array.isArray(Names) && Names.length > 0;
    if (!Bridge) {
        const Out = await exec('pm list packages').catch(Err => { Log('Apps', `pm list | ${Err || 'failed'}`); return ''; });
        Names = PackageNames(Out);
    }
    Names = [...new Set(Names || [])];
    if (!Names.length) { Log('Apps', 'no packages reported', 'Debug'); return; }

    const Infos = new Map();
    if (typeof K.getPackagesInfo === 'function') {
        try {
            for (const Info of ParseJSON(K.getPackagesInfo(JSON.stringify(Names))) || []) {
                if (Info && Info.packageName && !Info.error) Infos.set(Info.packageName, Info);
            }
        } catch (Err) { Log('Apps', `getPackagesInfo | ${Err || 'failed'}`); }
    }

    let SystemSet = null;
    if (typeof K.listPackages === 'function') {
        try { SystemSet = new Set(ParseJSON(K.listPackages('system')) || []); } catch (e) { }
    }
    if (!SystemSet) {
        const Out = await exec('pm list packages -s').catch(() => '');
        SystemSet = new Set(PackageNames(Out));
    }

    const UserApps = Names.filter(Package => {
        const Info = Infos.get(Package) || {};
        return !(Info.isSystem != null ? Boolean(Info.isSystem) : SystemSet.has(Package));
    });

    Profiles.Apps = UserApps.map(Package => {
        const Info = Infos.get(Package) || {};
        return {
            Package,
            Label: Info.appLabel || Package,
            Icon: Bridge ? `ksu://icon/${Package}` : '',
        };
    }).sort((A, B) => A.Label.localeCompare(B.Label, undefined, { sensitivity: 'base' }));
    Log('Apps', `${Profiles.Apps.length} user apps of ${Names.length} from ${Bridge ? 'manager' : 'pm'}`, 'Debug');
}

function SyncAppProfile(Row, Choice) {
    const Active = Choice === 'Gaming' || Choice === 'Multitasking' ? Choice : 'None';
    const Badge = Row.querySelector('.AppBadge');
    if (Badge) {
        const Show = Active !== 'None';
        Badge.hidden = !Show;
        if (Show) Badge.dataset.i18n = Active;
        else delete Badge.dataset.i18n;
        Badge.textContent = Show ? T(Active) : '';
    }
    for (const Opt of Row.querySelectorAll('.AppProfileOption')) {
        if (Opt.dataset.i18n) Opt.textContent = T(Opt.dataset.i18n);
        const Match = Opt.dataset.profile === Active;
        Opt.classList.toggle('AppProfileActive', Match);
        Opt.setAttribute('aria-checked', Match ? 'true' : 'false');
    }
}

function SetAppExpanded(Row, Open) {
    Row.classList.toggle('AppOpen', Open);
    const Trigger = Row.querySelector('.AppTrigger');
    const Panel = Row.querySelector('.AppPanel');
    if (Trigger) Trigger.setAttribute('aria-expanded', Open ? 'true' : 'false');
    if (Panel) {
        Panel.inert = !Open;
        Panel.setAttribute('aria-hidden', Open ? 'false' : 'true');
    }
}

function RenderApps() {
    const Container = document.getElementById('AppList');
    const Template = document.getElementById('AppRowTemplate');
    if (!Container || !Template) return;
    const Query = Profiles.Query.trim().toLowerCase();
    const Visible = Profiles.Apps.filter(App =>
        !Query || App.Label.toLowerCase().includes(Query) || App.Package.toLowerCase().includes(Query));
    Container.replaceChildren();
    if (!Visible.length) {
        const Empty = document.createElement('div');
        Empty.className = 'AppEmpty';
        const Key = Profiles.Apps.length ? 'No apps found' : 'Application list unavailable';
        Empty.dataset.i18n = Key;
        Empty.textContent = T(Key);
        Container.appendChild(Empty);
    } else {
        const Fragment = document.createDocumentFragment();
        for (const App of Visible) {
            const Clone = Template.content.cloneNode(true);
            const Row = Clone.querySelector('.AppRow');
            Row.dataset.package = App.Package;
            const Icon = Row.querySelector('.AppIcon');
            const Fallback = Icon.querySelector('.AppIconFallback');
            Fallback.textContent = (App.Label || App.Package).charAt(0).toUpperCase();
            const Img = Icon.querySelector('img');
            if (App.Icon) {
                Img.addEventListener('load', () => Fallback.remove(), { once: true });
                Img.addEventListener('error', () => Img.remove(), { once: true });
                Img.src = App.Icon;
                if (Img.complete && Img.naturalWidth > 0) Fallback.remove();
            } else Img.remove();
            Row.querySelector('.AppName').textContent = App.Label;
            Row.querySelector('.AppPackage').textContent = App.Package;
            Row.querySelector('.AppProfileGroup')?.setAttribute('aria-label', App.Label);
            SyncAppProfile(Row, Profiles.Selected.get(App.Package) || 'None');
            SetAppExpanded(Row, Profiles.Expanded === App.Package);
            Fragment.appendChild(Clone);
        }
        Container.appendChild(Fragment);
    }
    const Count = document.getElementById('AppCount');
    if (Count) {
        if (Profiles.Apps.length) {
            const Unit = document.createElement('span');
            Unit.dataset.i18n = Visible.length === 1 ? 'application' : 'applications';
            Unit.textContent = T(Unit.dataset.i18n);
            Count.replaceChildren(`${Visible.length} `, Unit);
        } else Count.textContent = '';
    }
}

async function LoadProfiles() {
    if (Profiles.Loaded) return;
    Profiles.Loaded = true;
    try { await LoadApps(); }
    catch (Err) { Log('Apps', `${Err || 'load failed'}`); }
    Profiles.Loaded = Profiles.Apps.length > 0;
    RenderApps();
}

async function DecodeImage(ImageElement) {
    if (!ImageElement) return;
    try {
        if (ImageElement.complete) {
            if (ImageElement.decode) await ImageElement.decode();
        } else {
            await new Promise((resolve) => {
                ImageElement.onload = () => { ImageElement.decode ? ImageElement.decode().then(resolve, resolve) : resolve(); };
                ImageElement.onerror = () => { Log('Image', `${ImageElement.src} | load failed`); resolve(); };
            });
        }
    } catch (Err) {
        Log('Image', `${ImageElement.currentSrc || ImageElement.src || 'unknown'} | ${Err || 'decode failed'}`);
    }
}

function SetupEventListeners() {
    SetupGestureListeners();

    document.addEventListener('input', Event => {
        if (Event.target.id !== 'AppSearch') return;
        Profiles.Query = Event.target.value;
        clearTimeout(AppSearchTimer);
        AppSearchTimer = setTimeout(RenderApps, 120);
    });

    document.addEventListener('change', Event => {
        if (Event.target.id === 'PersistentTweaks') {
            const Input = Event.target, Enabled = Input.checked;
            Input.disabled = true;
            TweakQueue = TweakQueue.then(async () => {
                try {
                    await exec(`sh ${Service} persistent ${Enabled ? 'ON' : 'OFF'}`);
                    PersistentOn = Enabled;
                    PersistentReady = Promise.resolve();
                    RefreshWarnings();
                    Toast(`${T('Persistent Tweaks')} > ${T(Enabled ? 'Enabled' : 'Disabled')}`);
                } catch (Err) {
                    Input.checked = !Enabled;
                    Log('Persistent', `${Err || 'failed'}`);
                    Toast(T('Unable to save setting'));
                } finally {
                    Input.disabled = false;
                }
            }).catch(() => { });
            return;
        }
        if (Event.target.matches('#PageTweaks Input[type="checkbox"]')) {
            ApplyTweak(Event.target.dataset.tweakId, Event.target.checked);
        }
    });

    document.addEventListener('click', async Event => {
        const ExportBtn = Event.target.closest('#BtnExportLog');
        if (ExportBtn) {
            ExportLog();
            return;
        }

        const Chip = Event.target.closest('.TweakChip');
        if (Chip) {
            const ChipsContainer = Chip.closest('.TweakChips'), Card = Chip.closest('.Card');
            if (!ChipsContainer || !Card) return;
            for (const C of ChipsContainer.querySelectorAll('.TweakChip')) C.classList.toggle('TweakChipActive', C === Chip);
            const Target = Chip.dataset.target, Select = Card.querySelector('.TweakSelect');
            if (Select) {
                Select.dataset.target = Target;
                const TweakID = Select.dataset.tweakId, Tweak = Tweaks[TweakID];
                if (Tweak) {
                    const DevMap = SelectDevMaps.get(TweakID) || {};
                    UpdateSelectDisplay(Select, Tweak, DevMap[Target] || '—');
                }
            }
            return;
        }

        const AppOption = Event.target.closest('.AppProfileOption');
        if (AppOption) {
            const Row = AppOption.closest('.AppRow'), Package = Row?.dataset.package, Profile = AppOption.dataset.profile;
            if (!Package || !Profile) return;
            if (Profile === 'None') Profiles.Selected.delete(Package);
            else Profiles.Selected.set(Package, Profile);
            SyncAppProfile(Row, Profile);
            return;
        }

        const AppTrigger = Event.target.closest('.AppTrigger');
        if (AppTrigger) {
            const Row = AppTrigger.closest('.AppRow'), Package = Row?.dataset.package;
            if (!Package) return;
            const WillOpen = !Row.classList.contains('AppOpen');
            for (const Open of document.querySelectorAll('#AppList .AppRow.AppOpen')) {
                if (Open !== Row) SetAppExpanded(Open, false);
            }
            SetAppExpanded(Row, WillOpen);
            Profiles.Expanded = WillOpen ? Package : null;
            if (WillOpen) {
                const Nav = document.getElementById('Navigation');
                const BottomLimit = (Nav ? Nav.getBoundingClientRect().top : innerHeight) - 8;
                setTimeout(() => {
                    if (!Row.isConnected || !Row.classList.contains('AppOpen')) return;
                    const Rect = Row.getBoundingClientRect();
                    if (Rect.bottom > BottomLimit) {
                        const Behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
                        Row.closest('.Page')?.scrollBy({ top: Rect.bottom - BottomLimit + 8, behavior: Behavior });
                    }
                }, 240);
            }
            return;
        }

        const Field = Event.target.closest('.TweakSelectField');
        if (Field) {
            const Select = Field.closest('.TweakSelect'), WillOpen = !Select.classList.contains('TweakSelectOpen');
            CloseSelectMenus();
            if (WillOpen && SyncSelectMenu(Select)) {
                Select.classList.add('TweakSelectOpen');
                const Menu = Select.querySelector('.TweakSelectMenu');
                Menu.hidden = false;
                Field.setAttribute('aria-expanded', 'true');
                const FieldRect = Field.getBoundingClientRect();
                const NavH = document.getElementById('Navigation').offsetHeight;
                const SpaceBelow = innerHeight - FieldRect.bottom - NavH - 8;
                const SpaceAbove = FieldRect.top - 8;
                Select.classList.toggle('TweakSelectUp', Menu.offsetHeight > SpaceBelow && SpaceAbove > SpaceBelow);
            }
            return;
        }
        const Item = Event.target.closest('.TweakSelectItem');
        if (Item) {
            const Select = Item.closest('.TweakSelect');
            CloseSelectMenus();
            const Value = Item.dataset.value;
            if (Select.id === 'SettingLogLevel') {
                if (Value !== Select.dataset.current) ApplyLogLevel(Value);
                return;
            }
            if (Select.id === 'SettingLogBuffer') {
                if (Value !== Select.dataset.current) ApplyLogBuffer(Value);
                return;
            }
            if (Select.id === 'SettingTheme') {
                if (Value !== Select.dataset.current) await ApplyThemeSetting(Value);
                return;
            }
            if (Select.id === 'SettingLanguage') {
                if (Value !== Select.dataset.current) await ApplyLanguageSetting(Value);
                return;
            }
            const Target = Select.dataset.target || 'all';
            if (Value !== Select.dataset.current) {
                if (Value === 'cake') {
                    Toast(T('Measuring uplink…'));
                    try {
                        await MeasureUplink();
                    } catch (Err) {
                        Log('Uplink', `${Err || 'measure failed'}`);
                        Toast(T('Uplink measurement failed'));
                    }
                }
                ApplyTweak(Select.dataset.tweakId, Value, Target);
            }
            return;
        }
        CloseSelectMenus();
    });

    document.addEventListener('click', Event => {
        const Link = Event.target.closest('#PageInfo A[href]');
        if (Link) {
            Event.preventDefault();
            OpenLink(Link.href);
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) { StopLiveTicker(); FlushLog(); } else StartLiveTicker();
    });
}

function InitLayout() {
    RenderRows('MonitorRows', [['Latency', 'Latency'], ['Jitter', 'Jitter']]);
    RenderRows('EnvironmentRows', [...Environment, ['Root', 'Root'], ['Vendor', 'Vendor']]);
    RenderRows('MetadataRows', [...Metadata, ['MetadataVersion', 'Version']]);
    RenderPages();
    SyncPageAttributes();
}

let Revealed = false;
function Reveal() {
    if (Revealed) return;
    Revealed = true;
    window.__VinNetReady = true;
    if (window.__VinNetBoot) clearTimeout(window.__VinNetBoot);
    document.getElementById('WebUI').classList.add('Ready');
    UpdateNavigationIcons();
    const LoadingScreen = document.getElementById('LoadingScreen');
    if (LoadingScreen) {
        LoadingScreen.addEventListener('transitionend', () => LoadingScreen.remove(), { once: true });
        setTimeout(() => LoadingScreen.remove(), 400);
        LoadingScreen.classList.add('Hide');
    }
    StartLiveTicker();
}

async function Load() {
    const Start = performance.now();
    Log('Session', navigator.userAgent, 'Info');
    setTimeout(() => { if (!Revealed) Log('Load', 'watchdog: data still pending after 8s'); Reveal(); }, 8000);
    FetchMonitor().catch(Err => Log('Monitor', `fetch | ${Err || 'failed'}`));
    await LoadLanguage();
    const Results = await Promise.allSettled([
        LoadTheme(),
        LoadEnvironment(),
        LoadMetadata(),
        EnsureDaemon().then(LoadProcessID),
        RenderLinks(),
        RenderTweaks(),
        LoadSettings(),
        ...Array.from(document.querySelectorAll('.Banner'), DecodeImage),
        new Promise(r => setTimeout(r, 300)),
    ]);
    for (const Result of Results) {
        if (Result.status === 'rejected') {
            Log('Load', `${Result.reason?.stack || Result.reason || 'failed'}`);
        }
    }
    Log('Load', `ready in ${Math.round(performance.now() - Start)} ms`, 'Debug');
    Reveal();
}

function Boot() {
    InitLayout();
    RenderLanguageOptions();
    ApplyStaticText();
    UpdateLanguageDisplay(Language);
    SetupEventListeners();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(Load, 100));
    else setTimeout(Load, 100);
}

Boot();