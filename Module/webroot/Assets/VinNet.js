const Core = '/data/adb/VinNet';
const Service = '/data/adb/modules/VinNet/service.sh';

let CallbackCounter = 0;
const ExecTimeout = 20000;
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
        window[CallbackName] = (Code, Output, Error) => Finish(Code, Code === 0 ? (Output || '').trim() : (Error || '').trim());
        try { ksu.exec(cmd, JSON.stringify({}), CallbackName); } catch (e) { Finish(-1, String(e)); }
    }));
}

function runShell(Command, Quiet = false) {
    if (!window.ksu || typeof ksu.spawn !== 'function') {
        return Promise.reject('ksu.spawn unavailable');
    }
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
            emit: (Event, Data) => { if (Event === 'exit') finish(Data); }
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
    exec(`sh ${Service} log ${Lines.join(' ')}`, true).catch(() => {
        LogQueue = Pending.concat(LogQueue).slice(-80);
    }).finally(() => {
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

async function FetchJSON(File, Quiet = false, Timeout = ExecTimeout) {
    let Raw = '';
    try { Raw = await exec(`cat ${Core}/${File} 2>/dev/null`, Quiet, Timeout); } catch { return null; }
    if (!Raw) return null;
    try { return JSON.parse(Raw); }
    catch (Err) { Log(`JSON:${File}`, `${Err || 'parse failed'} | ${Raw.slice(0, 200)}`); return null; }
}

let DataRequest = null;
function FetchData(Quiet = false) {
    if (!DataRequest) DataRequest = FetchJSON('Data.json', Quiet, 5000).finally(() => { DataRequest = null; });
    return DataRequest;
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
const LossColor = JitterColor;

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
        Script.onload = () => { if (!Strings[Name]) StringsLoading.delete(Name); Resolve(Boolean(Strings[Name])); };
        Script.onerror = () => { StringsLoading.delete(Name); Log('Language', `${Entry.File} | load failed`); Resolve(false); };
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
        for (const [ID, Text] of Results) {
            const Element = document.getElementById(ID);
            if (Element) Element.textContent = Text;
        }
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

const CommitRatio = 0.22, CommitMaxPx = 96, CommitMinPx = 64, EdgeLimitRatio = 0.16;

let CurrentPageID = PageList[0], CurrentPageIndex = 0;
let DragOffset = 0, PendingOffset = 0, DragFrameID = 0, Dragging = false;
let DragLastX = 0, DragLastAt = 0, DragVelocity = 0;
let GestureAxis = null, GestureKind = null, GestureStartX = 0, GestureStartY = 0, GesturePointerID = null;

let NavigationButtons = null, NavigationButtonMap = null, NavigationSVGS = null, NavigationSVGButtonMap = null;
let HeaderTitle = null, HeaderDescription = null, HeaderTimer = 0;

let LastPageBase = null, LastPageDrag = null;
function RenderPages() {
    const Base = `${CurrentPageIndex * -100}%`;
    if (Base !== LastPageBase) {
        LastPageBase = Base;
        PagesElement.style.setProperty('--page-base', Base);
    }
    const Drag = `${DragOffset}px`;
    if (Drag !== LastPageDrag) {
        LastPageDrag = Drag;
        PagesElement.style.setProperty('--page-drag', Drag);
    }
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
    HeaderDescription.dataset.i18n = Meta.Description;
    HeaderTitle.textContent = T(Meta.Title);
    HeaderDescription.textContent = T(Meta.Description);
}

function UpdateHeader(Meta) {
    if (!Meta) return;
    if (!HeaderTitle) HeaderTitle = document.querySelector('.HeaderTitle');
    if (!HeaderDescription) HeaderDescription = document.querySelector('.HeaderDescription');
    if (!HeaderTitle || !HeaderDescription) return;
    const HeaderText = HeaderTitle.parentElement;
    if (!HeaderText) {
        FillHeader(Meta);
        return;
    }
    HeaderText.style.opacity = '0';
    clearTimeout(HeaderTimer);
    HeaderTimer = setTimeout(() => {
        FillHeader(Meta);
        HeaderText.style.opacity = '1';
    }, 150);
}

function SyncNavigation(ID) {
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
}

function SetActivePage(ID) {
    const Index = PageList.indexOf(ID);
    if (Index === -1 || ID === CurrentPageID) return;
    CurrentPageID = ID; CurrentPageIndex = Index;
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
    DragOffset = 0; PendingOffset = 0; DragVelocity = 0; DragLastAt = 0;
    PagesElement.classList.remove('Dragging', 'Bounce');
}

function BeginGesture(X, Y, Kind, PointerID) {
    if (DragFrameID) { cancelAnimationFrame(DragFrameID); DragFrameID = 0; }
    BounceYPages.forEach(Page => {
        clearTimeout(SpringTimers.get(Page));
        Page.classList.remove('BounceY');
        Page.style.removeProperty('--bounce-ms');
        Page.style.removeProperty('--page-pull');
    });
    BounceYPages.clear();
    ResetGesture();
    GestureKind = Kind; GesturePointerID = PointerID;
    GestureStartX = X; GestureStartY = Y;
    Dragging = true;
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
    const Edge = GestureAxis === 'x' && (
        (CurrentPageIndex === 0 && DragOffset > 0) ||
        (CurrentPageIndex === PageList.length - 1 && DragOffset < 0));
    const EdgeOffset = DragOffset;
    const EdgeVelocity = DragVelocity;
    if (Commit && GestureAxis === 'x') SetActivePage(PageList[CommitTargetIndex()]);
    ResetGesture();
    if (Edge) BounceBack(EdgeOffset, EdgeVelocity);
    else RenderPages();
}

const SpringTimers = new WeakMap();
const BounceYPages = new Set();
function SettleSpring(Node, Class, Offset, Velocity, Reset) {
    if (Math.abs(Offset) < 2) { Reset(); return; }
    const Ms = BounceMs(Offset, Velocity);
    Node.style.setProperty('--bounce-ms', `${Ms}ms`);
    Node.classList.add(Class);
    if (Class === 'BounceY') BounceYPages.add(Node);
    Reset();
    clearTimeout(SpringTimers.get(Node));
    SpringTimers.set(Node, setTimeout(() => {
        Node.classList.remove(Class);
        Node.style.removeProperty('--bounce-ms');
        if (Class === 'BounceY') {
            BounceYPages.delete(Node);
            Node.style.removeProperty('--page-pull');
        }
    }, Ms + 60));
}

function BounceBack(Offset, Velocity) {
    SettleSpring(PagesElement, 'Bounce', Offset, Velocity, RenderPages);
}

function BounceMs(Offset, Velocity) {
    const Outward = Velocity && Math.sign(Velocity) === Math.sign(Offset)
        ? Math.min(180, Math.abs(Velocity) * 140)
        : 0;
    return Math.round(Math.min(700, Math.max(300, 320 + Math.abs(Offset) * 4 + Outward)));
}

const BounceEase = (() => {
    const Samples = 48, Zeta = 0.52, Omega = 26, Span = 0.62;
    const Wd = Omega * Math.sqrt(1 - Zeta * Zeta);
    const Points = [];
    for (let I = 0; I <= Samples; I++) {
        const T = (I / Samples) * Span;
        Points.push(1 - Math.exp(-Zeta * Omega * T) * (Math.cos(Wd * T) + (Zeta * Omega / Wd) * Math.sin(Wd * T)));
    }
    const End = Points[Points.length - 1];
    return `linear(${Points.map(Value => (Value / End).toFixed(3)).join(', ')})`;
})();
document.documentElement.style.setProperty('--bounce-ease', BounceEase);
function RubberBand(Raw, Limit) {
    return Math.sign(Raw) * Limit * (1 - 1 / (1 + Math.abs(Raw) / Limit));
}

let PullPage = null, PullStartY = 0, PullOffset = 0, PullActive = false;
let PullFrameID = 0, PullPending = 0;
let PullLastY = 0, PullLastAt = 0, PullVelocity = 0;
let LastScrollAt = 0;
PagesElement.addEventListener('scroll', () => { LastScrollAt = performance.now(); }, { passive: true, capture: true });

function PullBegin(Page, Y) {
    if (Page) {
        clearTimeout(SpringTimers.get(Page));
        Page.classList.remove('BounceY');
        BounceYPages.delete(Page);
    }
    PullPage = Page; PullStartY = Y; PullOffset = 0; PullActive = false;
    PullLastY = Y; PullLastAt = 0; PullVelocity = 0;
}

function PullMove(E, Y) {
    if (!PullPage || GestureAxis !== 'y' || GestureKind !== 'touch') return;
    const Page = PullPage;
    const Now = performance.now();
    if (!PullActive) {
        const Delta = Y - PullStartY;
        const AtTop = Page.scrollTop <= 0;
        const AtBottom = Page.scrollTop + Page.clientHeight >= Page.scrollHeight - 1;
        const Idle = Now - LastScrollAt > 140;
        if (Idle && ((Delta > 0 && AtTop) || (Delta < 0 && AtBottom))) PullActive = true;
        else { PullStartY = Y; return; }
    }
    const Raw = Y - PullStartY;
    if ((Raw > 0 && PullOffset < 0) || (Raw < 0 && PullOffset > 0)) {
        PullActive = false; PullStartY = Y; PullOffset = 0; PullLastAt = 0; PullVelocity = 0;
        if (PullFrameID) { cancelAnimationFrame(PullFrameID); PullFrameID = 0; }
        Page.style.setProperty('--page-pull', '0px');
        return;
    }
    const Limit = Math.max(56, Page.clientHeight * EdgeLimitRatio);
    if (PullLastAt && Now > PullLastAt) PullVelocity = (Y - PullLastY) / (Now - PullLastAt);
    PullLastY = Y; PullLastAt = Now;
    PullOffset = RubberBand(Raw, Limit);
    Page.classList.add('Pulling');
    PullPending = PullOffset;
    if (!PullFrameID) {
        PullFrameID = requestAnimationFrame(() => {
            PullFrameID = 0;
            if (!PullActive || !PullPage) return;
            PullPage.style.setProperty('--page-pull', `${PullPending}px`);
        });
    }
    if (E.cancelable) E.preventDefault();
}

function PullEnd() {
    const Page = PullPage;
    const Active = PullActive;
    const Offset = PullOffset;
    const Velocity = PullVelocity;
    PullPage = null; PullActive = false; PullOffset = 0; PullVelocity = 0;
    if (PullFrameID) { cancelAnimationFrame(PullFrameID); PullFrameID = 0; }
    if (!Page) return;
    Page.classList.remove('Pulling');
    if (!Active) {
        Page.style.setProperty('--page-pull', '0px');
        return;
    }
    SettleSpring(Page, 'BounceY', Offset, Velocity, () => Page.style.setProperty('--page-pull', '0px'));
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
        if (E.touches.length === 1) {
            BeginGesture(E.touches[0].screenX, E.touches[0].screenY, 'touch', null);
            PullBegin(E.target.closest ? E.target.closest('.Page') : null, E.touches[0].clientY);
        }
    }, { passive: true });

    PagesElement.addEventListener('touchmove', E => {
        if (GestureKind === 'touch' && E.touches.length === 1) {
            MoveGesture(E.touches[0].screenX, E.touches[0].screenY, E, null);
            PullMove(E, E.touches[0].clientY);
        }
    }, { passive: false });

    PagesElement.addEventListener('touchend', E => {
        if (GestureKind === 'touch' && E.touches.length === 0) { EndGesture(true, E.currentTarget); PullEnd(); }
    });
    PagesElement.addEventListener('touchcancel', E => {
        if (GestureKind === 'touch') { EndGesture(false, E.currentTarget); PullEnd(); }
    });

    document.addEventListener('dragstart', E => E.preventDefault());

    document.getElementById('Navigation').addEventListener('click', E => {
        const Button = E.target.closest('.NavigationBar, .NavigationBarActive');
        if (Button?.dataset.page) Navigation(Button.dataset.page);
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

let InfoLoaded = false, InfoRetried = false, InfoRequest = null;

function LoadInfo() {
    if (!InfoRequest) InfoRequest = LoadInfoData().finally(() => { InfoRequest = null; });
    return InfoRequest;
}

async function LoadInfoData() {
    let Data = await FetchData();
    for (let Retry = 0; !Data && Retry < 2; Retry++) {
        await Sleep(1000);
        Data = await FetchData();
    }
    if (Data) InfoLoaded = true;
    requestAnimationFrame(() => {
        RenderEnvironment(Data);
        RenderMetadata(Data);
    });
    ExecFields(Vendor);
}

function RenderEnvironment(Data) {
    for (const [ID, Key] of [...Environment, ['Root', 'Root']]) {
        const Value = (Data && Data[Key]) || '—';
        const Element = GetElement(ID);
        const Next = ID === 'Root' && Value === 'Unknown' ? '—' : Value;
        if (Element && Element.textContent !== Next) Element.textContent = Next;
    }
}

let ProcessValue = null;
let DaemonChecked = false;

async function EnsureDaemon() {
    if (DaemonChecked) return;
    DaemonChecked = true;
    if (BootStatus && BootStatus !== 'STOPPED') return;
    if (await exec(`sh ${Service} status`).catch(() => '')) return;
    await exec(`sh ${Service} start`).catch(Err => Log('Daemon', `start | ${Err || 'failed'}`));
}

function EnsureProcessOverlay() {
    if (ProcessValue) return true;
    const BannerWrap = document.querySelector('#PageDashboard .BannerWrap');
    if (!BannerWrap) return false;
    let Overlay = BannerWrap.querySelector('.ProcessOverlay');
    if (!Overlay) {
        Overlay = document.createElement('div');
        Overlay.className = 'ProcessOverlay';
        Overlay.innerHTML = `<span class="ProcessDot"></span><span class="ProcessLabel">PID</span><span class="ProcessValue" id="ProcessID">—</span>`;
        BannerWrap.appendChild(Overlay);
    }
    ProcessValue = Overlay.querySelector('#ProcessID');
    return true;
}

function SetProcessPID(PID) {
    if (!EnsureProcessOverlay()) return;
    const Next = PID || '—';
    if (ProcessValue.textContent !== Next) ProcessValue.textContent = Next;
    const Overlay = ProcessValue.closest('.ProcessOverlay');
    const State = PID ? 'on' : 'off';
    if (Overlay && Overlay.dataset.state !== State) Overlay.dataset.state = State;
}

let LastMonitor = { Latency: null, Jitter: null, Loss: null };
let LastSampleAt = 0;
let LastBeatAt = 0;
let MonitorUnusable = false;

function SetMonitorValue(ID, Value, Color, Unit = ' ms') {
    const Element = GetElement(ID);
    const Next = (Value == null || Value === '—') ? '—' : Value + Unit;
    const NextColor = (Value == null || Value === '—') ? '' : Color(Value);
    if (Element.style.color !== NextColor) Element.style.color = NextColor;
    if (Element.textContent === Next) return;
    Element.style.opacity = '0.3';
    Element.textContent = Next;
    requestAnimationFrame(() => { Element.style.opacity = '1'; });
}

function ApplyMonitor(Data) {
    if (Data.Latency === LastMonitor.Latency && Data.Jitter === LastMonitor.Jitter && Data.Loss === LastMonitor.Loss) return;
    LastMonitor = { Latency: Data.Latency, Jitter: Data.Jitter, Loss: Data.Loss };
    SetMonitorValue('Latency', Data.Latency, LatencyColor);
    SetMonitorValue('Jitter', Data.Jitter, JitterColor);
    SetMonitorValue('Loss', Data.Loss, LossColor, '%');
}

let MonitorRequest = null;
function FetchMonitor() {
    if (!MonitorRequest) MonitorRequest = SampleMonitor().finally(() => { MonitorRequest = null; });
    return MonitorRequest;
}

let MonitorWarm = false;

async function SampleMonitor() {
    let Raw = '';
    let Cached = null;
    let PidRaw = '';
    let Fresh = false;
    const Attempts = MonitorWarm || typeof window.ksu?.exec !== 'function' ? 1 : 5;
    for (let Attempt = 0; Attempt < Attempts; Attempt++) {
        try {
            Raw = await exec(`rm -f ${Core}/.UIHidden; touch ${Core}/Daemon.pid; cat ${Core}/Data.json 2>/dev/null; echo '#PID'; cat ${Core}/Daemon.pid 2>/dev/null; true`, true, 5000);
        } catch (Err) { Log('Monitor', `read | ${Err || 'failed'}`); }
        const Split = Raw.lastIndexOf('#PID');
        const JsonRaw = (Split === -1 ? Raw : Raw.slice(0, Split)).trim();
        PidRaw = Split === -1 ? '' : Raw.slice(Split + 4).trim();
        Cached = null;
        if (JsonRaw) {
            try { Cached = JSON.parse(JsonRaw); }
            catch (Err) { Log('Monitor', `${Err || 'parse failed'}`); }
        }
        const Age = Cached && Cached.Timestamp ? Date.now() / 1000 - Cached.Timestamp : null;
        Fresh = Age != null && Age >= 0 && Age <= 30;
        if (Fresh) break;
        await Sleep(200);
    }
    MonitorWarm = true;
    LastSampleAt = performance.now();
    LastBeatAt = LastSampleAt;
    SetProcessPID(PidRaw);
    if (Cached && Cached.Latency != null && Fresh) {
        MonitorUnusable = false;
        ApplyMonitor(Cached);
        return;
    }
    if (!MonitorUnusable) {
        MonitorUnusable = true;
        Log('Monitor', Cached ? 'Data.json unusable' : 'Data.json missing', 'Debug');
    }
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
    },
    "Wi-Fi Force Low Latency Mode": {
        Label: 'Enable Wi-Fi Force Low Latency Mode', Icon: 'Wi-FiForceLowLatencyMode', Category: 'Gaming',
        Description: 'Enables Android built-in low-latency Wi-Fi mode, falling back to hi-perf mode when unsupported.',
        CheckCommand: `sh ${Service} check 'Wi-Fi Force Low Latency Mode'`,
        Expect: ['2', '3'], ONLabel: 'Enabled', OFFLabel: 'Disabled',
    },
    "Network Avoid Bad Wi-Fi & Mobile Data Always ON": {
        Label: 'Disable Network Avoid Bad Wi-Fi & Mobile Data Always ON', Icon: 'NetworkAvoidBadWi-Fi&MobileDataAlwaysON', Category: 'Gaming',
        Description: 'Keeps the phone on Wi-Fi even when the signal drops, and stops background mobile data from disrupting it.',
        CheckCommand: '[ "$(settings get global network_avoid_bad_wifi)" = "0" ] && [ "$(settings get global mobile_data_always_on)" = "0" ] && echo 0 || echo 1',
        Expect: '0', ONLabel: 'Disabled', OFFLabel: 'Enabled',
    },
    "BLE Scan Always Enabled": {
        Label: 'Disable BLE Scan Always Enabled', Icon: 'BLEScanAlwaysEnabled', Category: 'Gaming',
        Description: 'Reduces jitter and ping spikes when gaming on a 2.4 GHz Wi-Fi network.',
        CheckCommand: 'settings get global ble_scan_always_enabled', Expect: '0', ONLabel: 'Disabled', OFFLabel: 'Enabled',
    },
    "Wi-Fi Scan Throttle": {
        Label: 'Enable Wi-Fi Scan Throttle', Icon: 'Wi-FiScanThrottle', Category: 'Gaming',
        Description: 'Limits background Wi-Fi scanning to save battery and keep ping stable.',
        CheckCommand: 'settings get global wifi_scan_throttle_enabled', Expect: '1', ONLabel: 'Enabled', OFFLabel: 'Disabled',
    },
    "Optimize NetDev": {
        Label: 'Optimize NetDev', Icon: 'OptimizeNetworkDevice', Category: 'Multitasking',
        Description: 'Raises the kernel packet budget so networking keeps up during heavy multitasking.',
        Type: 'group', Children: ['NetDev Max Backlog', 'NetDev Budget + Budget Usecs'],
    },
    "NetDev Max Backlog": {
        Label: 'Max Backlog', Parent: 'Optimize NetDev', Type: 'select', Plain: true,
        Options: {
            1000: { Label: '1000' },
            2000: { Label: '2000' },
            4000: { Label: '4000' },
            8000: { Label: '8000' },
            10000: { Label: '10000' },
        },
        CheckCommand: `sh ${Service} check 'NetDev Max Backlog'`,
    },
    "NetDev Budget + Budget Usecs": {
        Label: 'Budget + Budget Usecs', Parent: 'Optimize NetDev', Type: 'select', Plain: true,
        Options: {
            '300+2000': { Label: '300 + 2000' },
            '600+4000': { Label: '600 + 4000' },
            '1200+8000': { Label: '1200 + 8000' },
        },
        CheckCommand: `sh ${Service} check 'NetDev Budget + Budget Usecs'`,
    },
    "TCP Slow Start After Idle": {
        Label: 'Disable TCP Slow Start After Idle', Icon: 'TCPSlowStartAfterIdle', Category: 'Multitasking',
        Description: 'Stops TCP from resetting after idle, so speed recovers right away.',
        CheckCommand: `sh ${Service} check 'TCP Slow Start After Idle'`, Expect: '0', ONLabel: 'Disabled', OFFLabel: 'Enabled',
    }
};

let TweakQueue = Promise.resolve();
let CurrentUnsupported = new Set();
const Preferences = new Map();
const BootLiveState = new Map();
const RuntimeState = { profile: '', package: '', applied: '' };
const BootSettings = new Map();
let BootStatus = null;
const SelectDevMaps = new Map(), SelectIfaces = new Map(), SelectChoices = new Map();
const SelectDirty = new Set(), SelectRefreshing = new Set(), PendingApplies = new Set();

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

let QdiscProbe = null;
async function ProbeSelect(Tweak) {
    const Keys = Object.keys(Tweak.Options);
    try {
        QdiscProbe ??= await CheckExec(`sh ${Service} probe-qdisc`);
        const Accepted = new Set(QdiscProbe.split('\n').map(S => S.trim()).filter(Boolean));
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
    if (SelectRefreshing.has(ID) || PendingApplies.has(ID)) return;
    SelectRefreshing.add(ID);
    try {
        const Tweak = Tweaks[ID];
        const LiveMap = Tweak.Plain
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

async function CheckTweaks() {
    const LiveState = new Map(), Unsupported = new Set(), SelectOptions = new Map();
    await Promise.all(Object.entries(Tweaks).map(async ([ID, Tweak]) => {
        if (!Tweak.CheckCommand) return;
        const Cmd = Tweak.CheckCommand;
        let Out;
        try {
            Out = BootLiveState.has(ID) ? BootLiveState.get(ID) : await CheckExec(Cmd);
            if (!Out) { Unsupported.add(ID); Log(`Check:${ID}`, `no output | cmd=${Cmd}`); return; }
            const Text = String(Out).trim();
            if (Tweak.Type === 'select') LiveState.set(ID, Tweak.Plain ? { all: Text } : ParseSelectOutput(ID, Out));
            else LiveState.set(ID, [].concat(Tweak.Expect).some(E => Text.split(/\s+/).includes(E)));
        } catch (Err) {
            Unsupported.add(ID);
            Log(`Check:${ID}`, `cmd=${Cmd} | ${Err || 'unknown error'}`);
            return;
        }
        if (Tweak.Type === 'select') {
            if (Tweak.Plain) return;
            try {
                const Choices = await ProbeSelect(Tweak);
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
    const Map = { ...(LiveMap || {}) };
    if (!Tweak.HasInterfaces) {
        const Stored = Preferences.get(ID);
        if (typeof Stored === 'string' && Stored) Map.all = Stored;
        return Map;
    }
    const Stored = Preferences.get(ID);
    let Found = false;
    if (typeof Stored === 'string' && Stored) {
        for (const Key of Object.keys(Map)) if (Key !== 'all') Map[Key] = Stored;
        Found = true;
    }
    for (const [Key, Value] of Preferences) {
        if (!Key.startsWith(ID + ':') || typeof Value !== 'string' || !Value) continue;
        const Dev = Key.slice(ID.length + 1);
        if (!Dev) continue;
        Map[Dev] = Value;
        Found = true;
    }
    if (Found) {
        const Computed = ComputeAll(ID, Map);
        Map.all = Computed || (typeof Stored === 'string' && Stored ? Stored : Map.all || '');
    }
    return Map;
}

function RecordSelectPreference(ID, Tweak, Value, Target) {
    if (Tweak.HasInterfaces && Target !== 'all') {
        Preferences.set(`${ID}:${Target}`, Value);
        return;
    }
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
        const Tweak = Tweaks[ID];
        if (Tweak && Tweak.Type === 'select') continue;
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

function SetSelectLocked(Select, Locked) {
    Select.classList.toggle('TweakSelectDisabled', Locked);
    Select.querySelector('.TweakSelectField').disabled = Locked;
}

function FillTweakSelect(Select, ID, Tweak, Value, Unsupported, Keys) {
    Select.id = 'Tweak-' + ID;
    Select.dataset.tweakId = ID;
    Select.dataset.target = 'all';
    const Menu = Select.querySelector('.TweakSelectMenu');
    Menu.replaceChildren(...Keys.map(Key => CreateSelectItem(Key, Tweak.Options[Key].Label)));
    SelectChoices.set(ID, Keys);
    UpdateSelectDisplay(Select, Tweak, Value);
    SetSelectLocked(Select, Unsupported || PendingApplies.has(ID));
    return Select;
}

function CreateTweakSelect(ID, Tweak, Value, Unsupported, Keys) {
    const Select = document.createElement('div');
    Select.className = 'TweakSelect';
    Select.innerHTML = `<button type="button" class="TweakSelectField" aria-haspopup="listbox" aria-expanded="false"><span class="TweakSelectValue"></span><svg class="TweakSelectChevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5z"/></svg></button><div class="TweakSelectMenu" hidden></div>`;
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
                const Keys = SelectOptions.get(ChildID) || Object.keys(Child.Options);
                Row.appendChild(CreateTweakSelect(ChildID, Child, DevMap.all || '—', Unsupported.has(ChildID), Keys));
                const ChildWarn = CreateWarn(ChildID);
                if (ChildWarn) Row.appendChild(ChildWarn);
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

            const DevMap = ReadDevMap(ID);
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

            const Keys = SelectOptions.get(ID) || Object.keys(Tweak.Options);
            FillTweakSelect(Select, ID, Tweak, DevMap.all || '—', Unsupported.has(ID), Keys);
            Container.appendChild(Card);
            continue;
        }
        Input.id = 'Tweak-' + ID;
        Input.setAttribute('aria-label', Tweak.Label || ID);
        const Known = DisplayState.has(ID);
        const Stored = DisplayState.get(ID);
        Input.checked = Known ? (Stored === true || Stored === 'ON') : false;
        Input.indeterminate = !Known;
        Input.disabled = Unsupported.has(ID);
        Input.dataset.tweakId = ID;
        Container.appendChild(Card);
    }
}

let TweaksRendered = false;
let TweaksLoading = null;
function RenderTweaks() {
    if (TweaksRendered) return Promise.resolve();
    if (TweaksLoading) return TweaksLoading;
    TweaksLoading = (async () => {
        const State = await CheckTweaks();
        if (TweaksRendered) return;
        RenderTweakCards(State);
        TweaksRendered = true;
    })().finally(() => { TweaksLoading = null; });
    return TweaksLoading;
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
    const PerInterface = IsSelect && !Tweak.Plain && Target !== 'all';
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
        if (IsSelect) RecordSelectPreference(ID, Tweak, Value, Target);
        else Preferences.set(ID, Value);
    }
    BootLiveState.delete(ID);
    if (Tweak.ONCommand) Log('Apply', `${ID} : ${Payload ? 'ON' : 'OFF'}`, 'Info');
    const TargetLabel = Target === 'all' ? T('All') : Target;
    const Scope = IsSelect && !Tweak.Plain ? ` (${TargetLabel})` : '';
    Toast(`${T(Tweak.Label || ID)}${Scope} > ${IsSelect ? Tweak.Options[Payload].Label : T(Payload ? Tweak.ONLabel : Tweak.OFFLabel)}`);

    TweakQueue = TweakQueue.then(async () => {
        try {
            const Out = await runShell(Command);
            if (Out.split('\n').some(Line => Line.startsWith('FAIL'))) throw new Error(Out);
            if (Out.split('\n').includes('SAVE_FAILED')) {
                Toast(T('Applied, but unable to save state'));
            }
            if (IsSelect) SelectDirty.add(ID);
        } catch (Err) {
            const Detail = IsSelect
                ? ` value=${Payload} target=${Target}`
                : ` state=${Payload ? 'ON' : 'OFF'}`;
            Log('TweakFail', `${ID}${Detail} | ${Err || 'unknown error'}`);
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

function UpdateLogLevelDisplay(Level) {
    UpdateSettingSelect('SettingLogLevel', Level);
}

async function ApplyLogLevel(Level) {
    const Field = document.querySelector('#SettingLogLevel .TweakSelectField');
    const Previous = LogLevel;
    Field.disabled = true;
    LogLevel = Level;
    UpdateLogLevelDisplay(Level);
    SyncLogBufferState();
    try {
        await exec(`sh ${Service} log_level ${Level}`);
        Toast(`${T('Log Level')} > ${Level}`);
    } catch (Err) {
        LogLevel = Previous;
        UpdateLogLevelDisplay(Previous);
        SyncLogBufferState();
        Log('LogLevel', `${Level} | ${Err || 'save failed'}`);
        Toast(T('Unable to save setting'));
    } finally {
        Field.disabled = false;
        Field.focus();
    }
}

function UpdateLogBufferDisplay(Size) {
    UpdateSettingSelect('SettingLogBuffer', Size);
}

function SetSelectDisabled(Select, Disabled) {
    if (!Select) return;
    Select.classList.toggle('TweakSelectDisabled', Disabled);
    Select.querySelector('.TweakSelectField').disabled = Disabled;
}

function SyncLogBufferState() {
    const Btn = document.getElementById('BtnExportLog');
    const Off = LogLevel === 'Off';
    SetSelectDisabled(document.getElementById('SettingLogBuffer'), Off);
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
    UpdateSettingSelect('SettingTheme', Name);
}

async function ApplyThemeSetting(Name) {
    const Field = document.querySelector('#SettingTheme .TweakSelectField');
    const Previous = Theme;
    Field.disabled = true;
    Theme = Name;
    ApplyTheme(Name);
    UpdateThemeDisplay(Name);
    try {
        await exec(`sh ${Service} theme ${Name}`);
        try { localStorage.setItem('VinNet_Theme', Name); } catch (e) { }
        Toast(`${T('Theme')} > ${Name}`);
    } catch (Err) {
        Log('Theme', `${Name} | ${Err || 'save failed'}`);
        Theme = Previous;
        ApplyTheme(Previous);
        UpdateThemeDisplay(Previous);
        Toast(T('Unable to save setting'));
    } finally {
        Field.disabled = false;
        Field.focus();
    }
}

function UpdateLanguageDisplay(Name) {
    UpdateSettingSelect('SettingLanguage', Name, LanguageLabel(Name));
}

function FillSelectMenu(Select, Values, Label = Value => Value) {
    const Menu = Select && Select.querySelector('.TweakSelectMenu');
    if (!Menu) return;
    Menu.replaceChildren(...Values.map(Value => CreateSelectItem(Value, Label(Value))));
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
        RelocalizeAppRows();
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
    let Saved = BootSettings.has('language') ? BootSettings.get('language') : null;
    if (Saved === null) {
        try { Saved = await exec(`sh ${Service} language`); }
        catch (Err) { Log('Language', `read | ${Err || 'failed'}`); }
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
    const Field = document.querySelector('#SettingLogBuffer .TweakSelectField');
    const Previous = LogBuffer;
    Field.disabled = true;
    LogBuffer = Size;
    UpdateLogBufferDisplay(Size);
    try {
        await exec(`sh ${Service} log_buffer ${Size}`);
        Toast(`${T('Log Buffer')} > ${Size}`);
    } catch (Err) {
        Log('LogBuffer', `${Size} | ${Err || 'save failed'}`);
        LogBuffer = Previous;
        UpdateLogBufferDisplay(Previous);
        Toast(T('Unable to save setting'));
    } finally {
        SyncLogBufferState();
        Field.focus();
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
        const Saved = BootSettings.has('theme') ? BootSettings.get('theme') : await exec(`sh ${Service} theme`);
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
    const ExportBtn = document.getElementById('BtnExportLog');
    if (typeof window.ksu?.exec !== 'function') {
        for (const ID of ['SettingLogLevel', 'SettingLogBuffer', 'SettingTheme', 'SettingLanguage']) {
            const Select = document.getElementById(ID);
            if (!Select) continue;
            SetSelectDisabled(Select, true);
            Select.dataset.current = '—';
            Select.querySelector('.TweakSelectValue').textContent = '—';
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

const Metadata = [
    ['MetadataID', 'ID'], ['MetadataName', 'Name'],
    ['MetadataAuthor', 'Author'], ['MetadataDescription', 'Description'],
];

function RenderMetadata(Data) {
    for (const [ID, Key] of Metadata) {
        const Element = GetElement(ID);
        if (Element) Element.textContent = (Data && Data[Key]) || '—';
    }
    const VersionElement = GetElement('MetadataVersion');
    if (!VersionElement) return;
    VersionElement.textContent = Data && Data.Version
        ? (Data.VersionCode ? `${Data.Version} (${Data.VersionCode})` : Data.Version)
        : '—';
}

const Links = [
    { Label: 'Repository', Href: 'https://github.com/Vinzz1234567890/VinNet', Icon: 'Repository', IconClass: 'ir-icon-github', Text: 'VinNet' },
    { Label: 'Channel', Href: 'https://t.me/VinzzRepository', Icon: 'Telegram', IconClass: 'ir-icon-telegram', Text: 'Vinzz Repository' },
    { Label: 'Feedback', Href: 'https://t.me/Vinzz1234567890', Icon: 'Telegram', IconClass: 'ir-icon-telegram', Text: 'Vinzz' },
];

function RenderLinks() {
    const Container = document.getElementById('LinkRows');
    const Template = document.getElementById('LinkRowTemplate');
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

const Profiles = {
    Apps: [], ByPackage: new Map(), Rows: new Map(), LoadedAt: 0, Loading: null, Query: '', Filter: 'user',
    Expanded: null, Selected: new Map(), Tokens: new Map(), Busy: false, Epoch: 0,
};
let ProfileQueue = Promise.resolve();
const AppCacheMs = 60000;
const AppCollator = new Intl.Collator(undefined, { sensitivity: 'base' });
const TransientPackages = new Set([
    'com.android.systemui',
    'com.android.permissioncontroller',
    'com.google.android.permissioncontroller',
    'com.android.inputmethod.latin',
]);
const AppRowTemplate = document.getElementById('AppRowTemplate');
let AppSearchTimer = 0;
let AppRenderToken = 0;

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
    if (Names != null && !Array.isArray(Names)) Names = null;
    const Bridge = Array.isArray(Names) && Names.length > 0;
    if (!Bridge) {
        if (typeof K.exec !== 'function') {
            Profiles.Apps = [];
            Profiles.ByPackage.clear();
            PruneAppRows();
            return;
        }
        const Out = await exec('pm list packages').catch(Err => { Log('Apps', `pm list | ${Err || 'failed'}`); return ''; });
        Names = PackageNames(Out);
    }
    Names = [...new Set((Names || []).filter(Name => typeof Name === 'string' && Name.includes('.')))];
    if (!Names.length) {
        Profiles.Apps = [];
        Profiles.ByPackage.clear();
        PruneAppRows();
        Log('Apps', 'no packages reported', 'Debug');
        return;
    }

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
        try {
            const Sys = ParseJSON(K.listPackages('system'));
            if (Array.isArray(Sys) && (Sys.length > 0 || Names.every(Pkg => Infos.get(Pkg)?.isSystem != null))) {
                SystemSet = new Set(Sys);
            }
        } catch (e) { }
    }
    if (!SystemSet && Names.some(Pkg => Infos.get(Pkg)?.isSystem == null)) {
        const Out = await exec('pm list packages -s').catch(() => '');
        SystemSet = new Set(PackageNames(Out));
    }

    Profiles.Apps = Names.map(Package => {
        const Info = Infos.get(Package) || {};
        const Label = Info.appLabel || Package;
        const System = Info.isSystem != null ? Boolean(Info.isSystem) : (SystemSet ? SystemSet.has(Package) : false);
        return {
            Package,
            Label,
            SearchLabel: Label.toLowerCase(),
            SearchPackage: Package.toLowerCase(),
            System,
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
    if (Row.dataset.choice === Active) return;
    Row.dataset.choice = Active;
    const Badge = Row.querySelector('.AppBadge');
    if (Badge) {
        const Show = Active !== 'None' && Row.dataset.settable !== 'false';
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

function AppRowFor(Package) {
    return Profiles.Rows.get(Package) || null;
}

function PruneAppRows() {
    for (const [Package, Row] of Profiles.Rows) {
        if (Profiles.ByPackage.has(Package)) continue;
        Row.remove();
        Profiles.Rows.delete(Package);
    }
}

function SyncProfileRows(Package) {
    const Row = AppRowFor(Package);
    const Focused = Row && Row.contains(document.activeElement) ? document.activeElement : null;
    RenderApps();
    if (Focused && Focused.isConnected) Focused.focus({ preventScroll: true });
}

function SetProfileBusy(Package, Busy) {
    const Group = AppRowFor(Package)?.querySelector('.AppProfileGroup');
    if (!Group) return;
    Group.toggleAttribute('data-saving', Busy);
    Group.setAttribute('aria-busy', Busy ? 'true' : 'false');
}

function AppLabelFor(Package) {
    return Profiles.ByPackage.get(Package)?.Label || Package;
}

function AppHasProfile(Package) {
    const Value = Profiles.Selected.get(Package);
    return Value === 'Gaming' || Value === 'Multitasking';
}

function CommitProfile(Package, Profile) {
    const Active = Profiles.Selected.get(Package) || 'None';
    if (Active === Profile) return;
    if (Profile === 'None') Profiles.Selected.delete(Package);
    else Profiles.Selected.set(Package, Profile);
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
        if (Profiles.Tokens.get(Package) === Token) {
            Profiles.Tokens.delete(Package);
            SetProfileBusy(Package, false);
        }
    });
}

function SetAppExpanded(Row, Open) {
    if (Row.classList.contains('AppOpen') === Open) return;
    Row.classList.toggle('AppOpen', Open);
    const Trigger = Row.querySelector('.AppTrigger');
    const Panel = Row.querySelector('.AppPanel');
    if (Trigger) Trigger.setAttribute('aria-expanded', Open ? 'true' : 'false');
    if (Panel) {
        Panel.inert = !Open;
        Panel.setAttribute('aria-hidden', Open ? 'false' : 'true');
    }
}

const AppSearchLimit = 30;
const AppRenderChunk = 30;

function CreateAppRow(App) {
    const Clone = AppRowTemplate.content.cloneNode(true);
    const Row = Clone.querySelector('.AppRow');
    Row.dataset.package = App.Package;
    Row.dataset.settable = App.Settable ? 'true' : 'false';
    const Icon = Row.querySelector('.AppIcon');
    const Fallback = Icon.querySelector('.AppIconFallback');
    Fallback.textContent = (App.Label || App.Package).charAt(0).toUpperCase();
    const Img = Icon.querySelector('img');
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
    return Row;
}

function RenderApps() {
    const Container = document.getElementById('AppList');
    if (!Container || !AppRowTemplate) return;
    const Token = ++AppRenderToken;
    const Query = Profiles.Query.trim().toLowerCase();
    const ShowSystem = Profiles.Filter === 'system';

    const ClearBtn = document.getElementById('AppSearchClear');
    if (ClearBtn) ClearBtn.hidden = !Profiles.Query.length;

    const Matches = Profiles.Apps
        .filter(App => App.System === ShowSystem && (!Query || App.SearchLabel.includes(Query) || App.SearchPackage.includes(Query)))
        .sort((A, B) => {
            const APrio = AppHasProfile(A.Package) ? 0 : 1;
            const BPrio = AppHasProfile(B.Package) ? 0 : 1;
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
    let Cursor = Container.firstElementChild;
    let Index = 0;
    const AppendChunk = () => {
        if (Token !== AppRenderToken) return;
        const End = Math.min(Index + AppRenderChunk, Visible.length);
        for (; Index < End; Index++) {
            const App = Visible[Index];
            let Row = Rows.get(App.Package);
            if (!Row) { Row = CreateAppRow(App); Rows.set(App.Package, Row); }
            if (Row === Cursor) Cursor = Cursor.nextElementSibling;
            else Container.insertBefore(Row, Cursor);
            SyncAppProfile(Row, Profiles.Selected.get(App.Package) || 'None');
            SetAppExpanded(Row, Profiles.Expanded === App.Package);
        }
        if (Index < Visible.length) {
            requestAnimationFrame(AppendChunk);
            return;
        }
        while (Cursor) {
            const Next = Cursor.nextElementSibling;
            Cursor.remove();
            Cursor = Next;
        }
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
        const PreferenceState = new Map(), LiveStateCache = new Map(), SettingState = new Map();
        const QdiscLines = [];
        let StatusValue = null;
        for (const Line of Raw.split('\n')) {
            if (Line.startsWith('STATUS:')) {
                StatusValue = Line.slice('STATUS:'.length).trim() || null;
                continue;
            }
            if (Line.startsWith('SETTING:')) {
                const Equal = Line.indexOf('=');
                if (Equal > 0) SettingState.set(Line.slice('SETTING:'.length, Equal), Line.slice(Equal + 1).trim());
                continue;
            }
            if (Line.startsWith('QDISC:')) {
                QdiscLines.push(Line.slice('QDISC:'.length));
                continue;
            }
            const At = Line.indexOf('=');
            if (At < 0) continue;
            const Key = Line.slice(0, At).trim();
            const Value = Line.slice(At + 1).trim();
            if (!Value) continue;
            if (Key.startsWith('STATE:')) {
                const Name = Key.slice('STATE:'.length);
                if (Name in RuntimeState) RuntimeState[Name] = Value;
            } else if (Key.startsWith('PREF:')) {
                PreferenceState.set(Key.slice('PREF:'.length), Value);
            } else if (Key.startsWith('LIVE:')) {
                LiveStateCache.set(Key.slice('LIVE:'.length), Value);
            }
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
    let Raw = '';
    try { Raw = await exec(`sh ${Service} profile get`); }
    catch (Err) { Log('Profiles', `sync | ${Err || 'failed'}`); return; }
    if (Profiles.Epoch !== Epoch) return;
    const Stored = new Map();
    for (const Line of Raw.split('\n')) {
        const At = Line.indexOf('=');
        if (At <= 0) continue;
        const Package = Line.slice(0, At).trim();
        const Profile = Line.slice(At + 1).trim();
        if (Package && (Profile === 'Gaming' || Profile === 'Multitasking')) Stored.set(Package, Profile);
    }
    const Pending = new Map(Profiles.Selected);
    Profiles.Selected.clear();
    for (const [Package, Profile] of Stored) Profiles.Selected.set(Package, Profile);
    for (const Package of Profiles.Tokens.keys()) {
        if (Pending.has(Package)) Profiles.Selected.set(Package, Pending.get(Package));
        else Profiles.Selected.delete(Package);
    }
}

async function LoadProfiles(Force = false) {
    if (Profiles.Loading) return Profiles.Loading;
    const Cached = !Force && Profiles.LoadedAt && performance.now() - Profiles.LoadedAt < AppCacheMs;
    Profiles.Loading = (async () => {
        if (!Cached) {
            Profiles.Busy = true;
            RenderApps();
        }
        await SyncProfiles();
        if (!Cached) {
            try { await LoadApps(); }
            catch (Err) { Log('Apps', `${Err || 'load failed'}`); }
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
        for (const Element of Row.querySelectorAll('[data-i18n]')) Element.textContent = T(Element.dataset.i18n);
    }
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

function LoadBanners() {
    const Pending = Array.from(document.querySelectorAll('.Banner[data-src]'));
    const Put = (Banner) => {
        if (!Banner || !Banner.dataset.src) return;
        Banner.src = Banner.dataset.src;
        delete Banner.dataset.src;
        DecodeImage(Banner);
    };
    const Next = () => {
        Put(Pending.shift());
        if (Pending.length) setTimeout(Next, 5000);
    };
    if (Pending.length) setTimeout(Next, 4000);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) Pending.splice(0).forEach(Put);
    });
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
        if (Event.target.matches('#PageTweaks Input[type="checkbox"]')) {
            ApplyTweak(Event.target.dataset.tweakId, Event.target.checked);
        }
    });

    document.addEventListener('click', async Event => {
        const TweakCard = Event.target.closest('.Card[data-tweak-id]');
        if (TweakCard && CurrentUnsupported.has(TweakCard.dataset.tweakId)) {
            Toast(T('Unsupported'));
            return;
        }

        const ExportBtn = Event.target.closest('#BtnExportLog');
        if (ExportBtn) {
            ExportLog();
            return;
        }

        const ClearBtn = Event.target.closest('#AppSearchClear');
        if (ClearBtn) {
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
            const Card = Chip.closest('.Card');
            if (!Card) return;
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
            CommitProfile(Package, Profile);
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
                Menu.setAttribute('role', 'listbox');
                for (const Option of Menu.querySelectorAll('.TweakSelectItem')) {
                    Option.setAttribute('role', 'option');
                    Option.setAttribute('aria-selected', Option.dataset.value === Select.dataset.current ? 'true' : 'false');
                }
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
            const Handler = SettingHandlers[Select.id];
            if (Handler) {
                if (Value !== Select.dataset.current) await Handler(Value);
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
        if (document.hidden) {
            MonitorWarm = false;
            StopLiveTicker();
            FlushLog();
            exec(`touch ${Core}/.UIHidden; true`, true).catch(() => { });
        }
        else {
            exec(`rm -f ${Core}/.UIHidden; true`, true).catch(() => { });
            StartLiveTicker();
            LiveTick();
            if (CurrentPageID === 'Profiles') LoadProfiles().catch(Err => Log('Apps', `refresh | ${Err || 'failed'}`));
        }
    });
}

function InitLayout() {
    EnsureProcessOverlay();
    RenderRows('MonitorRows', [['Latency', 'Latency'], ['Jitter', 'Jitter'], ['Loss', 'Loss']]);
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
        LoadTheme(),
        EnsureDaemon(),
        RenderLinks(),
        RenderTweaks(),
        LoadSettings(),
        DecodeImage(document.querySelector('#PageDashboard .Banner')),
        Sleep(300),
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
    RenderSettingOptions();
    ApplyStaticText();
    UpdateLanguageDisplay(Language);
    SetupEventListeners();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(Load, 100));
    else setTimeout(Load, 100);
}

Boot();