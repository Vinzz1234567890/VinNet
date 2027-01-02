const Core = '/data/adb/VinNet';
const Service = '/data/adb/modules/VinNet/service.sh';
const ExecTimeout = 20000;
let CallbackCounter = 0;
let ShellQueue = Promise.resolve();

function QueueShell(Start) {
    const Next = ShellQueue.then(Start, Start);
    ShellQueue = Next.then(() => { }, () => { });
    return Next;
}

function Retire(Name) {
    const Sink = () => { };
    Sink.stdout = Sink.stderr = { emit: Sink };
    Sink.emit = Sink;
    window[Name] = Sink;
    setTimeout(() => { delete window[Name]; }, 60000);
}

function exec(cmd, Quiet = false, Timeout = ExecTimeout) {
    return QueueShell(() => new Promise((resolve, reject) => {
        if (!window.ksu || typeof ksu.exec !== 'function') { resolve(''); return; }
        const CallbackName = `__exec_cb_${++CallbackCounter}`, Start = performance.now();
        let Settled = false;
        const Timer = setTimeout(() => Finish(-1, 'timeout'), Timeout);
        function Finish(Code, Message) {
            if (Settled) return;
            Settled = true;
            clearTimeout(Timer);
            Retire(CallbackName);
            if (!Quiet) Log('Exec', `${Math.round(performance.now() - Start)} ms | exit ${Code} | ${cmd}`, 'Debug');
            Code === 0 ? resolve(Message) : reject(Message);
        }
        window[CallbackName] = (Code, Output, Error) => Finish(Code, (Code === 0 ? Output : Error || '').trim());
        try { ksu.exec(cmd, JSON.stringify({}), CallbackName); } catch (e) { Finish(-1, String(e)); }
    }));
}

function runShell(Command, Quiet = false) {
    if (!window.ksu || typeof ksu.spawn !== 'function') return Promise.reject('ksu.spawn unavailable');
    return QueueShell(() => new Promise((resolve, reject) => {
        const CallbackName = `__spawn_cb_${++CallbackCounter}`, Start = performance.now();
        const Out = [], Err = [];
        let Settled = false;
        const Timer = setTimeout(() => finish(-1), ExecTimeout);
        function finish(Code) {
            if (Settled) return;
            Settled = true;
            clearTimeout(Timer);
            Retire(CallbackName);
            const Stdout = Out.join('\n').trim(), Stderr = Err.join('\n').trim();
            if (!Quiet) Log('Exec', `${Math.round(performance.now() - Start)} ms | exit ${Code} | spawn ${Command}`, 'Debug');
            Code === 0 ? resolve(Stdout) : reject(Stderr || Stdout || `exit ${Code}`);
        }
        window[CallbackName] = {
            stdout: { emit: (Event, Data) => { if (Event === 'data' && Data != null) Out.push(Data); } },
            stderr: { emit: (Event, Data) => { if (Event === 'data' && Data != null) Err.push(Data); } },
            emit: (Event, Data) => { if (Event === 'exit') finish(Data); },
        };
        try {
            ksu.spawn(Command, '[]', JSON.stringify({}), CallbackName);
        } catch (Err2) {
            clearTimeout(Timer);
            Settled = true;
            delete window[CallbackName];
            reject(String(Err2));
        }
    }));
}

const Sleep = Ms => new Promise(Resolve => setTimeout(Resolve, Ms));

const LogLevels = ['Off', 'Error', 'Info', 'Debug'];
const LogBufferSizes = ['2k', '8k', '32k', '128k', '512k'];
let LogLevel = null, LogQueue = [], LogFlushing = false, LogFlushTimer = null, LogBuffer = null;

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
    LogFlushTimer = setTimeout(() => { LogFlushTimer = null; FlushLog(); }, 2000);
}

function FlushLog() {
    if (LogFlushTimer) { clearTimeout(LogFlushTimer); LogFlushTimer = null; }
    if (LogFlushing || !LogLevel) return;
    const Max = LogLevels.indexOf(LogLevel);
    const Pending = LogQueue.filter(([Rank]) => Rank <= Max).slice(-40);
    const Lines = Pending.map(([, Line]) => `'${Line.replace(/'/g, "'\\''")}'`);
    LogQueue = [];
    if (!Lines.length) return;
    LogFlushing = true;
    exec(`sh ${Service} log ${Lines.join(' ')}`, true)
        .catch(() => { LogQueue = Pending.concat(LogQueue).slice(-80); })
        .finally(() => { LogFlushing = false; if (LogQueue.length) ScheduleFlush(); });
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

async function FetchJSON(File, Quiet = false, Timeout = ExecTimeout) {
    let Raw = '';
    try { Raw = await exec(`cat ${Core}/${File} 2>/dev/null`, Quiet, Timeout); } catch { return null; }
    if (!Raw) return null;
    try { return JSON.parse(Raw); }
    catch (Err) { Log(`JSON:${File}`, `${Err || 'parse failed'} | ${Raw.slice(0, 200)}`); return null; }
}

let DataRequest = null;
const FetchData = (Quiet = false) => DataRequest ??= FetchJSON('Data.json', Quiet, 5000).finally(() => { DataRequest = null; });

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
const GetElement = ID => {
    if (!ElementCache.has(ID)) ElementCache.set(ID, document.getElementById(ID));
    return ElementCache.get(ID);
};

const LatencyColor = v => v <= 30 ? 'var(--Good)' : v <= 50 ? 'var(--Warn)' : 'var(--Bad)';
const JitterColor = v => v === 0 ? 'var(--Good)' : v <= 10 ? 'var(--Warn)' : 'var(--Bad)';
const LossColor = JitterColor;
const LatencyStatus = v => v <= 30 ? 'Good' : v <= 50 ? 'Fair' : 'High';
const JitterStatus = v => v === 0 ? 'Stable' : v <= 10 ? 'Variable' : 'High';
const LossStatus = v => v === 0 ? 'Clean' : v <= 10 ? 'Degraded' : 'High';

const Languages = {
    English: { Label: 'English', File: null, Html: 'en', Codes: ['en'] },
    Indonesian: { Label: 'Indonesian', File: 'Languages/Indonesian.js', Html: 'id', Codes: ['id', 'in'] },
};
const LanguageNames = Object.keys(Languages);
const LanguageLabel = Name => Languages[Name]?.Label || Name;
const Strings = window.VinNetStrings ||= {};
const StringsLoading = new Map();

function LoadStrings(Name) {
    const Entry = Languages[Name];
    if (!Entry) return Promise.resolve(false);
    if (!Entry.File || Strings[Name]) return Promise.resolve(true);
    if (StringsLoading.has(Name)) return StringsLoading.get(Name);
    const Loading = new Promise(Resolve => {
        const Script = document.createElement('script');
        Script.src = Entry.File;
        Script.onload = () => { if (!Strings[Name]) StringsLoading.delete(Name); Resolve(Boolean(Strings[Name])); };
        Script.onerror = () => { StringsLoading.delete(Name); Log('Language', `${Entry.File} | load failed`); Resolve(false); };
        document.head.appendChild(Script);
    });
    StringsLoading.set(Name, Loading);
    return Loading;
}

let Language = 'English';
const T = Key => Strings[Language]?.[Key] || Key;

function MatchLanguage(Tag) {
    const Base = String(Tag || '').toLowerCase().split(/[-_]/)[0];
    return LanguageNames.find(Name => Languages[Name].Codes.includes(Base)) || 'English';
}

function DetectLanguage() {
    const Tags = [];
    try { if (Array.isArray(navigator.languages)) Tags.push(...navigator.languages); } catch { }
    if (navigator.language) Tags.push(navigator.language);
    return Tags.length ? MatchLanguage(Tags[0]) : 'English';
}

function ReadCachedLanguage() {
    try {
        const Cached = localStorage.getItem('VinNet_Language');
        if (Cached === 'Indonesia') return 'Indonesian';
        if (LanguageNames.includes(Cached)) return Cached;
    } catch { }
    return null;
}

function SetLanguage(Name) {
    Language = LanguageNames.includes(Name) ? Name : 'English';
    document.documentElement.lang = Languages[Language].Html;
}

function ApplyStaticText() {
    for (const El of document.querySelectorAll('[data-i18n]')) El.textContent = T(El.dataset.i18n);
    for (const El of document.querySelectorAll('[data-i18n-aria]')) El.setAttribute('aria-label', T(El.dataset.i18nAria));
    for (const El of document.querySelectorAll('[data-i18n-placeholder]')) El.placeholder = T(El.dataset.i18nPlaceholder);
}

SetLanguage(ReadCachedLanguage() || DetectLanguage());

async function ExecFields(Entries) {
    const Results = await Promise.all(Entries.map(async ([ID, , CMD]) => {
        try { return [ID, await exec(CMD) || '—']; }
        catch (Err) { Log(`Exec:${ID}`, `${CMD} | ${Err || 'failed'}`); return [ID, '—']; }
    }));
    requestAnimationFrame(() => {
        for (const [ID, Text] of Results) {
            const Element = document.getElementById(ID);
            if (Element) Element.textContent = Text;
        }
    });
}

const Page = {
    Dashboard: { Title: 'VinNet' },
    Tweaks: { Title: 'Tweaks' },
    Profiles: { Title: 'Profiles' },
    Settings: { Title: 'Settings' },
    Info: { Title: 'Info' },
};
const PageList = Object.keys(Page);
const PagesElement = document.querySelector('.Pages');
const PageWidth = () => PagesElement.clientWidth || 0;
const CommitRatio = 0.22, CommitMaxPx = 96, CommitMinPx = 64, EdgeLimitRatio = 0.16;

let CurrentPageID = PageList[0], CurrentPageIndex = 0;
let DragOffset = 0, PendingOffset = 0, DragFrameID = 0, Dragging = false;
let DragLastX = 0, DragLastAt = 0, DragVelocity = 0;
let GestureAxis = null, GestureKind = null, GestureStartX = 0, GestureStartY = 0, GesturePointerID = null;
let NavigationButtons = null, NavigationSVGS = null, NavigationSVGButtonMap = null;
let HeaderTitle = null, HeaderTimer = 0;
let LastPageBase = null, LastPageDrag = null;

function RenderPages() {
    const Base = `${CurrentPageIndex * -100}%`, Drag = `${DragOffset}px`;
    if (Base !== LastPageBase) PagesElement.style.setProperty('--page-base', LastPageBase = Base);
    if (Drag !== LastPageDrag) PagesElement.style.setProperty('--page-drag', LastPageDrag = Drag);
}

const PageSlideMs = 400;
let PageWorkTimer = 0;

function DeferPageWork(ID, Run) {
    clearTimeout(PageWorkTimer);
    PageWorkTimer = setTimeout(() => {
        PageWorkTimer = 0;
        if (CurrentPageID === ID) Run();
    }, PageSlideMs + 120);
}

function SyncPageAttributes() {
    Array.from(PagesElement.children).forEach((Child, I) => {
        const Active = I === CurrentPageIndex;
        Child.toggleAttribute('inert', !Active);
        Child.classList.toggle('Active', Active);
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
        const Path = SVG.querySelector('path');
        const D = SVG.dataset[Active ? 'fill' : 'outline'];
        if (Path && Path.getAttribute('d') !== D) Path.setAttribute('d', D);
    });
}

function FillHeader(Meta) {
    HeaderTitle.dataset.i18n = Meta.Title;
    HeaderTitle.textContent = T(Meta.Title);
}

function UpdateHeader(Meta) {
    if (!Meta) return;
    HeaderTitle ||= document.querySelector('.HeaderTitle');
    if (!HeaderTitle) return;
    const HeaderText = HeaderTitle.parentElement;
    if (!HeaderText) { FillHeader(Meta); return; }
    HeaderText.style.opacity = '0';
    clearTimeout(HeaderTimer);
    HeaderTimer = setTimeout(() => { FillHeader(Meta); HeaderText.style.opacity = '1'; }, 150);
}

function SyncNavigation(ID) {
    NavigationButtons ||= document.querySelectorAll('.NavigationBar, .NavigationBarActive');
    NavigationButtons.forEach(B => {
        const IsActive = B.dataset.page === ID;
        B.classList.toggle('NavigationBarActive', IsActive);
        B.classList.toggle('NavigationBar', !IsActive);
        IsActive ? B.setAttribute('aria-current', 'page') : B.removeAttribute('aria-current');
    });
    UpdateNavigationIcons();
}

function SetActivePage(ID) {
    const Index = PageList.indexOf(ID);
    if (Index === -1 || ID === CurrentPageID) return;
    CurrentPageID = ID;
    CurrentPageIndex = Index;
    RenderPages();
    SyncPageAttributes();
    SyncNavigation(ID);
    UpdateHeader(Page[ID]);
    if (ID === 'Dashboard') DeferPageWork('Dashboard', LiveTick);
    if (ID === 'Tweaks') {
        if (TweaksRendered) DeferPageWork('Tweaks', LiveTick);
        else RenderTweaks().catch(Err => Log('Tweaks', `refresh | ${Err || 'failed'}`));
    }
    if (ID === 'Profiles') DeferPageWork('Profiles', () => LoadProfiles().catch(Err => Log('Apps', `refresh | ${Err || 'failed'}`)));
    if (ID === 'Info' && !InfoLoaded && !InfoRetried) {
        InfoRetried = true;
        LoadInfo().catch(Err => Log('Info', `refresh | ${Err || 'failed'}`));
    }
}

function CommitTargetIndex() {
    const Width = PageWidth();
    const Threshold = Width ? Math.min(Width * CommitRatio, CommitMaxPx) : CommitMinPx;
    if (DragOffset < -Threshold && CurrentPageIndex < PageList.length - 1) return CurrentPageIndex + 1;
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
    GestureAxis = GestureKind = GesturePointerID = null;
    DragOffset = PendingOffset = DragVelocity = DragLastAt = 0;
    PagesElement.classList.remove('Dragging', 'Bounce');
}

function BeginGesture(X, Y, Kind, PointerID) {
    if (DragFrameID) { cancelAnimationFrame(DragFrameID); DragFrameID = 0; }
    ResetGesture();
    GestureKind = Kind; GesturePointerID = PointerID;
    GestureStartX = X; GestureStartY = Y;
    Dragging = true;
    RenderPages();
}

function MoveGesture(X, Y, Event, OnAxisLock) {
    if (!Dragging) return;
    if (GestureAxis === null) {
        const AbsX = Math.abs(X - GestureStartX), AbsY = Math.abs(Y - GestureStartY);
        if (AbsX < 10 && AbsY < 10) return;
        if (AbsY >= AbsX) {
            GestureAxis = 'y';
            Dragging = false;
            PagesElement.classList.remove('Dragging');
            DragOffset = PendingOffset = 0;
            RenderPages();
            return;
        }
        GestureAxis = 'x';
        GestureStartX = X;
        PagesElement.classList.add('Dragging');
        if (OnAxisLock) try { OnAxisLock(); } catch { }
    }
    if (GestureAxis !== 'x') return;
    if (Event.cancelable) Event.preventDefault();
    let Offset = X - GestureStartX;
    if ((CurrentPageIndex === 0 && Offset > 0) || (CurrentPageIndex === PageList.length - 1 && Offset < 0)) {
        Offset = RubberBand(Offset, Math.max(48, PageWidth() * EdgeLimitRatio));
    }
    const Now = performance.now();
    if (DragLastAt && Now > DragLastAt) DragVelocity = (X - DragLastX) / (Now - DragLastAt);
    DragLastX = X; DragLastAt = Now;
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
    const Edge = GestureAxis === 'x' && ((CurrentPageIndex === 0 && DragOffset > 0) || (CurrentPageIndex === PageList.length - 1 && DragOffset < 0));
    const EdgeOffset = DragOffset, EdgeVelocity = DragVelocity;
    if (Commit && GestureAxis === 'x') SetActivePage(PageList[CommitTargetIndex()]);
    ResetGesture();
    Edge ? BounceBack(EdgeOffset, EdgeVelocity) : RenderPages();
}

const SpringTimers = new WeakMap();

function SettleSpring(Node, Class, Offset, Velocity, Reset) {
    if (Math.abs(Offset) < 2) { Reset(); return; }
    const Ms = BounceMs(Offset, Velocity);
    Node.style.setProperty('--bounce-ms', `${Ms}ms`);
    Node.classList.add(Class);
    Reset();
    clearTimeout(SpringTimers.get(Node));
    SpringTimers.set(Node, setTimeout(() => {
        Node.classList.remove(Class);
        Node.style.removeProperty('--bounce-ms');
    }, Ms + 60));
}

const BounceBack = (Offset, Velocity) => SettleSpring(PagesElement, 'Bounce', Offset, Velocity, RenderPages);

function BounceMs(Offset, Velocity) {
    const Outward = Velocity && Math.sign(Velocity) === Math.sign(Offset) ? Math.min(180, Math.abs(Velocity) * 140) : 0;
    return Math.round(Math.min(700, Math.max(300, 320 + Math.abs(Offset) * 4 + Outward)));
}

const BounceEase = (() => {
    const Samples = 48, Zeta = 0.52, Omega = 26, Span = 0.62;
    const Wd = Omega * Math.sqrt(1 - Zeta * Zeta);
    const Points = Array.from({ length: Samples + 1 }, (_, I) => {
        const t = (I / Samples) * Span;
        return 1 - Math.exp(-Zeta * Omega * t) * (Math.cos(Wd * t) + (Zeta * Omega / Wd) * Math.sin(Wd * t));
    });
    const End = Points[Points.length - 1];
    return `linear(${Points.map(V => (V / End).toFixed(3)).join(', ')})`;
})();
document.documentElement.style.setProperty('--bounce-ease', BounceEase);

const RubberBand = (Raw, Limit) => Math.sign(Raw) * Limit * (1 - 1 / (1 + Math.abs(Raw) / Limit));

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
        if (DropdownOwnsGesture(E.target) || E.touches.length !== 1) return;
        BeginGesture(E.touches[0].screenX, E.touches[0].screenY, 'touch', null);
    }, { passive: true });
    PagesElement.addEventListener('touchmove', E => {
        if (GestureKind === 'touch' && E.touches.length === 1) {
            MoveGesture(E.touches[0].screenX, E.touches[0].screenY, E, null);
        }
    }, { passive: false });
    PagesElement.addEventListener('touchend', E => {
        if (GestureKind === 'touch' && E.touches.length === 0) EndGesture(true, E.currentTarget);
    });
    PagesElement.addEventListener('touchcancel', E => {
        if (GestureKind === 'touch') EndGesture(false, E.currentTarget);
    });
    document.addEventListener('dragstart', E => E.preventDefault());
    document.getElementById('Navigation').addEventListener('click', E => {
        const Button = E.target.closest('.NavigationBar, .NavigationBarActive');
        if (Button?.dataset.page) Navigation(Button.dataset.page);
    });
}

const Environment = [['Brand', 'Brand'], ['Model', 'Model'], ['Android', 'Android'], ['Kernel', 'Kernel'], ['Architecture', 'Architecture']];
const Vendor = [['Vendor', 'Vendor', '[ "$(resetprop ro.product.device)" = "fog" ] && { grep -q "VinNet" /vendor/etc/wifi/WCNSS_qcom_cfg.ini 2>/dev/null && echo Mounted || echo Unmounted; } || echo "Unsupported"']];

let InfoLoaded = false, InfoRetried = false, InfoRequest = null;
const LoadInfo = () => InfoRequest ??= LoadInfoData().finally(() => { InfoRequest = null; });

async function LoadInfoData() {
    let Data = await FetchData();
    for (let Retry = 0; !Data && Retry < 2; Retry++) { await Sleep(1000); Data = await FetchData(); }
    if (Data) InfoLoaded = true;
    requestAnimationFrame(() => { RenderEnvironment(Data); RenderMetadata(Data); });
    ExecFields(Vendor);
}

function RenderEnvironment(Data) {
    for (const [ID, Key] of [...Environment, ['Root', 'Root']]) {
        const Value = Data?.[Key] || '—';
        const Element = GetElement(ID);
        const Next = ID === 'Root' && Value === 'Unknown' ? '—' : Value;
        if (Element && Element.textContent !== Next) Element.textContent = Next;
    }
}

let ProcessValue = null, ProcessStateEl = null, ProcessOverlayEl = null, DaemonChecked = false;

async function EnsureDaemon() {
    if (DaemonChecked) return;
    DaemonChecked = true;
    if (BootStatus && BootStatus !== 'STOPPED') return;
    if (await exec(`sh ${Service} status`).catch(() => '')) return;
    await exec(`sh ${Service} start`).catch(Err => Log('Daemon', `start | ${Err || 'failed'}`));
}

function EnsureProcessOverlay() {
    if (ProcessValue && ProcessStateEl && ProcessOverlayEl) return true;
    ProcessOverlayEl = document.getElementById('ProcessOverlay');
    ProcessStateEl = document.getElementById('ProcessState');
    ProcessValue = document.getElementById('ProcessID');
    return Boolean(ProcessOverlayEl && ProcessStateEl && ProcessValue);
}

function SetText(Element, Text) {
    if (Element.textContent !== Text) Element.textContent = Text;
}

function SetColor(Element, Color) {
    if (Element._color === Color) return;
    Element._color = Color;
    Element.style.color = Color;
}

function SetLabel(Element, Key) {
    if (Element.dataset.i18n !== Key) Element.dataset.i18n = Key;
    SetText(Element, T(Key));
}

function ClearLabel(Element) {
    delete Element.dataset.i18n;
    Element.textContent = '';
}

function TweenValue(Element, From, To, Unit, Next) {
    const Start = performance.now();
    cancelAnimationFrame(Element._tween || 0);
    const Step = Now => {
        const T = Math.min(1, (Now - Start) / 420);
        const Ease = 1 - Math.pow(1 - T, 3);
        SetText(Element, Math.round(From + (To - From) * Ease) + Unit);
        Element._tween = T < 1 ? requestAnimationFrame(Step) : 0;
        if (T >= 1) SetText(Element, Next);
    };
    Element._tween = requestAnimationFrame(Step);
}

function SetProcessPID(PID) {
    if (!EnsureProcessOverlay()) return;
    SetText(ProcessValue, PID || '—');
    const State = PID ? 'on' : 'off';
    if (ProcessOverlayEl.dataset.state !== State) ProcessOverlayEl.dataset.state = State;
    SetLabel(ProcessStateEl, PID ? 'Running' : 'Stopped');
}

let LastMonitor = { Latency: null, Jitter: null, Loss: null };
let LastSampleAt = 0, LastBeatAt = 0, MonitorUnusable = false, MonitorRequest = null, MonitorWarm = false;

function SetMonitorState(Key, State) {
    const Element = GetElement('MonitorState');
    if (!Element) return;
    if (Element.dataset.state !== State) Element.dataset.state = State;
    Element.hidden = !Key;
    if (!Key) { ClearLabel(Element); return; }
    SetLabel(Element, Key);
}

function SetMonitorValue(ID, Value, Color, StatusFn, Unit = ' ms') {
    const Element = GetElement(ID);
    const StateEl = GetElement(`${ID}State`);
    if (!Element) return;
    const Empty = Value == null || Value === '—';
    const Next = Empty ? '—' : Value + Unit;
    const NextColor = Empty ? '' : Color(Value);
    SetColor(Element, NextColor);
    if (StateEl) {
        StateEl.hidden = Empty;
        if (Empty) {
            ClearLabel(StateEl);
            SetColor(StateEl, '');
        } else {
            SetLabel(StateEl, StatusFn(Value));
            SetColor(StateEl, NextColor);
        }
    }
    if (Element.textContent === Next) return;
    const Prev = Number(Element.dataset.value);
    Element.dataset.value = Empty ? '' : String(Value);
    if (!Empty && Number.isFinite(Prev) && Prev !== Value) {
        TweenValue(Element, Prev, Value, Unit, Next);
        return;
    }
    Element.style.opacity = '0.3';
    Element.textContent = Next;
    requestAnimationFrame(() => { Element.style.opacity = '1'; });
}

function ApplyMonitor(Data) {
    if (Data.Latency === LastMonitor.Latency && Data.Jitter === LastMonitor.Jitter && Data.Loss === LastMonitor.Loss) return;
    LastMonitor = { Latency: Data.Latency, Jitter: Data.Jitter, Loss: Data.Loss };
    SetMonitorValue('Latency', Data.Latency, LatencyColor, LatencyStatus);
    SetMonitorValue('Jitter', Data.Jitter, JitterColor, JitterStatus);
    SetMonitorValue('Loss', Data.Loss, LossColor, LossStatus, '%');
}

const FetchMonitor = () => MonitorRequest ??= SampleMonitor().finally(() => { MonitorRequest = null; });

async function SampleMonitor() {
    let Raw = '', Cached = null, PidRaw = '', Fresh = false, ParseError = false;
    const Attempts = MonitorWarm || typeof window.ksu?.exec !== 'function' ? 1 : 5;
    for (let Attempt = 0; Attempt < Attempts; Attempt++) {
        ParseError = false;
        try {
            Raw = await exec(`rm -f ${Core}/.UIHidden; touch ${Core}/Daemon.pid; cat ${Core}/Data.json 2>/dev/null; echo '#PID'; cat ${Core}/Daemon.pid 2>/dev/null; true`, true, 5000);
        } catch (Err) { Log('Monitor', `read | ${Err || 'failed'}`); }
        const Split = Raw.lastIndexOf('#PID');
        const JsonRaw = (Split === -1 ? Raw : Raw.slice(0, Split)).trim();
        PidRaw = Split === -1 ? '' : Raw.slice(Split + 4).trim();
        Cached = null;
        if (JsonRaw) {
            try { Cached = JSON.parse(JsonRaw); } catch (Err) { ParseError = true; Log('Monitor', `${Err || 'parse failed'}`); }
        }
        const Age = Cached?.Timestamp ? Date.now() / 1000 - Cached.Timestamp : null;
        Fresh = Age != null && Age >= 0 && Age <= 30;
        if (Fresh) break;
        await Sleep(200);
    }
    MonitorWarm = true;
    LastSampleAt = LastBeatAt = performance.now();
    SetProcessPID(PidRaw);
    if (Cached?.Latency != null && Fresh) {
        MonitorUnusable = false;
        SetMonitorState('', 'live');
        ApplyMonitor(Cached);
        return;
    }
    if (!MonitorUnusable) {
        MonitorUnusable = true;
        Log('Monitor', ParseError ? 'Data.json invalid' : (Cached ? 'Data.json unusable' : 'Data.json missing'), 'Debug');
    }
    SetMonitorState(ParseError ? 'Read error' : '', ParseError ? 'error' : 'off');
    ApplyMonitor({ Latency: '—', Jitter: '—', Loss: '—' });
}

let LiveTickInterval = null;

function Beat() {
    if (LastBeatAt && performance.now() - LastBeatAt < 3000) return;
    LastBeatAt = performance.now();
    exec(`rm -f ${Core}/.UIHidden; touch ${Core}/Daemon.pid; cat ${Core}/Daemon.pid 2>/dev/null; true`, true, 5000)
        .then(Raw => SetProcessPID(String(Raw || '').trim()))
        .catch(Err => Log('ProcessID', `beat | ${Err || 'failed'}`));
}

function LiveTick() {
    if (CurrentPageID === 'Dashboard') {
        if (!(LastSampleAt && performance.now() - LastSampleAt < 3000)) {
            FetchMonitor().catch(Err => Log('Monitor', `tick | ${Err || 'failed'}`));
        }
    } else {
        Beat();
    }
    if (SelectDirty.size) {
        const IDs = [...SelectDirty];
        SelectDirty.clear();
        for (const ID of IDs) {
            if (PendingApplies.has(ID) || SelectRefreshing.has(ID)) SelectDirty.add(ID);
            else RefreshSelect(ID).catch(Err => Log(`Refresh:${ID}`, `${Err || 're-read failed'}`));
        }
    }
}

const StartLiveTicker = () => { if (!LiveTickInterval) LiveTickInterval = setInterval(LiveTick, 5000); };
const StopLiveTicker = () => { if (LiveTickInterval) { clearInterval(LiveTickInterval); LiveTickInterval = null; } };

const Tweaks = {
    'IP Reach Disconnect': {
        Label: 'Disable IP Reach Disconnect', Icon: 'Monitor,IPReachDisconnect', Category: 'Gaming',
        Description: 'Stops Wi-Fi from dropping out when the network is unstable.',
        CheckCommand: `sh ${Service} check 'IP Reach Disconnect'`, Expect: 'false', ONLabel: 'Disabled', OFFLabel: 'Enabled',
    },
    QDISC: {
        Label: 'Optimize QDISC', Icon: 'QDISC', Category: 'Gaming',
        Description: 'Splits traffic across several paths and prioritizes small packets so large transfers do not hold them back.',
        Type: 'select', HasInterfaces: true,
        Options: {
            pfifo_fast: { Label: 'pfifo_fast' }, fq_codel: { Label: 'fq_codel' }, cake: { Label: 'cake' },
            fq: { Label: 'fq' }, sfq: { Label: 'sfq' }, codel: { Label: 'codel' },
            pie: { Label: 'pie' }, fq_pie: { Label: 'fq_pie' }, hhf: { Label: 'hhf' }, sfb: { Label: 'sfb' },
        },
        ProbeCommand: `sh ${Service} probe-qdisc`,
        CheckCommand: `sh ${Service} check QDISC`,
    },
    'Wi-Fi Force Low Latency Mode': {
        Label: 'Enable Wi-Fi Force Low Latency Mode', Icon: 'Wi-FiForceLowLatencyMode', Category: 'Gaming',
        Description: 'Enables Android built-in low-latency Wi-Fi mode, falling back to hi-perf mode when unsupported.',
        CheckCommand: `sh ${Service} check 'Wi-Fi Force Low Latency Mode'`,
        Expect: ['2', '3'], ONLabel: 'Enabled', OFFLabel: 'Disabled',
    },
    'Network Avoid Bad Wi-Fi & Mobile Data Always ON': {
        Label: 'Disable Network Avoid Bad Wi-Fi & Mobile Data Always ON', Icon: 'NetworkAvoidBadWi-Fi&MobileDataAlwaysON', Category: 'Gaming',
        Description: 'Keeps the phone on Wi-Fi even when the signal drops, and stops background mobile data from disrupting it.',
        CheckCommand: '[ "$(settings get global network_avoid_bad_wifi)" = "0" ] && [ "$(settings get global mobile_data_always_on)" = "0" ] && echo 0 || echo 1',
        Expect: '0', ONLabel: 'Disabled', OFFLabel: 'Enabled',
    },
    'BLE Scan Always Enabled': {
        Label: 'Disable BLE Scan Always Enabled', Icon: 'BLEScanAlwaysEnabled', Category: 'Gaming',
        Description: 'Reduces jitter and ping spikes when gaming on a 2.4 GHz Wi-Fi network.',
        CheckCommand: 'settings get global ble_scan_always_enabled', Expect: '0', ONLabel: 'Disabled', OFFLabel: 'Enabled',
    },
    'Wi-Fi Scan Throttle': {
        Label: 'Enable Wi-Fi Scan Throttle', Icon: 'Wi-FiScanThrottle', Category: 'Gaming',
        Description: 'Limits background Wi-Fi scanning to save battery and keep ping stable.',
        CheckCommand: 'settings get global wifi_scan_throttle_enabled', Expect: '1', ONLabel: 'Enabled', OFFLabel: 'Disabled',
    },
    'Optimize NetDev': {
        Label: 'Optimize NetDev', Icon: 'OptimizeNetworkDevice', Category: 'Multitasking',
        Description: 'Raises the kernel packet budget so networking keeps up during heavy multitasking.',
        Type: 'group', Children: ['NetDev Max Backlog', 'NetDev Budget + Budget Usecs'],
    },
    'NetDev Max Backlog': {
        Label: 'Max Backlog', Parent: 'Optimize NetDev', Type: 'select', Plain: true,
        Options: {
            1000: { Label: '1000' }, 2000: { Label: '2000' }, 4000: { Label: '4000' },
            8000: { Label: '8000' }, 10000: { Label: '10000' },
        },
        CheckCommand: `sh ${Service} check 'NetDev Max Backlog'`,
    },
    'NetDev Budget + Budget Usecs': {
        Label: 'Budget + Budget Usecs', Parent: 'Optimize NetDev', Type: 'select', Plain: true,
        Options: {
            '300+2000': { Label: '300 + 2000' }, '600+4000': { Label: '600 + 4000' }, '1200+8000': { Label: '1200 + 8000' },
        },
        CheckCommand: `sh ${Service} check 'NetDev Budget + Budget Usecs'`,
    },
    'TCP Slow Start After Idle': {
        Label: 'Disable TCP Slow Start After Idle', Icon: 'TCPSlowStartAfterIdle', Category: 'Multitasking',
        Description: 'Stops TCP from resetting after idle, so speed recovers right away.',
        CheckCommand: `sh ${Service} check 'TCP Slow Start After Idle'`, Expect: '0', ONLabel: 'Disabled', OFFLabel: 'Enabled',
    },
    'TCP Congestion Control': {
        Label: 'Change TCP Congestion Control', Icon: 'TCPCongestionControl', Category: 'Multitasking',
        Description: 'Selects the kernel algorithm that controls TCP send rate and responds to packet loss or delay.',
        Type: 'select',
        Options: {
            bbr: { Label: 'bbr' }, bbr3: { Label: 'bbr3' }, westwood: { Label: 'westwood' }, cubic: { Label: 'cubic' },
            bbr2: { Label: 'bbr2' }, illinois: { Label: 'illinois' }, veno: { Label: 'veno' }, bbrplus: { Label: 'bbrplus' },
        },
        ProbeCommand: `sh ${Service} probe-tcp-cc`,
        CheckCommand: `sh ${Service} check 'TCP Congestion Control'`,
    },
    'TCP Thin Linear Timeouts': {
        Label: 'Enable TCP Thin Linear Timeouts', Icon: 'TCPThinLinearTimeouts', Category: 'Multitasking',
        Description: 'Retries lost packets linearly on thin streams instead of doubling the wait time.',
        CheckCommand: `sh ${Service} check 'TCP Thin Linear Timeouts'`, Expect: '1', ONLabel: 'Enabled', OFFLabel: 'Disabled',
    },
};

let TweakQueue = Promise.resolve(), CurrentUnsupported = new Set(), BootStatus = null;
const Preferences = new Map(), BootLiveState = new Map(), BootSettings = new Map();
const RuntimeState = { profile: '', package: '', applied: '' };
const SelectDevMaps = new Map(), SelectIfaces = new Map(), SelectChoices = new Map();
const SelectDefaults = new Map();
const SelectDirty = new Set(), SelectRefreshing = new Set(), PendingApplies = new Set();

function ClassifyInterface(Name) {
    if (Name.startsWith('wlan')) return { Label: Name, Icon: 'wifi' };
    if (/^(rmnet|ccmni|pdp|ppp|wwan|v4-rmnet|v6-rmnet|clat)/.test(Name)) return { Label: Name, Icon: 'cellular' };
    if (Name.startsWith('eth') || Name.startsWith('en')) return { Label: Name, Icon: 'ethernet' };
    return { Label: Name, Icon: 'network' };
}

const InterfaceIcons = {
    wifi: 'M12 4C7.31 4 3.07 5.9 0 8.98L12 21 24 8.98C20.93 5.9 16.69 4 12 4z',
    cellular: 'M2 22h20V2z',
    ethernet: 'M3 8h18v8H3zm3 2v4h2v-4zm4 0v4h2v-4zm4 0v4h2v-4z',
    all: 'M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z',
    network: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2z',
};

function RenderInterfaceChip(Target, Name, IconName) {
    const Chip = document.createElement('button');
    Chip.type = 'button';
    Chip.className = 'TweakChip' + (Target === 'all' ? ' TweakChipActive' : '');
    Chip.dataset.target = Target;
    Chip.innerHTML = `<svg viewBox="0 0 24 24"><path d="${InterfaceIcons[IconName] || InterfaceIcons.network}"/></svg>`;
    const Label = document.createElement('span');
    Label.textContent = Name;
    Chip.appendChild(Label);
    return Chip;
}

const SelectProbes = new Map();
async function ProbeSelect(ID, Tweak) {
    const Keys = Object.keys(Tweak.Options);
    try {
        if (!SelectProbes.has(ID)) {
            SelectProbes.set(ID, await CheckExec(Tweak.ProbeCommand));
        }
        const Accepted = new Set(String(SelectProbes.get(ID) || '').split(/\s+/).filter(Boolean));
        return Accepted.size ? Keys.filter(K => Accepted.has(K)) : [];
    } catch (Err) {
        Log('Probe', `${Tweak.Label || 'select'} | ${Err || 'failed'}`);
        return [];
    }
}

const OptionLabel = (Tweak, Value) => Value === 'custom'
    ? T('Custom')
    : (Tweak.Options[Value]?.Label ?? (Value.includes('+') ? Value.replace('+', ' + ') : Value));

function BaselineTargetInfo(ID, Tweak, Target = 'all') {
    const Default = SelectDefaults.get(ID);
    if (Default == null) return null;
    if (typeof Default === 'string') return { value: Default, label: OptionLabel(Tweak, Default) };
    if (Target !== 'all') {
        const Value = Default[Target];
        return Value ? { value: Value, label: OptionLabel(Tweak, Value) } : null;
    }
    const Unique = [...new Set(Object.values(Default).filter(Boolean))];
    if (!Unique.length) return null;
    if (Unique.length === 1) return { value: Unique[0], label: OptionLabel(Tweak, Unique[0]) };
    return { value: 'custom', label: Unique.map(V => OptionLabel(Tweak, V)).join(', ') };
}

function HasSavedPref(ID, Target = 'all') {
    if (Target === 'all') return Preferences.has(ID) || [...Preferences.keys()].some(K => K.startsWith(ID + ':'));
    return Preferences.has(`${ID}:${Target}`) || Preferences.has(ID);
}

function IsTargetOverridden(ID, Target, Current) {
    if (HasSavedPref(ID, Target)) return true;
    const Default = SelectDefaults.get(ID);
    if (Default == null) return false;
    if (typeof Default === 'object') {
        const DevMap = SelectDevMaps.get(ID) || {};
        if (Target === 'all') {
            return Object.keys(Default).some(Iface => DevMap[Iface] && DevMap[Iface] !== '—' && DevMap[Iface] !== Default[Iface]);
        }
        return Boolean(Current && Current !== '—' && Default[Target] && Current !== Default[Target]);
    }
    return Boolean(Current && Current !== '—' && Current !== Default);
}

function UpdateSelectDisplay(Select, Tweak, Value) {
    Select.dataset.current = Value;
    Select.querySelector('.TweakSelectValue').textContent = OptionLabel(Tweak, Value);
    for (const Item of Select.querySelectorAll('.TweakSelectItem:not(.TweakSelectReset)')) {
        Item.classList.toggle('TweakSelectCurrent', Item.dataset.value === Value);
    }
    const Visible = SyncSelectMenu(Select);
    Select.classList.toggle('TweakSelectStatic', Visible === 0);
    SyncCardActive(Select.closest('.Card'));
}

function SyncCardActive(Card) {
    if (!Card) return;
    const Active = [...Card.querySelectorAll('.TweakSelect')].some(Select => {
        const ID = Select.dataset.tweakId;
        const Default = SelectDefaults.get(ID);
        if (Default == null) return false;
        const Current = Select.dataset.current;
        if (typeof Default === 'object') {
            const DevMap = SelectDevMaps.get(ID) || {};
            const Target = Select.dataset.target || 'all';
            if (Target === 'all') {
                return Object.keys(Default).some(Iface => DevMap[Iface] && DevMap[Iface] !== '—' && DevMap[Iface] !== Default[Iface]);
            }
            return Boolean(Current && Current !== '—' && Default[Target] && Current !== Default[Target]);
        }
        return Boolean(Current && Current !== '—' && Current !== Default);
    });
    Card.classList.toggle('TweakActive', Active);
}

function CloseSelectMenus() {
    for (const Select of document.querySelectorAll('.TweakSelect.TweakSelectOpen')) {
        Select.classList.remove('TweakSelectOpen');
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
    const Menu = Select.querySelector('.TweakSelectMenu');
    const ID = Select.dataset.tweakId;
    const Tweak = ID ? Tweaks[ID] : null;
    const Current = Select.dataset.current;
    const Target = Select.dataset.target || 'all';
    const Info = Tweak ? BaselineTargetInfo(ID, Tweak, Target) : null;
    const RegularItems = [...Menu.querySelectorAll('.TweakSelectItem:not(.TweakSelectReset)')];
    const HasRegularMatch = Boolean(Info && Info.value !== 'custom' && RegularItems.some(Item => Item.dataset.value === Info.value));

    let ResetItem = Menu.querySelector('.TweakSelectReset');
    const ShowReset = Boolean(Tweak && Info && !HasRegularMatch && IsTargetOverridden(ID, Target, Current));
    if (ShowReset) {
        if (!ResetItem) {
            ResetItem = CreateSelectItem('__default__', Info.label);
            ResetItem.classList.add('TweakSelectReset');
            ResetItem.dataset.reset = '1';
            Menu.prepend(ResetItem);
        } else {
            ResetItem.querySelector('span').textContent = Info.label;
        }
        ResetItem.hidden = false;
    } else if (ResetItem) {
        ResetItem.hidden = true;
    }

    let Visible = ShowReset ? 1 : 0;
    for (const Item of RegularItems) {
        Item.hidden = Item.dataset.value === Current;
        if (!Item.hidden) Visible++;
    }
    return Visible;
}

function ComputeAll(ID, DevMap) {
    const Ifaces = SelectIfaces.get(ID);
    const Names = (Ifaces?.length ? Ifaces : Object.keys(DevMap).filter(Key => Key !== 'all')).filter(Name => DevMap[Name]);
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
    if (SelectRefreshing.has(ID) || PendingApplies.has(ID)) return;
    SelectRefreshing.add(ID);
    try {
        const Tweak = Tweaks[ID];
        const LiveMap = !Tweak.HasInterfaces
            ? { all: (await exec(Tweak.CheckCommand)).trim() }
            : ParseSelectOutput(ID, await exec(Tweak.CheckCommand));
        const DevMap = MergeSelectPrefs(ID, Tweak, LiveMap);
        SelectDevMaps.set(ID, DevMap);
        const Element = document.getElementById('Tweak-' + ID);
        if (Element) UpdateSelectDisplay(Element, Tweak, DevMap[Element.dataset.target || 'all'] || '—');
    } finally {
        SelectRefreshing.delete(ID);
    }
}

function CreateWarn(ID) {
    if (!CurrentUnsupported.has(ID)) return null;
    const Warn = document.createElement('div');
    Warn.className = 'TweakWarn TweakUnsupported';
    Warn.dataset.tweak = ID;
    Warn.dataset.i18n = 'Unsupported';
    Warn.textContent = T('Unsupported');
    return Warn;
}

function RefreshWarnings() {
    for (const Warn of document.querySelectorAll('.TweakWarn')) {
        Warn.hidden = !CurrentUnsupported.has(Warn.dataset.tweak);
    }
}

async function CheckExec(Cmd) {
    try { return await exec(Cmd, false, 6000); }
    catch { return exec(Cmd, false, 6000); }
}

async function LoadDeviceDefaults() {
    SelectDefaults.clear();
    try {
        const Raw = await exec(`cat ${Core}/Baseline.state 2>/dev/null`, true, 5000);
        for (const Line of String(Raw || '').split('\n')) {
            const Parts = Line.split('|');
            if (Parts.length >= 3 && Parts[1] === 'V' && Parts[2]) SelectDefaults.set(Parts[0], Parts[2].trim());
            else if (Parts.length >= 3 && Parts[1] === 'Q' && Parts[2]) {
                const MapObj = {};
                for (const Entry of Parts[2].split(',')) {
                    const At = Entry.indexOf('=');
                    if (At <= 0) continue;
                    const Iface = Entry.slice(0, At).trim(), Disc = Entry.slice(At + 1).trim();
                    if (Iface && Disc) MapObj[Iface] = Disc;
                }
                if (Object.keys(MapObj).length) SelectDefaults.set(Parts[0], MapObj);
            }
        }
    } catch (Err) { Log('Defaults', `baseline | ${Err || 'failed'}`); }
}

async function CheckTweaks() {
    const LiveState = new Map(), Unsupported = new Set(), SelectOptions = new Map();
    await LoadDeviceDefaults();
    await Promise.all(Object.entries(Tweaks).map(async ([ID, Tweak]) => {
        if (!Tweak.CheckCommand) return;
        const Cmd = Tweak.CheckCommand;
        try {
            const Out = BootLiveState.has(ID) ? BootLiveState.get(ID) : await CheckExec(Cmd);
            if (!Out) { Unsupported.add(ID); Log(`Check:${ID}`, `no output | cmd=${Cmd}`); return; }
            const Text = String(Out).trim();
            LiveState.set(ID, Tweak.Type === 'select'
                ? (!Tweak.HasInterfaces ? { all: Text } : ParseSelectOutput(ID, Out))
                : [].concat(Tweak.Expect).some(E => Text.split(/\s+/).includes(E)));
            if (Tweak.Type === 'select' && !SelectDefaults.has(ID)) {
                const Live = LiveState.get(ID);
                if (Tweak.HasInterfaces && Live && typeof Live === 'object') {
                    const MapObj = {};
                    for (const [K, V] of Object.entries(Live)) {
                        if (K !== 'all' && V) MapObj[K] = V;
                    }
                    if (Object.keys(MapObj).length) SelectDefaults.set(ID, MapObj);
                } else if (Live?.all) {
                    SelectDefaults.set(ID, Live.all);
                }
            }
        } catch (Err) {
            Unsupported.add(ID);
            Log(`Check:${ID}`, `cmd=${Cmd} | ${Err || 'unknown error'}`);
            return;
        }
        if (Tweak.Type === 'select') {
            if (Tweak.Plain) return;
            try {
                const Choices = await ProbeSelect(ID, Tweak);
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
        try { await exec(Tweak.SupportCommand); }
        catch (Err) { Unsupported.add(ID); Log(`Support:${ID}`, `cmd=${Tweak.SupportCommand} | ${Err || 'unsupported on this device'}`); }
    }));
    return { LiveState, Unsupported, SelectOptions };
}

function MergeSelectPrefs(ID, Tweak, LiveMap) {
    const MapObj = { ...(LiveMap || {}) };
    const Stored = Preferences.get(ID);
    if (!Tweak.HasInterfaces) {
        if (typeof Stored === 'string' && Stored) MapObj.all = Stored;
        return MapObj;
    }
    let Found = false;
    if (typeof Stored === 'string' && Stored) {
        for (const Key of Object.keys(MapObj)) if (Key !== 'all') MapObj[Key] = Stored;
        Found = true;
    }
    for (const [Key, Value] of Preferences) {
        if (!Key.startsWith(ID + ':') || typeof Value !== 'string' || !Value) continue;
        const Dev = Key.slice(ID.length + 1);
        if (!Dev) continue;
        MapObj[Dev] = Value;
        Found = true;
    }
    if (Found) {
        const Computed = ComputeAll(ID, MapObj);
        MapObj.all = Computed || (typeof Stored === 'string' && Stored ? Stored : MapObj.all || '');
    }
    return MapObj;
}

function RecordSelectPreference(ID, Tweak, Value, Target) {
    if (Tweak.HasInterfaces && Target !== 'all') { Preferences.set(`${ID}:${Target}`, Value); return; }
    for (const Key of [...Preferences.keys()]) if (Key.startsWith(ID + ':')) Preferences.delete(Key);
    Preferences.set(ID, Value);
}

function MergeDisplayState(LiveState) {
    const Display = new Map();
    for (const [ID, Tweak] of Object.entries(Tweaks)) {
        if (Tweak.Type !== 'select') continue;
        const Live = LiveState.get(ID);
        Display.set(ID, MergeSelectPrefs(ID, Tweak, Live && typeof Live === 'object' ? Live : {}));
    }
    for (const [ID, Value] of LiveState) {
        if (Tweaks[ID]?.Type === 'select') continue;
        Display.set(ID, Value);
    }
    for (const [ID, Value] of Preferences) {
        const Tweak = Tweaks[ID];
        if (!Tweak || Tweak.Type === 'select' || Tweak.Type === 'group' || typeof Value !== 'string') continue;
        if (Value === 'ON' || Value === 'OFF') Display.set(ID, Value === 'ON');
    }
    return Display;
}

function CreateSelectItem(Key, Label) {
    const Item = document.createElement('button');
    Item.type = 'button';
    Item.className = 'TweakSelectItem';
    Item.dataset.value = Key;
    Item.innerHTML = '<span></span><svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';
    Item.querySelector('span').textContent = Label;
    return Item;
}

function SetSelectDisabled(Select, Disabled) {
    if (!Select) return;
    Select.classList.toggle('TweakSelectDisabled', Disabled);
    Select.querySelector('.TweakSelectField').disabled = Disabled;
}
const SetSelectLocked = SetSelectDisabled;

function FillTweakSelect(Select, ID, Tweak, Value, Unsupported, Keys) {
    Select.id = 'Tweak-' + ID;
    Select.dataset.tweakId = ID;
    Select.dataset.target = 'all';
    Select.querySelector('.TweakSelectMenu').replaceChildren(...Keys.map(Key => CreateSelectItem(Key, Tweak.Options[Key].Label)));
    SelectChoices.set(ID, Keys);
    UpdateSelectDisplay(Select, Tweak, Value);
    SetSelectLocked(Select, Unsupported || PendingApplies.has(ID));
    return Select;
}

function CreateTweakSelect(ID, Tweak, Value, Unsupported, Keys) {
    const Template = document.getElementById('TweakCardTemplate');
    const Select = Template.content.querySelector('.TweakSelect').cloneNode(true);
    Select.hidden = false;
    return FillTweakSelect(Select, ID, Tweak, Value, Unsupported, Keys);
}

function RenderTweakCards(State) {
    const Container = document.getElementById('PageTweaks');
    const Template = document.getElementById('TweakCardTemplate');
    const { LiveState, Unsupported, SelectOptions } = State;
    CurrentUnsupported = Unsupported;
    const DisplayState = MergeDisplayState(LiveState);
    const ReadDevMap = ID => (DisplayState.get(ID) && typeof DisplayState.get(ID) === 'object') ? DisplayState.get(ID) : {};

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
        const CardRoot = Card.querySelector('.Card');
        if (CardRoot) CardRoot.dataset.tweakId = ID;
        Card.querySelector('.TweakIcon use').setAttribute('href', '#' + Tweak.Icon);
        const Name = Card.querySelector('.TweakName'), Description = Card.querySelector('.TweakDescription');
        Name.dataset.i18n = Tweak.Label || ID;
        Name.textContent = T(Tweak.Label || ID);
        Description.dataset.i18n = Tweak.Description;
        Description.textContent = T(Tweak.Description);
        const Warn = CreateWarn(ID);
        if (Warn) Card.querySelector('.TweakBody').appendChild(Warn);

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
                const DevMap = ReadDevMap(ChildID);
                SelectDevMaps.set(ChildID, DevMap);
                Row.appendChild(CreateTweakSelect(ChildID, Child, DevMap.all || '—', Unsupported.has(ChildID), SelectOptions.get(ChildID) || Object.keys(Child.Options)));
                const ChildWarn = CreateWarn(ChildID);
                if (ChildWarn) Row.appendChild(ChildWarn);
                Group.appendChild(Row);
            }
            Card.querySelector('.TweakBody').appendChild(Group);
            Container.appendChild(Card);
            continue;
        }

        const Input = Card.querySelector('input');
        if (Tweak.Type === 'select') {
            Input.closest('.Switch').style.display = 'none';
            const Select = Card.querySelector('.TweakSelect');
            Select.hidden = false;
            const DevMap = ReadDevMap(ID);
            SelectDevMaps.set(ID, DevMap);
            if (Tweak.HasInterfaces) {
                const ChipsContainer = Card.querySelector('.TweakChips');
                const Ifaces = SelectIfaces.get(ID) || [];
                if (ChipsContainer && Ifaces.length > 0) {
                    ChipsContainer.hidden = false;
                    ChipsContainer.replaceChildren(
                        RenderInterfaceChip('all', T('All'), 'all'),
                        ...Ifaces.map(Dev => { const Info = ClassifyInterface(Dev); return RenderInterfaceChip(Dev, Info.Label, Info.Icon); })
                    );
                }
            }
            FillTweakSelect(Select, ID, Tweak, DevMap.all || '—', Unsupported.has(ID), SelectOptions.get(ID) || Object.keys(Tweak.Options));
            Container.appendChild(Card);
            continue;
        }

        Input.id = 'Tweak-' + ID;
        Input.setAttribute('aria-label', Tweak.Label || ID);
        const Known = DisplayState.has(ID), Stored = DisplayState.get(ID);
        Input.checked = Known ? (Stored === true || Stored === 'ON') : false;
        Input.indeterminate = !Known;
        Input.disabled = Unsupported.has(ID);
        Input.dataset.tweakId = ID;
        Container.appendChild(Card);
    }
    for (const Select of Container.querySelectorAll('.TweakSelect')) SyncCardActive(Select.closest('.Card'));
}

let TweaksRendered = false, TweaksLoading = null;
function RenderTweaks() {
    if (TweaksRendered) return Promise.resolve();
    return TweaksLoading ??= (async () => {
        const State = await CheckTweaks();
        if (TweaksRendered) return;
        RenderTweakCards(State);
        TweaksRendered = true;
    })().finally(() => { TweaksLoading = null; });
}

async function ApplyTweak(ID, Payload, Target = 'all') {
    const Tweak = Tweaks[ID];
    if (!Tweak) return;
    if (CurrentUnsupported.has(ID)) { Toast(T('Unsupported')); return; }
    const Element = document.getElementById('Tweak-' + ID);
    if (!Element) return;
    const IsSelect = Tweak.Type === 'select';
    const Control = IsSelect ? Element.querySelector('.TweakSelectField') : Element;
    if (!Control || PendingApplies.has(ID)) return;
    Control.disabled = true;
    PendingApplies.add(ID);

    const Value = IsSelect ? Payload : (Payload ? 'ON' : 'OFF');
    const PerInterface = IsSelect && Tweak.HasInterfaces && Target !== 'all';
    const PreviousPreferences = new Map([...Preferences].filter(([Key]) => Key === ID || Key.startsWith(ID + ':')));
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

    const Command = Tweak.ONCommand
        ? (Payload ? Tweak.ONCommand : Tweak.OFFCommand)
        : PerInterface
            ? `sh ${Service} apply '${ID}' '${Value}' '${Target}'`
            : `sh ${Service} save '${ID}' '${Value}' '${Target}'`;

    if (!Tweak.ONCommand) {
        IsSelect ? RecordSelectPreference(ID, Tweak, Value, Target) : Preferences.set(ID, Value);
    }
    BootLiveState.delete(ID);
    if (Tweak.ONCommand) Log('Apply', `${ID} : ${Payload ? 'ON' : 'OFF'}`, 'Info');
    const Scope = IsSelect && Tweak.HasInterfaces ? ` (${Target === 'all' ? T('All') : Target})` : '';
    Toast(`${T(Tweak.Label || ID)}${Scope} > ${IsSelect ? Tweak.Options[Payload].Label : T(Payload ? Tweak.ONLabel : Tweak.OFFLabel)}`);

    TweakQueue = TweakQueue.then(async () => {
        try {
            const Out = await runShell(Command);
            if (Out.split('\n').some(Line => Line.startsWith('FAIL'))) throw new Error(Out);
            if (Out.split('\n').includes('SAVE_FAILED')) Toast(T('Applied, but unable to save state'));
            if (IsSelect) SelectDirty.add(ID);
        } catch (Err) {
            Log('TweakFail', `${ID}${IsSelect ? ` value=${Payload} target=${Target}` : ` state=${Payload ? 'ON' : 'OFF'}`} | ${Err || 'unknown error'}`);
            if (IsSelect) {
                SelectDirty.add(ID);
                if (PrevDevMap) {
                    SelectDevMaps.set(ID, PrevDevMap);
                    UpdateSelectDisplay(Element, Tweak, PrevDevMap[Target] || PrevDevMap.all || '—');
                }
            } else {
                Element.checked = !Payload;
            }
            for (const Key of [...Preferences.keys()]) if (Key === ID || Key.startsWith(ID + ':')) Preferences.delete(Key);
            for (const [Key, Stored] of PreviousPreferences) Preferences.set(Key, Stored);
            Toast(T('Unable to apply tweak'));
        } finally {
            PendingApplies.delete(ID);
            Control.disabled = CurrentUnsupported.has(ID);
        }
    }).catch(Err => Log('TweakQueue', `${ID} | ${Err || 'apply chain failed'}`));
}

async function ResetTweak(ID, Target = 'all', Info = null) {
    const Tweak = Tweaks[ID];
    if (!Tweak) return;
    if (CurrentUnsupported.has(ID)) { Toast(T('Unsupported')); return; }
    const Element = document.getElementById('Tweak-' + ID);
    const Control = Element?.querySelector('.TweakSelectField');
    if (!Element || !Control || PendingApplies.has(ID)) return;
    const Default = SelectDefaults.get(ID);
    if (Default == null) return;

    Control.disabled = true;
    PendingApplies.add(ID);
    const PreviousPreferences = new Map([...Preferences].filter(([Key]) => Key === ID || Key.startsWith(ID + ':')));
    const DevMap = SelectDevMaps.get(ID) || {};
    const PrevDevMap = { ...DevMap };
    const Label = Info?.label ?? BaselineTargetInfo(ID, Tweak, Target)?.label ?? '—';

    if (Tweak.HasInterfaces && Target !== 'all') {
        const Global = Preferences.get(ID);
        if (typeof Global === 'string' && Global) {
            Preferences.delete(ID);
            const Ifaces = SelectIfaces.get(ID) || Object.keys(DevMap).filter(K => K !== 'all');
            for (const Dev of Ifaces) if (Dev !== Target) Preferences.set(`${ID}:${Dev}`, Global);
        }
        Preferences.delete(`${ID}:${Target}`);
        if (typeof Default === 'object' && Default[Target]) DevMap[Target] = Default[Target];
        DevMap.all = ComputeAll(ID, DevMap);
    } else {
        for (const Key of [...Preferences.keys()]) if (Key === ID || Key.startsWith(ID + ':')) Preferences.delete(Key);
        if (typeof Default === 'object') {
            for (const [Dev, Disc] of Object.entries(Default)) DevMap[Dev] = Disc;
            DevMap.all = ComputeAll(ID, DevMap);
        } else {
            DevMap.all = Default;
        }
    }
    SelectDevMaps.set(ID, DevMap);
    UpdateSelectDisplay(Element, Tweak, DevMap[Target] || '—');
    const Scope = Tweak.HasInterfaces ? ` (${Target === 'all' ? T('All') : Target})` : '';
    Toast(`${T(Tweak.Label || ID)}${Scope} > ${Label}`);

    TweakQueue = TweakQueue.then(async () => {
        let ResetOK = false;
        try {
            const Out = await runShell(`sh ${Service} reset '${ID}' '${Target}'`);
            if (Out.split('\n').some(Line => Line.startsWith('FAIL'))) throw new Error(Out);
            ResetOK = true;
        } catch (Err) {
            Log('TweakResetFail', `${ID} target=${Target} | ${Err || 'unknown error'}`);
            SelectDirty.add(ID);
            SelectDevMaps.set(ID, PrevDevMap);
            for (const Key of [...Preferences.keys()]) if (Key === ID || Key.startsWith(ID + ':')) Preferences.delete(Key);
            for (const [Key, Stored] of PreviousPreferences) Preferences.set(Key, Stored);
            UpdateSelectDisplay(Element, Tweak, PrevDevMap[Target] || PrevDevMap.all || '—');
            Toast(T('Unable to reset tweak'));
        } finally {
            PendingApplies.delete(ID);
            Control.disabled = CurrentUnsupported.has(ID);
            if (ResetOK) RefreshSelect(ID).catch(Err => { SelectDirty.add(ID); Log(`Refresh:${ID}`, `${Err || 're-read failed'}`); });
        }
    }).catch(Err => Log('TweakQueue', `${ID} | ${Err || 'reset chain failed'}`));
}

async function MeasureUplink() {
    const Bytes = 2000000, Payload = new Uint8Array(Bytes);
    let Total = 0, Count = 0;
    for (let I = 0; I < 2; I++) {
        const Start = performance.now();
        const Resp = await fetch('https://speed.cloudflare.com/__up', {
            method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Payload,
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

function UpdateSettingSelect(ID, Value, Label = Value) {
    const Select = document.getElementById(ID);
    if (!Select) return;
    Select.dataset.current = Value;
    Select.querySelector('.TweakSelectValue').textContent = Label;
    for (const Item of Select.querySelectorAll('.TweakSelectItem')) {
        Item.classList.toggle('TweakSelectCurrent', Item.dataset.value === Value);
    }
    SyncSelectMenu(Select);
}

const UpdateLogLevelDisplay = Level => UpdateSettingSelect('SettingLogLevel', Level);
const UpdateLogBufferDisplay = Size => UpdateSettingSelect('SettingLogBuffer', Size);
const UpdateThemeDisplay = Name => UpdateSettingSelect('SettingTheme', Name);
const UpdateLanguageDisplay = Name => UpdateSettingSelect('SettingLanguage', Name, LanguageLabel(Name));

async function RunSettingChange(SelectID, Tag, Value, Apply, Revert, Done) {
    const Field = document.querySelector(`#${SelectID} .TweakSelectField`);
    Field.disabled = true;
    try {
        await Apply();
    } catch (Err) {
        Log(Tag, `${Value} | ${Err || 'save failed'}`);
        if (Revert) Revert();
        Toast(T('Unable to save setting'));
    } finally {
        Done ? Done() : (Field.disabled = false);
        Field.focus();
    }
}

async function ApplyLogLevel(Level) {
    const Previous = LogLevel;
    LogLevel = Level;
    UpdateLogLevelDisplay(Level);
    SyncLogBufferState();
    await RunSettingChange('SettingLogLevel', 'LogLevel', Level,
        async () => {
            await exec(`sh ${Service} log_level ${Level}`);
            Toast(`${T('Log Level')} > ${Level}`);
        },
        () => {
            LogLevel = Previous;
            UpdateLogLevelDisplay(Previous);
            SyncLogBufferState();
        });
}

function SyncLogBufferState() {
    const Btn = document.getElementById('BtnExportLog'), Off = LogLevel === 'Off';
    SetSelectDisabled(document.getElementById('SettingLogBuffer'), Off);
    if (Btn) { Btn.classList.toggle('TweakSelectDisabled', Off); Btn.disabled = Off; }
}

const Themes = ['Material', 'MiuiX'];
let Theme = 'Material';
try {
    const Cached = localStorage.getItem('VinNet_Theme');
    if (Cached && Themes.includes(Cached)) Theme = Cached;
} catch { }

const ApplyTheme = Name => { document.documentElement.dataset.theme = Name; };

async function ApplyThemeSetting(Name) {
    const Previous = Theme;
    Theme = Name;
    ApplyTheme(Name);
    UpdateThemeDisplay(Name);
    await RunSettingChange('SettingTheme', 'Theme', Name,
        async () => {
            await exec(`sh ${Service} theme ${Name}`);
            try { localStorage.setItem('VinNet_Theme', Name); } catch { }
            Toast(`${T('Theme')} > ${Name}`);
        },
        () => {
            Theme = Previous;
            ApplyTheme(Previous);
            UpdateThemeDisplay(Previous);
        });
}

function FillSelectMenu(Select, Values, Label = Value => Value) {
    const Menu = Select?.querySelector('.TweakSelectMenu');
    if (Menu) Menu.replaceChildren(...Values.map(Value => CreateSelectItem(Value, Label(Value))));
}

function RenderSettingOptions() {
    FillSelectMenu(document.getElementById('SettingTheme'), Themes);
    FillSelectMenu(document.getElementById('SettingLanguage'), LanguageNames, LanguageLabel);
    FillSelectMenu(document.getElementById('SettingLogLevel'), LogLevels);
    FillSelectMenu(document.getElementById('SettingLogBuffer'), LogBufferSizes);
}

function RelocalizeTweakSelects() {
    for (const Select of document.querySelectorAll('#PageTweaks .TweakSelect')) {
        const Tweak = Tweaks[Select.dataset.tweakId];
        if (Tweak) UpdateSelectDisplay(Select, Tweak, Select.dataset.current);
    }
}

async function ApplyLanguageSetting(Name) {
    await RunSettingChange('SettingLanguage', 'Language', Name,
        async () => {
            if (!await LoadStrings(Name)) throw new Error(`strings unavailable | ${Name}`);
            await exec(`sh ${Service} language ${Name}`);
            SetLanguage(Name);
            try { localStorage.setItem('VinNet_Language', Name); } catch { }
            ApplyStaticText();
            UpdateLanguageDisplay(Name);
            UpdateHeader(Page[CurrentPageID]);
            RefreshWarnings();
            RelocalizeTweakSelects();
            RelocalizeAppRows();
            Toast(`${T('Language')} > ${LanguageLabel(Name)}`);
        });
}

async function LoadLanguage() {
    let Saved = BootSettings.has('language') ? BootSettings.get('language') : null;
    if (Saved === null) {
        try { Saved = await exec(`sh ${Service} language`); } catch (Err) { Log('Language', `read | ${Err || 'failed'}`); }
    }
    if (Saved === 'Indonesia') Saved = 'Indonesian';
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
    const Previous = LogBuffer;
    LogBuffer = Size;
    UpdateLogBufferDisplay(Size);
    await RunSettingChange('SettingLogBuffer', 'LogBuffer', Size,
        async () => {
            await exec(`sh ${Service} log_buffer ${Size}`);
            Toast(`${T('Log Buffer')} > ${Size}`);
        },
        () => {
            LogBuffer = Previous;
            UpdateLogBufferDisplay(Previous);
        },
        SyncLogBufferState);
}

let DisableToast = false;
async function ApplyDisableToast(Disabled) {
    const Input = document.getElementById('SettingDisableToast');
    const Previous = DisableToast;
    DisableToast = Boolean(Disabled);
    if (Input) Input.disabled = true;
    try {
        await exec(`sh ${Service} disable_toast ${DisableToast ? '1' : '0'}`);
        Toast(`${T('Disable Toast')} > ${T(DisableToast ? 'Enabled' : 'Disabled')}`);
    } catch (Err) {
        DisableToast = Previous;
        if (Input) Input.checked = Previous;
        Log('DisableToast', `${Disabled ? '1' : '0'} | ${Err || 'save failed'}`);
        Toast(T('Unable to save setting'));
    } finally {
        if (Input) Input.disabled = false;
    }
}

const SettingHandlers = {
    SettingLogLevel: ApplyLogLevel,
    SettingLogBuffer: ApplyLogBuffer,
    SettingTheme: ApplyThemeSetting,
    SettingLanguage: ApplyLanguageSetting,
};

let ExportingLog = false;
async function ExportLog() {
    if (ExportingLog) return;
    ExportingLog = true;
    try {
        if (LogLevel === 'Off') { Toast(T('No Log to Export')); return; }
        await exec(`sh ${Service} export_log`);
    } catch (Err) {
        if (Err === 'EMPTY' || Err?.includes('EMPTY')) Toast(T('No Log to Export'));
        else { Toast(T('Failed to Export Log')); Log('ExportLog', `${Err?.message || Err || 'failed'}`); }
    } finally {
        ExportingLog = false;
    }
}

async function LoadTheme() {
    if (typeof window.ksu?.exec !== 'function') { ApplyTheme(Theme); return; }
    try {
        const Saved = BootSettings.has('theme') ? BootSettings.get('theme') : await exec(`sh ${Service} theme`);
        Theme = Themes.includes(Saved) ? Saved : 'Material';
        try { localStorage.setItem('VinNet_Theme', Theme); } catch { }
    } catch (Err) {
        Theme = 'Material';
        Log('Theme', `read | ${Err || 'failed'}`);
    }
    ApplyTheme(Theme);
    UpdateThemeDisplay(Theme);
}

async function LoadSettings() {
    const ExportBtn = document.getElementById('BtnExportLog');
    const ToastInput = document.getElementById('SettingDisableToast');
    if (typeof window.ksu?.exec !== 'function') {
        for (const ID of ['SettingLogLevel', 'SettingLogBuffer', 'SettingTheme', 'SettingLanguage']) {
            const Select = document.getElementById(ID);
            if (!Select) continue;
            SetSelectDisabled(Select, true);
            Select.dataset.current = '—';
            Select.querySelector('.TweakSelectValue').textContent = '—';
        }
        if (ToastInput) { ToastInput.checked = false; ToastInput.disabled = true; }
        if (ExportBtn) {
            ExportBtn.classList.add('TweakSelectDisabled');
            ExportBtn.disabled = true;
            ExportBtn.innerHTML = '<span>—</span>';
        }
        DisableToast = false;
        LogLevel = 'Off';
        LogQueue = [];
        return;
    }
    if (ExportBtn) {
        ExportBtn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#ExportLog"></use></svg><span data-i18n="Export">${T('Export')}</span>`;
    }
    try {
        const Raw = BootSettings.has('disable_toast') ? BootSettings.get('disable_toast') : await exec(`sh ${Service} disable_toast`);
        DisableToast = Raw === '1';
    } catch (Err) {
        DisableToast = false;
        Log('DisableToast', `read | ${Err || 'failed'}`);
    }
    if (ToastInput) { ToastInput.checked = DisableToast; ToastInput.disabled = false; }
    try {
        const Level = BootSettings.has('log_level') ? BootSettings.get('log_level') : await exec(`sh ${Service} log_level`);
        if (!LogLevels.includes(Level)) throw new Error(`invalid level [${Level}]`);
        LogLevel = Level;
    } catch (Err) {
        LogLevel = 'Error';
        Log('LogLevel', `read | ${Err || 'failed'}`);
    }
    UpdateLogLevelDisplay(LogLevel);
    try {
        const Size = BootSettings.has('log_buffer') ? BootSettings.get('log_buffer') : await exec(`sh ${Service} log_buffer`);
        LogBuffer = LogBufferSizes.includes(Size) ? Size : '32k';
    } catch (Err) {
        LogBuffer = '32k';
        Log('LogBuffer', `read | ${Err || 'failed'}`);
    }
    UpdateLogBufferDisplay(LogBuffer);
    SyncLogBufferState();
    FlushLog();
}

const Metadata = [['MetadataID', 'ID'], ['MetadataName', 'Name'], ['MetadataAuthor', 'Author'], ['MetadataDescription', 'Description']];

function RenderMetadata(Data) {
    for (const [ID, Key] of Metadata) {
        const Element = GetElement(ID);
        if (Element) Element.textContent = Data?.[Key] || '—';
    }
    const VersionElement = GetElement('MetadataVersion');
    if (VersionElement) {
        VersionElement.textContent = Data?.Version ? (Data.VersionCode ? `${Data.Version} (${Data.VersionCode})` : Data.Version) : '—';
    }
}

const Links = [
    { Label: 'Repository', Href: 'https://github.com/Vinzz1234567890/VinNet', Icon: 'Repository', IconClass: 'ir-icon-github', Text: 'VinNet' },
    { Label: 'Channel', Href: 'https://t.me/VinzzRepository', Icon: 'Telegram', IconClass: 'ir-icon-telegram', Text: 'Vinzz Repository' },
    { Label: 'Feedback', Href: 'https://t.me/Vinzz1234567890', Icon: 'Telegram', IconClass: 'ir-icon-telegram', Text: 'Vinzz' },
];

function RenderLinks() {
    const Container = document.getElementById('LinkRows'), Template = document.getElementById('LinkRowTemplate');
    if (!Container || !Template) return;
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

const Contributors = [
    {
        Label: 'Developer', Href: 'https://github.com/Vinzz1234567890', Text: 'Vinzz',
        Avatar: 'https://avatars.githubusercontent.com/Vinzz1234567890?v=4&s=72', Alt: 'Vinzz Avatar',
    },
];

function RenderContributors() {
    const Container = document.getElementById('ContributorRows'), Template = document.getElementById('LinkRowTemplate');
    if (!Container || !Template) return;
    Container.replaceChildren();
    for (const Person of Contributors) {
        const Row = Template.content.cloneNode(true);
        const RowLabel = Row.querySelector('.IndexRowlabel');
        RowLabel.dataset.i18n = Person.Label;
        RowLabel.textContent = T(Person.Label);
        const Anchor = Row.querySelector('.chip');
        Anchor.href = Person.Href;
        const Avatar = document.createElement('img');
        Avatar.className = 'chip-avatar';
        Avatar.src = Person.Avatar;
        Avatar.alt = Person.Alt;
        Avatar.width = 18;
        Avatar.height = 18;
        Avatar.loading = 'lazy';
        Avatar.decoding = 'async';
        Avatar.setAttribute('fetchpriority', 'low');
        Avatar.draggable = false;
        Avatar.addEventListener('error', () => { Avatar.style.visibility = 'hidden'; }, { once: true });
        Anchor.querySelector('svg').replaceWith(Avatar);
        Row.querySelector('.ir-link-label').textContent = Person.Text;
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
        if (ID === 'MetadataDescription') Row.querySelector('.IndexRow').classList.add('IndexRowBlock');
        Container.appendChild(Row);
    }
}

const Profiles = {
    Apps: [], ByPackage: new Map(), Rows: new Map(), LoadedAt: 0, Loading: null, Query: '', Filter: 'user',
    Expanded: null, Selected: new Map(), Tokens: new Map(), Busy: false, Epoch: 0,
    Priority: new Set(), PriorityTokens: new Map(),
};
let ProfileQueue = Promise.resolve(), AppSearchTimer = 0, AppRenderToken = 0;
const AppCacheMs = 60000, AppSearchLimit = 30, AppRenderChunk = 30;
const AppCollator = new Intl.Collator(undefined, { sensitivity: 'base' });
const TransientPackages = new Set([
    'com.android.systemui',
    'com.android.permissioncontroller',
    'com.google.android.permissioncontroller',
    'com.android.inputmethod.latin',
]);
const AppRowTemplate = document.getElementById('AppRowTemplate');

const ParseJSON = Text => { try { return JSON.parse(Text); } catch { return null; } };
const PackageNames = Out => Out.split('\n').map(Line => Line.trim().replace(/^package:/, '')).filter(Boolean);

async function LoadApps() {
    const K = window.ksu || {};
    let Names = null;
    if (typeof K.listPackages === 'function') {
        try { Names = ParseJSON(K.listPackages('all')); } catch (Err) { Log('Apps', `listPackages | ${Err || 'failed'}`); }
    }
    if (!Names && typeof K.listAllPackages === 'function') {
        try { Names = ParseJSON(K.listAllPackages()); } catch (Err) { Log('Apps', `listAllPackages | ${Err || 'failed'}`); }
    }
    if (Names != null && !Array.isArray(Names)) Names = null;
    const Bridge = Array.isArray(Names) && Names.length > 0;
    if (!Bridge) {
        if (typeof K.exec !== 'function') {
            Profiles.Apps = []; Profiles.ByPackage.clear(); PruneAppRows(); return;
        }
        Names = PackageNames(await exec('pm list packages').catch(Err => { Log('Apps', `pm list | ${Err || 'failed'}`); return ''; }));
    }
    Names = [...new Set((Names || []).filter(Name => typeof Name === 'string' && Name.includes('.')))];
    if (!Names.length) {
        Profiles.Apps = []; Profiles.ByPackage.clear(); PruneAppRows();
        Log('Apps', 'no packages reported', 'Debug');
        return;
    }

    const Infos = new Map();
    if (typeof K.getPackagesInfo === 'function') {
        try {
            for (const Info of ParseJSON(K.getPackagesInfo(JSON.stringify(Names))) || []) {
                if (Info?.packageName && !Info.error) Infos.set(Info.packageName, Info);
            }
        } catch (Err) { Log('Apps', `getPackagesInfo | ${Err || 'failed'}`); }
    }

    let SystemSet = null;
    if (typeof K.listPackages === 'function') {
        try {
            const Sys = ParseJSON(K.listPackages('system'));
            if (Array.isArray(Sys) && (Sys.length > 0 || Names.every(Pkg => Infos.get(Pkg)?.isSystem != null))) {
                SystemSet = new Set(Sys);
            }
        } catch { }
    }
    if (!SystemSet && Names.some(Pkg => Infos.get(Pkg)?.isSystem == null)) {
        SystemSet = new Set(PackageNames(await exec('pm list packages -s').catch(() => '')));
    }

    Profiles.Apps = Names.map(Package => {
        const Info = Infos.get(Package) || {}, Label = Info.appLabel || Package;
        return {
            Package, Label,
            SearchLabel: Label.toLowerCase(),
            SearchPackage: Package.toLowerCase(),
            System: Info.isSystem != null ? Boolean(Info.isSystem) : (SystemSet ? SystemSet.has(Package) : false),
            Icon: Bridge ? `ksu://icon/${Package}` : '',
            Settable: !TransientPackages.has(Package),
        };
    }).sort((A, B) => AppCollator.compare(A.Label, B.Label));
    Profiles.ByPackage.clear();
    for (const App of Profiles.Apps) Profiles.ByPackage.set(App.Package, App);
    PruneAppRows();
    Log('Apps', `${Profiles.Apps.length} apps of ${Names.length} from ${Bridge ? 'manager' : 'pm'}`, 'Debug');
}

function SyncAppProfile(Row, Choice) {
    const Active = Choice === 'Gaming' || Choice === 'Multitasking' ? Choice : 'None';
    const Changed = Row.dataset.choice !== Active;
    if (Changed) {
        Row.dataset.choice = Active;
        const Badge = Row.querySelector('.AppBadge');
        if (Badge) {
            const Show = Active !== 'None' && Row.dataset.settable !== 'false';
            Badge.hidden = !Show;
            Show ? Badge.dataset.i18n = Active : delete Badge.dataset.i18n;
            Badge.textContent = Show ? T(Active) : '';
        }
        for (const Opt of Row.querySelectorAll('.AppProfileOption')) {
            if (Opt.dataset.i18n) Opt.textContent = T(Opt.dataset.i18n);
            const Match = Opt.dataset.profile === Active;
            Opt.classList.toggle('AppProfileActive', Match);
            Opt.setAttribute('aria-checked', Match ? 'true' : 'false');
        }
    }
    SyncAppPriority(Row);
}

const AnimationEpoch = new WeakMap();
function PlayAnimations(Entries) {
    for (const [Element, Class] of Entries) if (Element) Element.classList.remove(Class);
    const First = Entries.find(([Element]) => Element)?.[0];
    if (First) void First.offsetWidth;
    for (const [Element, Class] of Entries) if (Element) {
        const Epoch = (AnimationEpoch.get(Element) || 0) + 1;
        AnimationEpoch.set(Element, Epoch);
        Element.classList.add(Class);
        const Done = Event => {
            if (Event.target !== Element) return;
            Element.removeEventListener('animationend', Done);
            Element.removeEventListener('animationcancel', Done);
            if (AnimationEpoch.get(Element) === Epoch) Element.classList.remove(Class);
        };
        Element.addEventListener('animationend', Done);
        Element.addEventListener('animationcancel', Done);
    }
}

function SyncAppPriority(Row) {
    const Control = Row.querySelector('.AppPriority');
    if (!Control) return;
    const Gaming = Row.dataset.choice === 'Gaming' && Row.dataset.settable !== 'false';
    const On = Gaming && Profiles.Priority.has(Row.dataset.package);
    const Label = T('Priority'), State = `${On ? 1 : 0}|${Gaming ? 1 : 0}|${Label}`;
    if (Row.dataset.priorityState === State) return;
    Row.dataset.priorityState = State;
    const Known = Row.dataset.priority !== undefined, Was = Row.dataset.priority === '1';
    Row.dataset.priority = On ? '1' : '0';
    const Slot = Row.querySelector('.AppPrioritySlot'), Input = Control.querySelector('.AppPriorityInput');
    if (Slot) {
        Slot.classList.toggle('AppPriorityHidden', !Gaming);
        Slot.toggleAttribute('inert', !Gaming);
        Slot.setAttribute('aria-hidden', Gaming ? 'false' : 'true');
    }
    Control.classList.toggle('AppPriorityOn', On);
    if (Input) {
        if (Input.checked !== On) Input.checked = On;
        if (Input.getAttribute('aria-label') !== Label) Input.setAttribute('aria-label', Label);
    }
    const Mark = Row.querySelector('.AppPriorityMark');
    if (Mark) Mark.hidden = !On;
    if (Known && On !== Was) {
        const Animations = [
            [Control.querySelector('.AppPriorityGlyph'), On ? 'PriorityPop' : 'PrioritySettle'],
            [Control, On ? 'PriorityFlashOn' : 'PriorityFlashOff'],
            [Control.querySelector('.AppPrioritySwitch'), On ? 'PriorityRing' : 'PriorityRingOff'],
        ];
        if (On) Animations.push([Mark, 'PriorityMarkIn']);
        PlayAnimations(Animations);
    }
}
const AppRowFor = Package => Profiles.Rows.get(Package) || null;
const AppLabelFor = Package => Profiles.ByPackage.get(Package)?.Label || Package;
const AppHasProfile = Package => { const V = Profiles.Selected.get(Package); return V === 'Gaming' || V === 'Multitasking'; };

function PruneAppRows() {
    for (const [Package, Row] of Profiles.Rows) {
        if (Profiles.ByPackage.has(Package)) continue;
        Row.remove();
        Profiles.Rows.delete(Package);
    }
}

function SyncProfileRows(Package) {
    const Row = AppRowFor(Package);
    const Focused = Row?.contains(document.activeElement) ? document.activeElement : null;
    RenderApps();
    if (Focused?.isConnected) Focused.focus({ preventScroll: true });
}

function SetProfileBusy(Package, Busy) {
    const Group = AppRowFor(Package)?.querySelector('.AppProfileGroup');
    if (!Group) return;
    Group.toggleAttribute('data-saving', Busy);
    Group.setAttribute('aria-busy', Busy ? 'true' : 'false');
}

function CommitProfile(Package, Profile) {
    if ((Profiles.Selected.get(Package) || 'None') === Profile) return;
    Profile === 'None' ? Profiles.Selected.delete(Package) : Profiles.Selected.set(Package, Profile);
    if (Profile !== 'Gaming') Profiles.Priority.delete(Package);
    SyncProfileRows(Package);
    const Token = (Profiles.Tokens.get(Package) || 0) + 1;
    Profiles.Tokens.set(Package, Token);
    Profiles.Epoch++;
    SetProfileBusy(Package, true);

    ProfileQueue = ProfileQueue.then(async () => {
        if (typeof window.ksu?.exec !== 'function') throw new Error('root bridge unavailable');
        const Out = await exec(`sh ${Service} profile set '${Package}' '${Profile}'`);
        if (Out !== 'OK') throw new Error(Out || 'save failed');
        if (Profiles.Tokens.get(Package) === Token) Toast(`${AppLabelFor(Package)} > ${T(Profile)}`);
        Log('Profiles', `${Package} > ${Profile}`, 'Debug');
    }).catch(async Err => {
        Log('Profiles', `${Package} > ${Profile} | ${Err || 'save failed'}`);
        if (Profiles.Tokens.get(Package) !== Token) return;
        Profiles.Tokens.delete(Package);
        SetProfileBusy(Package, false);
        Toast(T('Unable to save setting'));
        await SyncProfiles();
        RenderApps();
    }).finally(() => {
        if (Profiles.Tokens.get(Package) === Token) { Profiles.Tokens.delete(Package); SetProfileBusy(Package, false); }
    });
}

function SetPriorityBusy(Package, Busy) {
    const Control = AppRowFor(Package)?.querySelector('.AppPriority');
    if (!Control) return;
    Control.toggleAttribute('data-saving', Busy);
    Control.setAttribute('aria-busy', Busy ? 'true' : 'false');
    const Input = Control.querySelector('.AppPriorityInput');
    if (Input) Input.disabled = Busy;
}

function CommitPriority(Package, On) {
    if (Profiles.Priority.has(Package) === On) return;
    On ? Profiles.Priority.add(Package) : Profiles.Priority.delete(Package);
    const Row = AppRowFor(Package);
    if (Row) SyncAppPriority(Row);
    const Token = (Profiles.PriorityTokens.get(Package) || 0) + 1;
    Profiles.PriorityTokens.set(Package, Token);
    Profiles.Epoch++;
    SetPriorityBusy(Package, true);

    ProfileQueue = ProfileQueue.then(async () => {
        if (typeof window.ksu?.exec !== 'function') throw new Error('root bridge unavailable');
        const Out = await exec(`sh ${Service} priority set '${Package}' '${On ? 'on' : 'off'}'`);
        if (Out !== 'OK') throw new Error(Out || 'save failed');
        if (Profiles.PriorityTokens.get(Package) === Token) Toast(`${AppLabelFor(Package)} > ${T('Priority')} ${T(On ? 'Enabled' : 'Disabled')}`);
        Log('Priority', `${Package} > ${On ? 'on' : 'off'}`, 'Debug');
    }).catch(async Err => {
        Log('Priority', `${Package} | ${Err || 'save failed'}`);
        if (Profiles.PriorityTokens.get(Package) !== Token) return;
        Profiles.PriorityTokens.delete(Package);
        SetPriorityBusy(Package, false);
        Toast(T('Unable to save setting'));
        await SyncProfiles();
        RenderApps();
    }).finally(() => {
        if (Profiles.PriorityTokens.get(Package) === Token) {
            Profiles.PriorityTokens.delete(Package);
            SetPriorityBusy(Package, false);
        }
    });
}

function SetAppExpanded(Row, Open) {
    if (Row.classList.contains('AppOpen') === Open) return;
    Row.classList.toggle('AppOpen', Open);
    const Trigger = Row.querySelector('.AppTrigger'), Panel = Row.querySelector('.AppPanel');
    if (Trigger) Trigger.setAttribute('aria-expanded', Open ? 'true' : 'false');
    if (Panel) { Panel.inert = !Open; Panel.setAttribute('aria-hidden', Open ? 'false' : 'true'); }
}

function CreateAppRow(App) {
    const Row = AppRowTemplate.content.cloneNode(true).querySelector('.AppRow');
    Row.dataset.package = App.Package;
    Row.dataset.settable = App.Settable ? 'true' : 'false';
    const Icon = Row.querySelector('.AppIcon'), Fallback = Icon.querySelector('.AppIconFallback'), Img = Icon.querySelector('img');
    Fallback.textContent = (App.Label || App.Package).charAt(0).toUpperCase();
    if (App.Icon) {
        Img.addEventListener('load', () => Fallback.remove(), { once: true });
        Img.addEventListener('error', () => Img.remove(), { once: true });
        Img.loading = 'lazy';
        Img.src = App.Icon;
        if (Img.complete && Img.naturalWidth > 0) Fallback.remove();
    } else Img.remove();
    Row.querySelector('.AppName').textContent = App.Label;
    Row.querySelector('.AppPackage').textContent = App.Package;
    const Group = Row.querySelector('.AppProfileGroup');
    if (Group) Group.setAttribute('aria-label', App.Label);
    if (Group && !App.Settable) {
        Group.hidden = true;
        const Note = document.createElement('span');
        Note.className = 'AppProfileNote';
        Note.dataset.i18n = 'Unsupported';
        Note.textContent = T('Unsupported');
        Group.after(Note);
    }
    for (const El of Row.querySelectorAll('[data-i18n]')) El.textContent = T(El.dataset.i18n);
    return Row;
}

function RenderApps() {
    const Container = document.getElementById('AppList');
    if (!Container || !AppRowTemplate) return;
    const Token = ++AppRenderToken;
    const Query = Profiles.Query.trim().toLowerCase(), ShowSystem = Profiles.Filter === 'system';
    const ClearBtn = document.getElementById('AppSearchClear');
    if (ClearBtn) ClearBtn.hidden = !Profiles.Query.length;

    const Matches = Profiles.Apps
        .filter(App => App.System === ShowSystem && (!Query || App.SearchLabel.includes(Query) || App.SearchPackage.includes(Query)))
        .sort((A, B) => {
            const APrio = AppHasProfile(A.Package) ? 0 : 1, BPrio = AppHasProfile(B.Package) ? 0 : 1;
            return APrio !== BPrio ? APrio - BPrio : AppCollator.compare(A.Label, B.Label);
        });
    const Searching = Query.length > 0;
    const Visible = Searching ? Matches.slice(0, AppSearchLimit) : Matches;
    const Truncated = Searching && Matches.length > Visible.length;

    const Count = document.getElementById('AppCount');
    if (Count) {
        if (Profiles.Apps.length) {
            const Unit = document.createElement('span');
            Unit.dataset.i18n = Visible.length === 1 ? 'application' : 'applications';
            Unit.textContent = T(Unit.dataset.i18n);
            Count.replaceChildren(`${Visible.length}${Truncated ? '+' : ''} `, Unit);
        } else Count.textContent = '';
    }

    if (!Visible.length) {
        const Empty = document.createElement('div');
        Empty.className = 'AppEmpty';
        const Key = Profiles.Busy ? 'Loading applications…' : (Profiles.Apps.length ? 'No apps found' : 'Application list unavailable');
        Empty.dataset.i18n = Key;
        Empty.textContent = T(Key);
        Container.replaceChildren(Empty);
        return;
    }

    const Rows = Profiles.Rows;
    let Cursor = Container.firstElementChild, Index = 0;
    const AppendChunk = () => {
        if (Token !== AppRenderToken) return;
        const End = Math.min(Index + AppRenderChunk, Visible.length);
        for (; Index < End; Index++) {
            const App = Visible[Index];
            let Row = Rows.get(App.Package);
            if (!Row) { Row = CreateAppRow(App); Rows.set(App.Package, Row); }
            Row === Cursor ? Cursor = Cursor.nextElementSibling : Container.insertBefore(Row, Cursor);
            SyncAppProfile(Row, Profiles.Selected.get(App.Package) || 'None');
            SetAppExpanded(Row, Profiles.Expanded === App.Package);
        }
        if (Index < Visible.length) { requestAnimationFrame(AppendChunk); return; }
        while (Cursor) { const Next = Cursor.nextElementSibling; Cursor.remove(); Cursor = Next; }
        if (Truncated) {
            const More = document.createElement('div');
            More.className = 'AppEmpty';
            More.dataset.i18n = 'Refine the search to see more';
            More.textContent = T('Refine the search to see more');
            Container.appendChild(More);
        }
    };
    AppendChunk();
}

async function LoadBootState() {
    try {
        const Raw = await exec(`sh ${Service} boot-state`);
        const PreferenceState = new Map(), LiveStateCache = new Map(), SettingState = new Map(), QdiscLines = [];
        let StatusValue = null;
        for (const Line of Raw.split('\n')) {
            if (Line.startsWith('STATUS:')) { StatusValue = Line.slice(7).trim() || null; continue; }
            if (Line.startsWith('SETTING:')) {
                const Equal = Line.indexOf('=');
                if (Equal > 0) SettingState.set(Line.slice(8, Equal), Line.slice(Equal + 1).trim());
                continue;
            }
            if (Line.startsWith('QDISC:')) { QdiscLines.push(Line.slice(6)); continue; }
            if (Line.startsWith('TCPCC:')) {
                const List = Line.slice(6).trim();
                if (List) SelectProbes.set('TCP Congestion Control', List);
                continue;
            }
            const At = Line.indexOf('=');
            if (At < 0) continue;
            const Key = Line.slice(0, At).trim(), Value = Line.slice(At + 1).trim();
            if (!Value) continue;
            if (Key.startsWith('STATE:')) { const Name = Key.slice(6); if (Name in RuntimeState) RuntimeState[Name] = Value; }
            else if (Key.startsWith('PREF:')) PreferenceState.set(Key.slice(5), Value);
            else if (Key.startsWith('LIVE:')) LiveStateCache.set(Key.slice(5), Value);
        }
        Preferences.clear();
        for (const [ID, Value] of PreferenceState) Preferences.set(ID, Value);
        if (QdiscLines.length) LiveStateCache.set('QDISC', QdiscLines.join('\n'));
        BootStatus = StatusValue;
        BootSettings.clear();
        for (const [Key, Value] of SettingState) BootSettings.set(Key, Value);
        BootLiveState.clear();
        for (const [ID, Value] of LiveStateCache) BootLiveState.set(ID, Value);
    } catch (Err) { Log('BootState', `load | ${Err || 'failed'}`); }
}

async function SyncProfiles() {
    if (!window.ksu || typeof window.ksu.exec !== 'function') return;
    const Epoch = Profiles.Epoch;
    let Raw = '', RawPriority = '', PriorityOk = true;
    try { Raw = await exec(`sh ${Service} profile get`); }
    catch (Err) { Log('Profiles', `sync | ${Err || 'failed'}`); return; }
    try { RawPriority = await exec(`sh ${Service} priority get`); }
    catch (Err) { PriorityOk = false; Log('Priority', `sync | ${Err || 'failed'}`); }
    if (Profiles.Epoch !== Epoch) return;
    const Stored = new Map();
    for (const Line of Raw.split('\n')) {
        const At = Line.indexOf('=');
        if (At <= 0) continue;
        const Package = Line.slice(0, At).trim(), Profile = Line.slice(At + 1).trim();
        if (Package && (Profile === 'Gaming' || Profile === 'Multitasking')) Stored.set(Package, Profile);
    }
    const Pending = new Map(Profiles.Selected);
    Profiles.Selected.clear();
    for (const [Package, Profile] of Stored) Profiles.Selected.set(Package, Profile);
    for (const Package of Profiles.Tokens.keys()) {
        Pending.has(Package) ? Profiles.Selected.set(Package, Pending.get(Package)) : Profiles.Selected.delete(Package);
    }
    if (!PriorityOk) return;
    const StoredPriority = new Set();
    for (const Line of RawPriority.split('\n')) {
        const At = Line.indexOf('=');
        if (At > 0 && Line.slice(At + 1).trim() === '1') StoredPriority.add(Line.slice(0, At).trim());
    }
    const PendingPriority = new Map();
    for (const Package of Profiles.PriorityTokens.keys()) PendingPriority.set(Package, Profiles.Priority.has(Package));
    Profiles.Priority = StoredPriority;
    for (const [Package, On] of PendingPriority) On ? Profiles.Priority.add(Package) : Profiles.Priority.delete(Package);
}

async function LoadProfiles(Force = false) {
    if (Profiles.Loading) return Profiles.Loading;
    const Cached = !Force && Profiles.LoadedAt && performance.now() - Profiles.LoadedAt < AppCacheMs;
    Profiles.Loading = (async () => {
        if (!Cached) { Profiles.Busy = true; RenderApps(); }
        await SyncProfiles();
        if (!Cached) {
            try { await LoadApps(); } catch (Err) { Log('Apps', `${Err || 'load failed'}`); }
            Profiles.LoadedAt = Profiles.Apps.length ? performance.now() : 0;
            if (Profiles.Expanded && !Profiles.ByPackage.has(Profiles.Expanded)) Profiles.Expanded = null;
            Profiles.Busy = false;
        }
        RenderApps();
    })().finally(() => { Profiles.Loading = null; Profiles.Busy = false; });
    return Profiles.Loading;
}

function RelocalizeAppRows() {
    for (const Row of Profiles.Rows.values()) {
        for (const El of Row.querySelectorAll('[data-i18n]')) El.textContent = T(El.dataset.i18n);
        SyncAppPriority(Row);
    }
}

async function DecodeImage(ImageElement) {
    if (!ImageElement) return;
    try {
        if (ImageElement.complete) {
            if (ImageElement.decode) await ImageElement.decode();
        } else {
            await new Promise(resolve => {
                ImageElement.onload = () => { ImageElement.decode ? ImageElement.decode().then(resolve, resolve) : resolve(); };
                ImageElement.onerror = () => { Log('Image', `${ImageElement.src} | load failed`); resolve(); };
            });
        }
    } catch (Err) {
        Log('Image', `${ImageElement.currentSrc || ImageElement.src || 'unknown'} | ${Err || 'decode failed'}`);
    }
}

function LoadBanners() {
    const Pending = Array.from(document.querySelectorAll('.Banner[data-src]'));
    const Put = Banner => {
        if (!Banner?.dataset.src) return;
        Banner.src = Banner.dataset.src;
        delete Banner.dataset.src;
        DecodeImage(Banner);
    };
    const Next = () => { Put(Pending.shift()); if (Pending.length) setTimeout(Next, 5000); };
    if (Pending.length) setTimeout(Next, 4000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) Pending.splice(0).forEach(Put); });
}

function SetupEventListeners() {
    SetupGestureListeners();

    document.addEventListener('input', Event => {
        if (Event.target.id !== 'AppSearch') return;
        Profiles.Query = Event.target.value;
        const ClearBtn = document.getElementById('AppSearchClear');
        if (ClearBtn) ClearBtn.hidden = !Profiles.Query.length;
        clearTimeout(AppSearchTimer);
        AppSearchTimer = setTimeout(RenderApps, 120);
    });

    document.addEventListener('change', Event => {
        if (Event.target.id === 'SettingDisableToast') {
            ApplyDisableToast(Event.target.checked);
            return;
        }
        if (Event.target.matches('.AppPriorityInput')) {
            const Package = Event.target.closest('.AppRow')?.dataset.package;
            if (Package) CommitPriority(Package, Event.target.checked);
            return;
        }
        if (Event.target.matches('#PageTweaks input[type="checkbox"]')) {
            ApplyTweak(Event.target.dataset.tweakId, Event.target.checked);
        }
    });

    document.addEventListener('click', async Event => {
        const TweakCard = Event.target.closest('.Card[data-tweak-id]');
        if (TweakCard && CurrentUnsupported.has(TweakCard.dataset.tweakId)) { Toast(T('Unsupported')); return; }

        if (Event.target.closest('#BtnExportLog')) { ExportLog(); return; }

        if (Event.target.closest('#AppSearchClear')) {
            const Search = document.getElementById('AppSearch');
            Profiles.Query = '';
            if (Search) { Search.value = ''; Search.focus(); }
            clearTimeout(AppSearchTimer);
            RenderApps();
            return;
        }

        const Chip = Event.target.closest('.TweakChip');
        if (Chip) {
            const ChipsContainer = Chip.closest('.TweakChips');
            if (!ChipsContainer) return;
            for (const C of ChipsContainer.querySelectorAll('.TweakChip')) C.classList.toggle('TweakChipActive', C === Chip);
            if (Chip.dataset.appFilter) {
                for (const C of ChipsContainer.querySelectorAll('.TweakChip')) C.setAttribute('aria-selected', C === Chip ? 'true' : 'false');
                if (Profiles.Filter !== Chip.dataset.appFilter) {
                    Profiles.Filter = Chip.dataset.appFilter;
                    Profiles.Expanded = null;
                    RenderApps();
                }
                return;
            }
            const Select = Chip.closest('.Card')?.querySelector('.TweakSelect');
            if (Select) {
                const Target = Chip.dataset.target, TweakID = Select.dataset.tweakId, Tweak = Tweaks[TweakID];
                Select.dataset.target = Target;
                if (Tweak) UpdateSelectDisplay(Select, Tweak, (SelectDevMaps.get(TweakID) || {})[Target] || '—');
            }
            return;
        }


        const AppOption = Event.target.closest('.AppProfileOption');
        if (AppOption) {
            const Package = AppOption.closest('.AppRow')?.dataset.package, Profile = AppOption.dataset.profile;
            if (Package && Profile) CommitProfile(Package, Profile);
            return;
        }

        const AppTrigger = Event.target.closest('.AppTrigger');
        if (AppTrigger) {
            const Row = AppTrigger.closest('.AppRow'), Package = Row?.dataset.package;
            if (!Package) return;
            const WillOpen = !Row.classList.contains('AppOpen');
            for (const Open of document.querySelectorAll('#AppList .AppRow.AppOpen')) if (Open !== Row) SetAppExpanded(Open, false);
            SetAppExpanded(Row, WillOpen);
            Profiles.Expanded = WillOpen ? Package : null;
            if (WillOpen) {
                const Nav = document.getElementById('Navigation');
                const BottomLimit = (Nav ? Nav.getBoundingClientRect().top : innerHeight) - 8;
                setTimeout(() => {
                    if (!Row.isConnected || !Row.classList.contains('AppOpen')) return;
                    const Rect = Row.getBoundingClientRect();
                    if (Rect.bottom > BottomLimit) {
                        Row.closest('.Page')?.scrollBy({ top: Rect.bottom - BottomLimit + 8, behavior: 'smooth' });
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
                Menu.setAttribute('role', 'listbox');
                for (const Option of Menu.querySelectorAll('.TweakSelectItem')) {
                    Option.setAttribute('role', 'option');
                    Option.setAttribute('aria-selected', Option.dataset.value === Select.dataset.current ? 'true' : 'false');
                }
                Menu.hidden = false;
                Field.setAttribute('aria-expanded', 'true');
                const FieldRect = Field.getBoundingClientRect();
                const SpaceBelow = innerHeight - FieldRect.bottom - document.getElementById('Navigation').offsetHeight - 8;
                Menu.style.maxHeight = Math.max(120, Math.min(260, Math.floor(SpaceBelow))) + 'px';
            }
            return;
        }

        const Item = Event.target.closest('.TweakSelectItem');
        if (Item) {
            const Select = Item.closest('.TweakSelect');
            CloseSelectMenus();
            const Value = Item.dataset.value, Handler = SettingHandlers[Select.id];
            if (Handler) { if (Value !== Select.dataset.current) await Handler(Value); return; }
            if (Value !== Select.dataset.current || Item.dataset.reset === '1') {
                const TweakID = Select.dataset.tweakId;
                const Target = Select.dataset.target || 'all';
                const Tweak = Tweaks[TweakID];
                const Info = Tweak ? BaselineTargetInfo(TweakID, Tweak, Target) : null;
                if (Item.dataset.reset === '1' || (Info && Info.value !== 'custom' && Value === Info.value)) {
                    ResetTweak(TweakID, Target, Info);
                    return;
                }
                if (Value === 'cake') {
                    Toast(T('Measuring uplink…'));
                    try { await MeasureUplink(); }
                    catch (Err) { Log('Uplink', `${Err || 'measure failed'}`); Toast(T('Uplink measurement failed')); }
                }
                ApplyTweak(TweakID, Value, Target);
            }
            return;
        }

        CloseSelectMenus();
    });

    document.addEventListener('click', Event => {
        const Link = Event.target.closest('#PageInfo a[href]');
        if (Link) { Event.preventDefault(); OpenLink(Link.href); }
    });

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            MonitorWarm = false;
            StopLiveTicker();
            FlushLog();
            exec(`touch ${Core}/.UIHidden; true`, true).catch(() => { });
        } else {
            exec(`rm -f ${Core}/.UIHidden; true`, true).catch(() => { });
            StartLiveTicker();
            LiveTick();
            if (CurrentPageID === 'Profiles') LoadProfiles().catch(Err => Log('Apps', `refresh | ${Err || 'failed'}`));
        }
    });
}

function InitLayout() {
    EnsureProcessOverlay();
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
    LoadBanners();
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
    LoadInfo().catch(Err => Log('Info', `load | ${Err || 'failed'}`));
    await LoadBootState();
    await LoadLanguage();
    const Results = await Promise.allSettled([
        LoadTheme(), EnsureDaemon(), RenderLinks(), RenderContributors(), RenderTweaks(), LoadSettings(),
        DecodeImage(document.querySelector('#PageDashboard .Banner')), Sleep(300),
    ]);
    for (const Result of Results) {
        if (Result.status === 'rejected') Log('Load', `${Result.reason?.stack || Result.reason || 'failed'}`);
    }
    Log('Load', `ready in ${Math.round(performance.now() - Start)} ms`, 'Debug');
    Reveal();
}

function Boot() {
    InitLayout();
    RenderSettingOptions();
    ApplyStaticText();
    UpdateLanguageDisplay(Language);
    SetupEventListeners();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(Load, 100));
    else setTimeout(Load, 100);
}

Boot();