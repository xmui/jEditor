using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace JEditor;

// The window: jEditor's UI in a WebView2, served from the app folder at
// https://jeditor.example/. That origin must never change: jEditor's
// settings, recent orders and caches are stored under it.
sealed class MainForm : Form
{
    const string HostName = "jeditor.example";
    const string StartUrl = "https://" + HostName + "/index.html";

    readonly Options options;
    readonly Settings settings;
    readonly WebView2 web = new() { Dock = DockStyle.Fill };
    readonly Smoke? smoke;
    CoreWebView2 Core => web.CoreWebView2;

    // Opened once the page says it's ready (command line, smoke test)
    string? pendingFolder;

    bool fullScreen;
    FormWindowState stateBeforeFullScreen;

    // The page's color, behind it while it loads and as the window resizes
    Color background;

    // Settings → Window background: "mica", "acrylic" or "none", and
    // whether it's showing (Windows 11 22H2 or later, Transparency effects on)
    string backdrop = "none";
    bool backdropOn;
    bool transparencyEffects = Shell.TransparencyEffects();

    // Scanning (Scanner.cs): made when first used; one scan at a time
    Scanner? scanner;
    CancellationTokenSource? scanning;
    // Folder copies under way (a project onto a USB drive), by request id
    readonly Dictionary<long, CancellationTokenSource> copies = new();
    Scanner Scanners => scanner ??= new Scanner(options.FakeScanner);

    // Tethered shooting (Camera/Tether.cs): one camera at a time
    Camera.Tether? tether;

    FileSystemWatcher? watcher;
    System.Windows.Forms.Timer? reloadTimer;
    bool reloadPage;

    public int ExitCode { get; private set; }

    public MainForm(Options options)
    {
        this.options = options;
        AppWindows.Added(this);
        FormClosed += (_, _) => AppWindows.Closed(this);
        // Scan or Camera popped out from this window goes with it
        FormClosed += (_, _) => MiniForm.CloseFor(this);
        settings = options.SmokeDir is null ? Settings.Load() : new Settings();
        pendingFolder = options.Folder;
        backdrop = settings.Backdrop ?? "none";
        if (options.SmokeDir is not null) smoke = new Smoke(this, options.SmokeDir);

        Text = "jEditor";
        try { Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!); } catch (Exception) { }
        MinimumSize = new Size(480, 360);
        SetBackground(settings.Dark, null);
        Controls.Add(web);
        RestorePlacement();

        HandleCreated += (_, _) =>
        {
            Shell.SetDarkTitleBar(Handle, settings.Dark);
            ApplyBackdrop();
        };
        Microsoft.Win32.SystemEvents.UserPreferenceChanged += OnUserPreferenceChanged;
        FormClosed += (_, _) => Microsoft.Win32.SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged;
        Load += async (_, _) => await StartAsync();
        FormClosing += (_, e) =>
        {
            if (HoldClose(e.CloseReason)) { e.Cancel = true; return; }
            SavePlacement();
            scanning?.Cancel();
            tether?.Stop();
        };
        FormClosed += (_, _) => AnswerMayClose(true);
        FormClosed += (_, _) => scanner?.Dispose();
        Log.Line += LogLine;
        FormClosed += (_, _) => Log.Line -= LogLine;
    }

    // Closing while the page holds it (in Adjust or Paint: app/modes.js):
    // the page asks "Keep your changes?" and answers { type: 'closeWindow', ok }.
    // A page that doesn't hear it (closeHeard) in a few seconds doesn't hold
    // the window: closing again closes.
    bool holdClose, closeOk, closeHeard;
    // The page said it's ready since the last navigation (WatchReady)
    int navigations, readyAt = -1;
    DateTime closeAsked;

    bool HoldClose(CloseReason why)
    {
        if (!holdClose || closeOk || why != CloseReason.UserClosing || smoke is not null || web.CoreWebView2 is null) return false;
        if (closeAsked != default && !closeHeard && DateTime.UtcNow - closeAsked > TimeSpan.FromSeconds(5)) return false;
        if (closeAsked == default)
        {
            closeAsked = DateTime.UtcNow;
            Post(new { type = "closing" });
        }
        return true;
    }

    // The same question before an update, for every window: → false when the
    // answer is to stay. One that doesn't hear it in 5 s doesn't hold it up
    TaskCompletionSource<bool>? mayClose;

    public async Task<bool> MayCloseAsync()
    {
        if (IsDisposed || !holdClose || closeOk || smoke is not null || web.CoreWebView2 is null) return true;
        MiniForm.Restore(this);
        var answer = mayClose = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        if (closeAsked == default)
        {
            closeAsked = DateTime.UtcNow;
            Post(new { type = "closing" });
        }
        if (await Task.WhenAny(answer.Task, Task.Delay(5000)) != answer.Task && !closeHeard)
        {
            Log.Write("A window didn't answer whether it can close: closing it for the update");
            mayClose = null;
            return true;
        }
        return await answer.Task;
    }

    void AnswerMayClose(bool ok)
    {
        var answer = mayClose;
        mayClose = null;
        answer?.TrySetResult(ok);
    }

    public bool Working => copies.Count > 0 || scanning is not null;

    // The scan dock's Details: new log lines, sent on in small batches while
    // it shows ({ type: 'logLines', lines })
    bool followLog;
    readonly System.Collections.Concurrent.ConcurrentQueue<string> logLines = new();
    int logSending; // 1 while a batch is on its way

    void LogLine(string line)
    {
        if (!followLog) return;
        logLines.Enqueue(line);
        if (Interlocked.Exchange(ref logSending, 1) == 1) return;
        _ = Task.Delay(150).ContinueWith(_ =>
        {
            try
            {
                if (!IsDisposed && IsHandleCreated) { BeginInvoke(SendLogLines); return; }
            }
            catch (InvalidOperationException) { }
            logSending = 0;
        });
    }

    void SendLogLines()
    {
        Interlocked.Exchange(ref logSending, 0);
        var lines = new List<string>();
        while (logLines.TryDequeue(out var line)) lines.Add(line);
        // (Not to another page: Post would log that, and round it goes)
        if (lines.Count > 0 && followLog && web.CoreWebView2 is not null && IsOurs(Core.Source))
            Post(new { type = "logLines", lines });
    }

    async Task StartAsync()
    {
        try
        {
            var userData = options.UserDataDir
                ?? (smoke is not null ? Path.Combine(Path.GetTempPath(), "jEditor-smoke-" + Guid.NewGuid().ToString("N"))
                : Path.Combine(Shell.DataDir, "WebView2"));
            Log.Write($"Profile: {userData}; UI: {options.UiDir}{(options.Dev ? " (dev mode)" : "")}");
            var env = await AppWindows.Environment(userData);
            await web.EnsureCoreWebView2Async(env);

            Configure();
            await PrepareCacheAsync();
            if (options.Dev) await Core.AddScriptToExecuteOnDocumentCreatedAsync("window.__jeditorDev = true;");
            // The engine (Engine.cs): the bridge lists `engine` (and `engineHeic`
            // when it reads HEICs), the page asks it
            if (Engine.Available)
            {
                await Core.AddScriptToExecuteOnDocumentCreatedAsync(Engine.Heic ? "window.__jeditorEngine = { heic: true };" : "window.__jeditorEngine = true;");
                Engine.Serve(Core, "https://" + HostName);
            }
            await Core.AddScriptToExecuteOnDocumentCreatedAsync(ReadBridge());
            Core.SetVirtualHostNameToFolderMapping(HostName, options.UiDir!, CoreWebView2HostResourceAccessKind.Allow);
            if (options.Dev) WatchUi();
            smoke?.Start();
            Core.Navigate(StartUrl);
        }
        catch (Exception e)
        {
            Log.Write(e.ToString());
            // Closed while it was starting: nothing to say
            if (IsDisposed || Disposing) return;
            // A second window that couldn't start goes alone; the others stay
            if (AppWindows.All.Count(f => f != this && !f.IsDisposed) > 0)
            {
                Program.Fail(options, "This jEditor window couldn't start: " + e.Message);
                Close();
                return;
            }
            Program.Fail(options, "jEditor couldn't start: " + e.Message);
            Finish(70);
        }
    }

    // ---- Drives plugged in or taken out (USB orders) ----
    // Windows tells every window; the page is told once things settle

    // Any device (a scanner) plugged in or taken out: DBT_DEVNODES_CHANGED,
    // told to the page as devicesChanged (the scan dock's list)
    const int WM_DEVICECHANGE = 0x0219, DBT_DEVICEARRIVAL = 0x8000, DBT_DEVICEREMOVECOMPLETE = 0x8004, DBT_DEVNODES_CHANGED = 0x0007;
    System.Windows.Forms.Timer? drivesTimer, devicesTimer;

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCCALCSIZE && ownTitleBar && !fullScreen && m.WParam != IntPtr.Zero)
        {
            OwnTitleBarFrame(ref m);
            return;
        }
        if (m.Msg == WM_DEVICECHANGE && (m.WParam == DBT_DEVICEARRIVAL || m.WParam == DBT_DEVICEREMOVECOMPLETE))
        {
            if (drivesTimer is null)
            {
                drivesTimer = new System.Windows.Forms.Timer { Interval = 700 };
                drivesTimer.Tick += (_, _) =>
                {
                    drivesTimer.Stop();
                    if (web.CoreWebView2 is not null) Post(new { type = "drivesChanged" });
                };
            }
            drivesTimer.Stop();
            drivesTimer.Start();
        }
        if (m.Msg == WM_DEVICECHANGE && m.WParam == DBT_DEVNODES_CHANGED)
        {
            if (devicesTimer is null)
            {
                devicesTimer = new System.Windows.Forms.Timer { Interval = 1500 };
                devicesTimer.Tick += (_, _) =>
                {
                    devicesTimer.Stop();
                    if (web.CoreWebView2 is not null) Post(new { type = "devicesChanged" });
                };
            }
            devicesTimer.Stop();
            devicesTimer.Start();
        }
        base.WndProc(ref m);
    }

    // A disc put in or taken out: Windows doesn't always say (a blank disc
    // has no volume to arrive), so the drives are asked every 2 s, quickly
    // (Burn.DiscState), and the page told when that changes. Only with a
    // disc drive; nothing while burning
    System.Windows.Forms.Timer? discTimer;
    string? discState;
    bool discLooking;

    void WatchDiscs()
    {
        if (!DriveInfo.GetDrives().Any(d => d.DriveType == DriveType.CDRom)) return;
        discTimer = new System.Windows.Forms.Timer { Interval = 2000 };
        discTimer.Tick += async (_, _) =>
        {
            if (discLooking || Burn.Busy) return;
            discLooking = true;
            try
            {
                var now = await Task.Run(Burn.DiscState);
                if (discState is not null && now != discState && web.CoreWebView2 is not null) Post(new { type = "drivesChanged" });
                discState = now;
            }
            catch (Exception ex) { Log.Write("Discs: " + ex.Message); }
            finally { discLooking = false; }
        };
        discTimer.Start();
        FormClosed += (_, _) => discTimer.Dispose();
    }

    // jEditor closes: every window (the smoke test, an update)
    public void Finish(int code)
    {
        ExitCode = code;
        AppWindows.CloseAll(code);
    }

    // ---- For AppWindows ----

    public void CloseNow()
    {
        closeOk = true;
        if (IsHandleCreated) BeginInvoke(Close); else Close();
    }

    public void StartAt(Rectangle bounds)
    {
        StartPosition = FormStartPosition.Manual;
        WindowState = FormWindowState.Normal;
        Bounds = bounds;
    }

    public Options WindowOptions(string? folder) => options.ForWindow(folder);

    public void LeaveFullScreen()
    {
        if (fullScreen && web.CoreWebView2 is not null) _ = Core.ExecuteScriptAsync("document.fullscreenElement && document.exitFullscreen()");
        if (fullScreen) SetFullScreen(false);
    }

    public void PostIfReady(object message)
    {
        if (!IsDisposed && web.CoreWebView2 is not null) Post(message);
    }

    // What the page says it shows (its project and folders), for the other
    // windows' Move to
    public JsonNode? PageState { get; private set; }
    static int nextId = 1;
    public int Id { get; } = nextId++;

    // ---- WebView2 settings and events ----

    void Configure()
    {
        var s = Core.Settings;
        // Keys go to jEditor, not the browser: it uses Ctrl+F, Ctrl+Z, Ctrl+A,
        // Ctrl+, and more. Ctrl+wheel resizes grid tiles, so no page zoom.
        s.AreBrowserAcceleratorKeysEnabled = false;
        s.IsZoomControlEnabled = false;
        s.IsPinchZoomEnabled = false;
        s.IsSwipeNavigationEnabled = false;
        s.IsStatusBarEnabled = false;
        s.IsGeneralAutofillEnabled = false;
        s.IsPasswordAutosaveEnabled = false;
        s.AreDevToolsEnabled = options.Dev;
        s.AreHostObjectsAllowed = false;
        // A theme's own title bar moves the window by its app-region: drag
        // (double-click maximises, right-click is the window's menu)
        s.IsNonClientRegionSupportEnabled = true;

        Core.WebMessageReceived += OnMessage;
        Core.NavigationStarting += OnNavigationStarting;
        Core.NewWindowRequested += OnNewWindowRequested;
        Core.PermissionRequested += OnPermissionRequested;
        Core.ContextMenuRequested += OnContextMenuRequested;
        Core.ContainsFullScreenElementChanged += (_, _) => SetFullScreen(Core.ContainsFullScreenElement);
        Core.DocumentTitleChanged += (_, _) =>
        {
            if (!string.IsNullOrWhiteSpace(Core.DocumentTitle)) Text = Core.DocumentTitle;
        };
        WatchDiscs();
        Core.NavigationCompleted += (_, e) =>
        {
            if (e.IsSuccess)
            {
                if (IsOurs(Core.Source)) WatchReady(++navigations);
                return;
            }
            Log.Write($"Page failed to load: {e.WebErrorStatus}");
            smoke?.Fail($"page failed to load ({e.WebErrorStatus})");
        };
        Core.ProcessFailed += (_, e) =>
        {
            Log.Write($"WebView2 process failed: {e.ProcessFailedKind} {e.Reason}");
            smoke?.Fail($"WebView2 process failed ({e.ProcessFailedKind})");
            // The page's renderer crashed (out of memory on a huge project,
            // say): loaded again, instead of a blank window
            if (smoke is null && e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                BeginInvoke(() => { try { if (!IsDisposed) Core.Reload(); } catch (Exception ex) { Log.Write("Reload after crash: " + ex.Message); } });
        };
    }

    // The page loaded but hasn't said it's ready (bridge.js) after 10 s:
    // what it has, in the log (the owner's beta 154: the home page drawn,
    // nothing working, nothing logged). If it doesn't even answer, its
    // main thread is stuck
    async void WatchReady(int nav)
    {
        try
        {
            await Task.Delay(10000);
            if (IsDisposed || readyAt >= nav || nav != navigations) return;
            Log.Write("The page hasn't said it's ready after 10 s; asking it what it has");
            var ask = Core.ExecuteScriptAsync(
                "JSON.stringify({ state: document.readyState, app: typeof app, elements: typeof app !== 'undefined' && !!app.elements, " +
                "native: typeof window.JEditorNative, scripts: [...document.scripts].map(s => s.src.split('/').pop()).filter(Boolean).length, " +
                "loaded: performance.getEntriesByType('resource').filter(r => r.initiatorType === 'script').length, " +
                "missing: [...document.scripts].map(s => s.src).filter(src => src && !performance.getEntriesByName(src).length).map(src => src.split('/').pop()) })");
            var done = await Task.WhenAny(ask, Task.Delay(5000));
            if (done != ask) { Log.Write("The page doesn't answer: its main thread is busy (stuck in a script)"); return; }
            Log.Write("The page says: " + await ask);
        }
        catch (Exception e)
        {
            Log.Write("Asking the page what it has: " + e.Message);
        }
    }

    static bool IsOurs(string? uri) =>
        Uri.TryCreate(uri, UriKind.Absolute, out var u) && u.Scheme == Uri.UriSchemeHttps &&
        string.Equals(u.Host, HostName, StringComparison.OrdinalIgnoreCase);

    // Links leave the app: web and mail links open in the default browser or
    // mail app, and nothing else replaces jEditor in the window
    void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (IsOurs(e.Uri)) return;
        e.Cancel = true;
        OpenOutside(e.Uri);
    }

    void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        // Scan or Camera popped out (app/devdock.js): a small window of its
        // own, on top of every app (MiniForm)
        if (IsOurs(e.Uri) && e.Name.StartsWith("jeditor-mini-", StringComparison.Ordinal) && options.UiDir is not null)
        {
            MiniForm.Open(this, Core.Environment, e, HostName, options.UiDir, background);
            return;
        }
        e.Handled = true;
        if (!IsOurs(e.Uri)) OpenOutside(e.Uri);
    }

    static void OpenOutside(string uri)
    {
        if (Uri.TryCreate(uri, UriKind.Absolute, out var u) && u.Scheme is "http" or "https" or "mailto")
            Shell.OpenExternal(u.AbsoluteUri);
        else
            Log.Write($"Blocked navigation to {uri}");
    }

    // Editing folders: allowed without asking. A recent order reopened after
    // a restart, or a folder dragged in, asks for this.
    void OnPermissionRequested(object? sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        if (!IsOurs(e.Uri)) return;
        if (e.PermissionKind is CoreWebView2PermissionKind.FileReadWrite
            or CoreWebView2PermissionKind.ClipboardRead
            or CoreWebView2PermissionKind.MultipleAutomaticDownloads)
        {
            e.State = CoreWebView2PermissionState.Allow;
        }
        Log.Write($"Permission {e.PermissionKind}: {e.State}");
    }

    // jEditor has its own right-click menu. Where it doesn't, only text
    // boxes get one (cut, copy, paste); dev mode keeps the full menu.
    static readonly HashSet<string> TextMenuItems =
        new(StringComparer.OrdinalIgnoreCase) { "undo", "redo", "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll" };

    void OnContextMenuRequested(object? sender, CoreWebView2ContextMenuRequestedEventArgs e)
    {
        if (options.Dev) return;
        if (!e.ContextMenuTarget.IsEditable) { e.Handled = true; return; }
        var items = e.MenuItems;
        for (int i = items.Count - 1; i >= 0; i--)
        {
            if (items[i].Kind != CoreWebView2ContextMenuItemKind.Separator && !TextMenuItems.Contains(items[i].Name))
                items.RemoveAt(i);
        }
        // No separators at the ends or next to each other
        for (int i = items.Count - 1; i >= 0; i--)
        {
            bool sep = items[i].Kind == CoreWebView2ContextMenuItemKind.Separator;
            if (sep && (i == 0 || i == items.Count - 1 || items[i - 1].Kind == CoreWebView2ContextMenuItemKind.Separator))
                items.RemoveAt(i);
        }
        if (items.Count == 0) e.Handled = true;
    }

    // ---- Messages from the page (src/bridge.js) ----

    void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!IsOurs(e.Source)) return;
        JsonNode? msg;
        try { msg = JsonNode.Parse(e.WebMessageAsJson); }
        catch (JsonException) { return; }
        if (msg is null) return;

        switch (Str(msg, "type"))
        {
            case "pickFolder":
                // After this handler returns: the picker is modal
                var id = msg["id"]?.GetValue<long>() ?? 0;
                BeginInvoke(() =>
                {
                    // Whatever goes wrong, the page's picker gets an answer
                    try { PickFolder(id); }
                    catch (Exception ex)
                    {
                        Log.Write($"Folder picker failed: {ex.Message}");
                        try { Post(new { replyTo = id, cancelled = true }); } catch (Exception) { }
                    }
                });
                break;
            case "ready":
                readyAt = navigations;
                holdClose = closeHeard = false;
                closeAsked = default;
                AnswerMayClose(true); // (a page loaded afresh has nothing to keep)
                Log.Write($"jEditor {Str(msg, "version")} ready");
                // An update that didn't go in: the page offers it again (updates.js)
                if (smoke is null && Updater.Unfinished(options.UpdateFailedLog) is { } failed)
                {
                    Log.Write($"The update{(failed.Tag is null ? "" : " to " + failed.Tag)} didn't install: {failed.Reason ?? "no reason in its log"} ({failed.Log})");
                    Post(new { type = "updateFailed", tag = failed.Tag, reason = failed.Reason, log = failed.Log });
                }
                if (pendingFolder is string folder)
                {
                    pendingFolder = null;
                    OpenFolder(folder);
                }
                break;
            case "opened":
                Log.Write($"Opened {Str(msg, "name")}: {msg["count"]} photos");
                break;
            case "theme":
                SetBackground(msg["dark"]?.GetValue<bool>() ?? true, Str(msg, "background"));
                break;
            case "dev" when options.Dev:
                if (Str(msg, "action") == "reload") Core.Reload();
                else if (Str(msg, "action") == "devtools") Core.OpenDevToolsWindow();
                break;
            case "smoke":
                smoke?.Report(msg);
                break;
            case "dataDir":
            case "folderHandle":
            case "burners":
            case "burnList":
            case "pathsOf":
            case "recycle":
            case "restore":
            case "openPath":
            case "exists":
            case "checkUpdate":
            case "installUpdate":
            case "smokeCheck":
            case "scanners":
            case "scan":
            case "scanCaps":
            case "scannerSettings":
            case "scanPreview":
            case "cameras":
            case "tether":
            case "places":
            case "fonts":
            case "listDir":
            case "listProjects":
            case "makeFolder":
            case "renameFolder":
            case "countPhotos":
            case "eject":
            case "reveal":
            case "pickPath":
            case "showLog":
            case "logTail":
            case "backdrop":
            case "newWindow":
            case "split":
            case "windows":
            case "transfer":
            case "undoTransfer":
            case "burn":
            case "copyFolder":
            case "copyFolderTo":
            case "folderSize":
            case "moveFolder":
            case "cacheDir":
            case "setCacheDir":
            case "resetApp":
                var files = FilesOf(e);
                BeginInvoke(async () => await HandleRequestAsync(msg, files));
                break;
            case "state":
                PageState = msg;
                break;
            case "holdClose":
                holdClose = msg["on"]?.GetValue<bool>() ?? false;
                break;
            case "closeHeard":
                closeHeard = true;
                break;
            case "titleBar":
                var own = msg["on"]?.GetValue<bool>() ?? false;
                BeginInvoke(() => SetOwnTitleBar(own));
                break;
            case "window":
                var action = Str(msg, "action");
                BeginInvoke(() => WindowAction(action));
                break;
            case "closeWindow":
                closeAsked = default;
                closeHeard = false;
                // Asked for an update: it closes with the rest, or none does
                if (mayClose is not null) { AnswerMayClose(msg["ok"]?.GetValue<bool>() ?? false); break; }
                if (msg["ok"]?.GetValue<bool>() ?? false)
                {
                    closeOk = true;
                    BeginInvoke(Close);
                }
                break;
            case "cancelScan":
                scanning?.Cancel();
                break;
            case "cancelCopy":
                if (copies.TryGetValue(msg["copy"]?.GetValue<long>() ?? 0, out var copying)) copying.Cancel();
                break;
            case "cancelBurn":
                if (copies.TryGetValue(msg["burn"]?.GetValue<long>() ?? 0, out var burning)) burning.Cancel();
                break;
            case "showWindow":
                MiniForm.Restore(this);
                break;
            case "popSize":
                MiniForm.SizeFor(this, msg["w"]?.GetValue<int>() ?? 0, msg["h"]?.GetValue<int>() ?? 0);
                break;
            case "tetherShoot":
                tether?.Shoot();
                break;
            case "tetherLive":
                tether?.Live(msg["on"]?.GetValue<bool>() ?? false);
                break;
            case "tetherAck":
                tether?.FrameShown();
                break;
            case "tetherStop":
                tether?.Stop();
                break;
            case "tetherSet":
                if (tether is not null)
                {
                    if (msg["keepOnCard"] is JsonValue keep) tether.SetKeepOnCard(keep.GetValue<bool>());
                    if (TetherTarget(msg) is { } target) tether.SetTarget(target);
                }
                break;
            case "logWatch":
                followLog = msg["on"]?.GetValue<bool>() ?? false;
                if (!followLog) logLines.Clear();
                break;
            case "log":
                Log.Write($"page {Str(msg, "level")}: {Str(msg, "text")}");
                break;
            case "dragOut":
            {
                // Photos dragged out of jEditor as files (folders.js: dragOut)
                var paths = (msg["paths"] as JsonArray ?? []).Select(p => (string?)p ?? "")
                    .Where(p => Path.IsPathFullyQualified(p) && File.Exists(p)).ToArray();
                var picture = Str(msg, "icon");
                if (paths.Length > 0) BeginInvoke(() => DragPhotos(paths, picture));
                else Post(new { type = "photoDragEnd" });
                break;
            }
        }
    }

    // The system's own drag of photos, as files: to Explorer, the desktop
    // or another app, and back into jEditor (every window hears their paths
    // first, and that it's over). Copies only: dropped in Explorer, they're
    // never taken out of the project. Only while the button is still held,
    // as the page asked when the drag began. Its picture is the stack of
    // their thumbnails (a PNG data URL: DragOut.cs), inside jEditor too, as
    // the page's own drag is called off. No picture, or one the shell won't
    // have: the plain drag, so there's always a drag that drops
    internal bool? Dragged; // how the last one ended (the smoke test asks)

    void DragPhotos(string[] paths, string? icon)
    {
        if ((Control.MouseButtons & MouseButtons.Left) == 0)
        {
            Post(new { type = "photoDragEnd" });
            return;
        }
        AppWindows.PostAll(new { type = "photoDrag", paths });
        try
        {
            var data = WithPicture(paths, icon);
            var took = data is not null ? DragOut.Run(data) : web.DoDragDrop(DragOutData(paths), DragDropEffects.Copy) != DragDropEffects.None;
            Log.Write($"Dragged {paths.Length} photo(s) out{(data is null ? ", without their picture" : "")}: {(took ? "taken where they were dropped" : "not taken")}");
            Dragged = took;
        }
        catch (Exception ex)
        {
            Log.Write($"Dragging photos out: {ex.Message}");
        }
        finally
        {
            AppWindows.PostAll(new { type = "photoDragEnd" });
        }
    }

    // The files with their picture, ready to drag → null if it can't be made
    internal static System.Runtime.InteropServices.ComTypes.IDataObject? WithPicture(string[] paths, string? icon)
    {
        const string png = "data:image/png;base64,";
        if (icon is null || !icon.StartsWith(png, StringComparison.Ordinal)) return null;
        try
        {
            using var stream = new MemoryStream(Convert.FromBase64String(icon[png.Length..]));
            using var picture = new Bitmap(stream);
            var data = DragOut.Files(paths);
            DragOut.SetPicture(data, picture);
            return data;
        }
        catch (Exception ex)
        {
            Log.Write($"No picture for the drag: {ex.Message}");
            return null;
        }
    }

    // What the plain drag carries: the files, as Explorer takes them (CF_HDROP)
    internal static DataObject DragOutData(string[] paths)
    {
        var data = new DataObject();
        data.SetData(DataFormats.FileDrop, paths);
        return data;
    }

    // Files the page sent along (chrome.webview.postMessageWithAdditionalObjects,
    // only for Files dropped from Explorer): the paths on disk behind them
    static List<string?> FilesOf(CoreWebView2WebMessageReceivedEventArgs e)
    {
        var paths = new List<string?>();
        try
        {
            if (e.AdditionalObjects is null) return paths;
            foreach (var o in e.AdditionalObjects) paths.Add((o as CoreWebView2File)?.Path);
        }
        catch (Exception x)
        {
            Log.Write("Couldn't read the files sent: " + x.Message);
        }
        return paths;
    }

    // ---- Requests from the page, answered with { replyTo: id, ... } ----

    // Photos sent to the Recycle Bin this session: what Ctrl+Z can put back
    readonly Dictionary<string, (string bin, string original)> recycled = new();

    async Task HandleRequestAsync(JsonNode msg, List<string?> files)
    {
        var id = msg["id"]?.GetValue<long>() ?? 0;
        try
        {
            switch (Str(msg, "type"))
            {
                case "dataDir":
                {
                    Shell.MakeOrdersDir();
                    var handle = FolderHandle(Shell.OrdersDir);
                    Reply(id, handle is null ? new { error = "no storage" } : new { path = Shell.OrdersDir }, handle);
                    break;
                }
                case "folderHandle":
                {
                    // A folder by its path, to write into (a project copied
                    // onto a drive gets its data; a card's photos are read)
                    var path = Str(msg, "path") ?? "";
                    var handle = Path.IsPathFullyQualified(path) && Directory.Exists(path) ? FolderHandle(path) : null;
                    Reply(id, handle is null ? new { error = "That folder isn't there" } : new { path }, handle);
                    break;
                }
                case "pathsOf":
                    Reply(id, new { paths = files });
                    break;
                case "recycle":
                {
                    // Photos in the order folders the page has, by path
                    var paths = (msg["paths"] as JsonArray ?? []).Select(p => (string?)p ?? "").ToList();
                    var ok = paths.Where(p => Path.IsPathFullyQualified(p) && File.Exists(p)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
                    var results = await RecycleBin.RecycleAsync(ok, Handle);
                    var byPath = results.ToDictionary(r => r.Path, StringComparer.OrdinalIgnoreCase);
                    int sent = 0;
                    var answer = paths.Select(p =>
                    {
                        if (!byPath.TryGetValue(p, out var r)) return (object)new { gone = true };
                        if (r.NoBin) return new { noBin = true };
                        if (r.BinPath is null) return new { error = r.Error ?? "not deleted" };
                        var token = Guid.NewGuid().ToString("N");
                        recycled[token] = (r.BinPath, r.Path);
                        sent++;
                        return new { token };
                    }).ToList();
                    Log.Write($"Recycled {sent} of {paths.Count}");
                    Reply(id, new { results = answer });
                    break;
                }
                case "restore":
                {
                    var tokens = (msg["tokens"] as JsonArray ?? []).Select(t => (string?)t ?? "").ToList();
                    var answer = tokens.Select(t =>
                    {
                        if (!recycled.TryGetValue(t, out var r)) return (object)new { error = "not deleted in this session" };
                        var error = RecycleBin.Restore(r.bin, r.original);
                        if (error is not null) return new { error };
                        recycled.Remove(t);
                        return new { ok = true };
                    }).ToList();
                    Reply(id, new { results = answer });
                    break;
                }
                case "openPath":
                {
                    var path = Str(msg, "path");
                    var there = path is not null && Directory.Exists(path);
                    // Open in another window already: that one comes forward
                    if (there && AppWindows.ShowOpen(path!, this)) { Reply(id, new { ok = true, elsewhere = true }); break; }
                    if (there) OpenFolder(path!);
                    Reply(id, new { ok = there });
                    break;
                }
                case "exists":
                {
                    var paths = (msg["paths"] as JsonArray ?? []).Select(p => (string?)p ?? "").ToList();
                    // Off the window's thread: a network drive that's gone takes a while to say so
                    var exists = await Task.Run(() => paths.Select(p => p != "" && Directory.Exists(p)).ToList());
                    Reply(id, new { exists });
                    break;
                }
                case "checkUpdate":
                {
                    var latest = await Updater.LatestAsync((bool?)msg["beta"] == true);
                    pendingUpdate = latest;
                    Reply(id, new
                    {
                        current = Updater.CurrentTag,
                        tag = latest.Tag,
                        version = latest.Version,
                        notes = latest.Notes,
                        size = latest.Size,
                        newer = Updater.IsNewer(latest.Tag, Updater.CurrentTag)
                    });
                    break;
                }
                case "places":
                {
                    var drives = await Task.Run(Places.Drives);
                    // A disc in a drive: blank, open or closed, and its room (Burn.cs)
                    if (drives.Any(d => d.Kind == "cd"))
                    {
                        try { drives = Places.WithDiscs(drives, await Burn.RunAsync(Burn.Burners)); }
                        catch (Exception ex) { Log.Write("Places: discs: " + ex.Message); }
                    }
                    Reply(id, new
                    {
                        drives = drives.Select(d => new { path = d.Path, name = d.Name, kind = d.Kind, label = d.Label, total = d.Total, free = d.Free, media = d.Media, blank = d.Blank, open = d.Open, flash = d.Flash, id = d.Id }),
                        home = Places.Home().Select(h => new { name = h.Name, path = h.Path })
                    });
                    break;
                }
                case "fonts":
                {
                    // The installed families, as Paint's Text tool lists them
                    var fonts = await Task.Run(() =>
                    {
                        using var installed = new System.Drawing.Text.InstalledFontCollection();
                        return installed.Families.Select(f => f.Name).ToArray();
                    });
                    Reply(id, new { fonts });
                    break;
                }
                case "listDir":
                {
                    var path = Str(msg, "path") ?? "";
                    if (!Path.IsPathFullyQualified(path)) { Reply(id, new { error = "Not a folder" }); break; }
                    var l = await Task.Run(() => Places.List(path));
                    Reply(id, new
                    {
                        path = l.Path,
                        name = l.Name,
                        parent = l.Parent,
                        folders = l.Folders.Select(f => new { name = f.Name, path = f.Path }),
                        photos = l.Photos,
                        more = l.More
                    });
                    break;
                }
                case "listProjects":
                {
                    var path = Str(msg, "path") ?? "";
                    if (!Path.IsPathFullyQualified(path)) { Reply(id, new { error = "Not a folder" }); break; }
                    var list = await Task.Run(() => Projects.List(path));
                    Reply(id, new { projects = list.Select(p => new { name = p.Name, path = p.Path, modified = new DateTimeOffset(p.Modified).ToUnixTimeMilliseconds() }) });
                    break;
                }
                case "makeFolder":
                {
                    // A new project: a folder in the projects folder
                    var parent = Str(msg, "parent") ?? "";
                    var name = (Str(msg, "name") ?? "").Trim();
                    if (!Path.IsPathFullyQualified(parent) || !Directory.Exists(parent)) { Reply(id, new { error = "The projects folder isn't there" }); break; }
                    if (FolderRename.NameProblem(name) is { } problem) { Reply(id, new { error = problem }); break; }
                    var path = Path.Combine(parent, name);
                    if (Directory.Exists(path) || File.Exists(path)) { Reply(id, new { error = $"There's already a {name} there" }); break; }
                    Directory.CreateDirectory(path);
                    Log.Write($"New project: {path}");
                    Reply(id, new { path });
                    break;
                }
                case "renameFolder":
                {
                    // A project or folder renamed, its stored data with it
                    var path = Str(msg, "path") ?? "";
                    var name = (Str(msg, "name") ?? "").Trim();
                    if (!Path.IsPathFullyQualified(path)) { Reply(id, new { error = "Not a folder" }); break; }
                    if (FolderRename.NameProblem(name) is { } problem) { Reply(id, new { error = problem }); break; }
                    try { Reply(id, new { path = await Task.Run(() => FolderRename.Rename(path, name)) }); }
                    catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                    {
                        Log.Write($"Rename {path} failed: {e.Message}");
                        Reply(id, new { error = e is UnauthorizedAccessException || e.HResult == unchecked((int)0x80070020) ? "Windows wouldn't rename it: something has a file in it open (Explorer, another program, another jEditor window)" : e.Message });
                    }
                    break;
                }
                case "countPhotos":
                {
                    var paths = (msg["paths"] as JsonArray ?? []).Select(p => (string?)p ?? "").ToList();
                    var counts = await Task.Run(() => paths.AsParallel().AsOrdered().WithDegreeOfParallelism(4)
                        .Select(p => Path.IsPathFullyQualified(p) ? Projects.Count(p) : -1).ToList());
                    Reply(id, new { counts, limit = Projects.Limit });
                    break;
                }
                case "eject":
                {
                    var path = Str(msg, "path") ?? "";
                    var why = Path.IsPathFullyQualified(path) ? await Projects.EjectAsync(path) : "Not a drive";
                    Log.Write($"Eject {path}: {why ?? "done"}");
                    Reply(id, why is null ? new { ok = true } : new { ok = false, error = why });
                    break;
                }
                case "reveal":
                {
                    var path = Str(msg, "path") ?? "";
                    var ok = Path.IsPathFullyQualified(path) && Directory.Exists(path);
                    if (ok) Projects.Reveal(path);
                    Reply(id, new { ok });
                    break;
                }
                case "newWindow":
                {
                    var path = Str(msg, "path");
                    if (path is not null && !(Path.IsPathFullyQualified(path) && Directory.Exists(path))) { Reply(id, new { error = "That folder isn't there" }); break; }
                    if (path is not null && AppWindows.ShowOpen(path, null)) { Reply(id, new { ok = true, elsewhere = true }); break; }
                    AppWindows.Open(options.ForWindow(path), this);
                    Reply(id, new { ok = true });
                    break;
                }
                case "split":
                    AppWindows.Split(this);
                    Reply(id, new { ok = true });
                    break;
                case "windows":
                {
                    var others = AppWindows.All.Where(f => f != this && f.PageState is not null && Str(f.PageState, "path") is not null)
                        .Select(f => new { id = f.Id, name = Str(f.PageState!, "name"), path = Str(f.PageState!, "path"), folders = f.PageState!["folders"]?.DeepClone() })
                        .ToList();
                    Reply(id, new { windows = others });
                    break;
                }
                case "transfer":
                {
                    var paths = (msg["paths"] as JsonArray ?? []).Select(p => (string?)p ?? "").Where(Path.IsPathFullyQualified).ToList();
                    var dest = Str(msg, "dest") ?? "";
                    if (!Path.IsPathFullyQualified(dest)) { Reply(id, new { error = "Not a folder" }); break; }
                    var copy = msg["copy"]?.GetValue<bool>() ?? false;
                    var items = await Task.Run(() => Transfer.Run(paths, dest, copy));
                    Log.Write($"{(copy ? "Copied" : "Moved")} {items.Count(i => i.To is not null)} of {items.Count} into {dest}");
                    Reply(id, new { items = items.Select(i => new { from = i.From, to = i.To, error = i.Error }) });
                    AppWindows.PostAll(new { type = "filesChanged" });
                    break;
                }
                case "burners":
                {
                    // The disc burners and what's in them (Burn.cs)
                    var burners = await Burn.RunAsync(Burn.Burners);
                    Reply(id, new { burners = burners.Select(b => b.Json) });
                    break;
                }
                case "burnList":
                {
                    // The project's files and sizes, for splitting it across discs
                    var folder = Str(msg, "path") ?? "";
                    if (!Path.IsPathFullyQualified(folder)) { Reply(id, new { error = "Not a folder" }); break; }
                    try
                    {
                        var onDisc = await Task.Run(() => Burn.Files(folder));
                        Reply(id, new { files = onDisc.Select(f => new { rel = f.Rel, bytes = f.Bytes }) });
                    }
                    catch (Exception ex) { Reply(id, new { error = ex.Message }); }
                    break;
                }
                case "burn":
                {
                    // One disc: a project, or its share of it (items), onto
                    // the disc in a burner, with how far it's got as it goes
                    // ('burnProgress': stage, done, total). Stopped by cancelBurn
                    var folder = Str(msg, "path") ?? "";
                    var burner = Str(msg, "burner") ?? "";
                    if (!Path.IsPathFullyQualified(folder) || burner.Length == 0) { Reply(id, new { error = "Not a folder" }); break; }
                    var job = new Burn.Job(burner, folder,
                        (msg["items"] as JsonArray)?.Select(i => (string?)i ?? "").Where(i => i.Length > 0).ToArray(),
                        Str(msg, "label") ?? "",
                        msg["close"]?.GetValue<bool>() ?? true,
                        Str(msg, "speed") ?? "best",
                        msg["verify"]?.GetValue<bool>() ?? false,
                        msg["eject"]?.GetValue<bool>() ?? true,
                        msg["erase"]?.GetValue<bool>() ?? false);
                    using var cancel = new CancellationTokenSource();
                    copies[id] = cancel;
                    try
                    {
                        var r = await Burn.RunWriteAsync(() => Burn.Write(job, (stage, done, total) =>
                            BeginInvoke(() => Post(new { type = "burnProgress", burn = id, stage, done, total })), cancel.Token));
                        Log.Write($"Burned {folder} ({r.Bytes} bytes{(r.Checked ? $", checked: {r.Different.Count} different" : r.NotChecked is null ? "" : $", not checked: {r.NotChecked}")})");
                        Reply(id, new { ok = true, bytes = r.Bytes, @checked = r.Checked, different = r.Different, notChecked = r.NotChecked });
                    }
                    catch (OperationCanceledException)
                    {
                        Log.Write($"Stopped burning {folder}");
                        Reply(id, new { cancelled = true });
                    }
                    catch (Exception ex)
                    {
                        Log.Write($"Couldn't burn {folder}: {ex.Message}");
                        Reply(id, new { error = ex.Message });
                    }
                    finally { copies.Remove(id); }
                    AppWindows.PostAll(new { type = "drivesChanged" }); // what's on the disc now
                    break;
                }
                case "copyFolderTo":
                {
                    // A whole folder into several others at once (onto several
                    // USB drives): each one's progress, and how each went
                    var from = Str(msg, "path") ?? "";
                    var dests = (msg["dests"] as JsonArray ?? []).Select(p => (string?)p ?? "").ToArray();
                    if (!Path.IsPathFullyQualified(from) || dests.Length == 0 || !dests.All(p => Path.IsPathFullyQualified(p))) { Reply(id, new { error = "Not a folder" }); break; }
                    using var cancel = new CancellationTokenSource();
                    copies[id] = cancel;
                    try
                    {
                        var results = await Task.Run(() => FolderCopy.RunMany(from, dests, (i, done, total) =>
                            BeginInvoke(() => Post(new { type = "copyProgress", copy = id, done, total, i })), cancel.Token));
                        foreach (var r in results) Log.Write(r.Error is null ? $"Copied {from} to {r.To}" : $"Couldn't copy {from} to {r.Parent}: {r.Error}");
                        Reply(id, new { results = results.Select(r => new { to = r.To, error = r.Error }).ToArray() });
                    }
                    catch (OperationCanceledException) { Reply(id, new { cancelled = true }); }
                    catch (Exception ex)
                    {
                        Log.Write($"Couldn't copy {from}: {ex.Message}");
                        Reply(id, new { error = ex.Message });
                    }
                    finally { copies.Remove(id); }
                    AppWindows.PostAll(new { type = "drivesChanged" }); // free space
                    break;
                }
                case "copyFolder":
                {
                    // A whole folder into another (onto a USB drive), with
                    // how far it's got as it goes ('copyProgress')
                    var from = Str(msg, "path") ?? "";
                    var dest = Str(msg, "dest") ?? "";
                    if (!Path.IsPathFullyQualified(from) || !Path.IsPathFullyQualified(dest)) { Reply(id, new { error = "Not a folder" }); break; }
                    using var cancel = new CancellationTokenSource();
                    copies[id] = cancel;
                    try
                    {
                        var to = await Task.Run(() => FolderCopy.Run(from, dest, (done, total) =>
                            BeginInvoke(() => Post(new { type = "copyProgress", copy = id, done, total })), cancel.Token));
                        Log.Write($"Copied {from} to {to}");
                        Reply(id, new { to });
                        AppWindows.PostAll(new { type = "drivesChanged" }); // free space
                    }
                    catch (OperationCanceledException) { Reply(id, new { cancelled = true }); }
                    catch (Exception ex)
                    {
                        Log.Write($"Couldn't copy {from} to {dest}: {ex.Message}");
                        Reply(id, new { error = ex.Message });
                    }
                    finally { copies.Remove(id); }
                    break;
                }
                case "folderSize":
                {
                    // What's in a folder that a move would take, and the
                    // room where it would go (folderMove)
                    var path = Str(msg, "path") ?? "";
                    var dest = Str(msg, "dest");
                    if (!Path.IsPathFullyQualified(path)) { Reply(id, new { error = "Not a folder" }); break; }
                    var size = await Task.Run(() => FolderMove.Size(path));
                    var room = dest is not null && Path.IsPathFullyQualified(dest) ? FolderMove.Space(dest, path) : null;
                    var refused = dest is not null && Path.IsPathFullyQualified(dest) ? FolderMove.Refuse(path, dest) : null;
                    Reply(id, new
                    {
                        folders = size.Folders, files = size.Files, bytes = size.Bytes,
                        free = room?.Free, drive = room?.Drive, sameDrive = room?.SameDrive, refused
                    });
                    break;
                }
                case "moveFolder":
                {
                    // Everything in a folder into another: copied, checked
                    // and only then removed ('moveProgress' as it goes)
                    var from = Str(msg, "path") ?? "";
                    var dest = Str(msg, "dest") ?? "";
                    if (!Path.IsPathFullyQualified(from) || !Path.IsPathFullyQualified(dest)) { Reply(id, new { error = "Not a folder" }); break; }
                    using var cancel = new CancellationTokenSource();
                    copies[id] = cancel;
                    try
                    {
                        var r = await Task.Run(() => FolderMove.Run(from, dest, (done, total, moved) =>
                            BeginInvoke(() => Post(new { type = "copyProgress", copy = id, done, total, moved })), cancel.Token));
                        Log.Write($"Moved {r.Moved} from {from} to {dest}{(r.Error is null ? "" : ": " + r.Error)}");
                        Reply(id, new { moved = r.Moved, left = r.Left, error = r.Error, stopped = r.Stopped });
                        AppWindows.PostAll(new { type = "drivesChanged" }); // free space
                    }
                    catch (Exception ex)
                    {
                        Log.Write($"Couldn't move {from} to {dest}: {ex.Message}");
                        Reply(id, new { moved = 0, error = ex.Message });
                    }
                    finally { copies.Remove(id); }
                    break;
                }
                case "cacheDir":
                    Reply(id, new { path = Shell.OrdersDir, chosen = Shell.CacheDir is not null });
                    break;
                case "resetApp":
                {
                    // Settings → Troubleshooting (app/reset.js, AppReset.cs):
                    // the browser's caches, for Reset jEditor this app's own
                    // files, then jEditor again. The page's storage isn't
                    // wiped here: the page has removed what goes
                    var full = msg["full"]?.GetValue<bool>() ?? false;
                    try
                    {
                        await Core.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache
                            | CoreWebView2BrowsingDataKinds.CacheStorage | CoreWebView2BrowsingDataKinds.ServiceWorkers);
                    }
                    catch (Exception ex) { Log.Write($"Reset: the browser's caches weren't cleared: {ex.Message}"); }
                    if (full && smoke is null) AppReset.Forget();
                    Log.Write(full ? "Reset jEditor: starting again" : "Cleared the cache: starting again");
                    Reply(id, new { ok = smoke is null });
                    if (smoke is null) AppReset.Restart();
                    break;
                }
                case "setCacheDir":
                {
                    // The cache folder chosen in Settings → Projects: its
                    // own "jEditor cache" folder inside it, from now on
                    var chosen = Str(msg, "path");
                    if (chosen is not null)
                    {
                        if (!Path.IsPathFullyQualified(chosen) || !Directory.Exists(chosen)) { Reply(id, new { error = "That folder isn't there" }); break; }
                        // WebView2 won't let the page write there (Shell.StoreDir)
                        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData).TrimEnd('\\');
                        if (Path.GetFullPath(chosen).StartsWith(local, StringComparison.OrdinalIgnoreCase)) { Reply(id, new { error = "jEditor can't keep its cache in AppData\\Local. Choose another folder." }); break; }
                    }
                    Shell.CacheDir = chosen is null ? null : Shell.CacheIn(chosen);
                    Shell.MakeOrdersDir();
                    if (smoke is null) Settings.Update(s => s.CacheDir = Shell.CacheDir);
                    Log.Write($"The cache folder is now {Shell.OrdersDir}");
                    Reply(id, new { path = Shell.OrdersDir });
                    break;
                }
                case "undoTransfer":
                {
                    var pairs = (msg["items"] as JsonArray ?? []).Select(i => ((string?)i?["from"] ?? "", (string?)i?["to"] ?? ""))
                        .Where(p => Path.IsPathFullyQualified(p.Item1) && Path.IsPathFullyQualified(p.Item2)).ToList();
                    var errors = await Transfer.UndoAsync(pairs, msg["copy"]?.GetValue<bool>() ?? false, Handle);
                    Reply(id, new { errors });
                    AppWindows.PostAll(new { type = "filesChanged" });
                    break;
                }
                case "showLog":
                {
                    var log = Log.Default();
                    var ok = File.Exists(log);
                    if (ok) Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{log}\"") { UseShellExecute = true });
                    Reply(id, new { ok });
                    break;
                }
                case "logTail":
                    Reply(id, new { lines = Log.Recent(), file = Log.Default() });
                    break;
                case "backdrop":
                    backdrop = Str(msg, "kind") ?? "none";
                    ApplyBackdrop();
                    if (smoke is null) Settings.Update(s => s.Backdrop = backdrop);
                    Reply(id, BackdropState());
                    break;
                case "pickPath":
                {
                    using var dialog = new FolderBrowserDialog
                    {
                        Description = Str(msg, "title") ?? "Choose a folder",
                        UseDescriptionForTitle = true,
                        ShowNewFolderButton = true,
                    };
                    var start = Str(msg, "start");
                    if (start is not null && Directory.Exists(start)) dialog.InitialDirectory = start;
                    Reply(id, dialog.ShowDialog(this) == DialogResult.OK && !string.IsNullOrEmpty(dialog.SelectedPath)
                        ? new { path = dialog.SelectedPath } : new { cancelled = true });
                    break;
                }
                case "scanners":
                {
                    var (devices, problems) = await Scanners.ListAsync();
                    Reply(id, new { devices = devices.Select(d => new { id = d.Id, name = d.Name, driver = d.Driver, found = d.Found }), problems });
                    break;
                }
                case "scan":
                    await ScanAsync(id, msg);
                    break;
                case "scanCaps":
                    await ScanCapsAsync(id, msg);
                    break;
                case "scannerSettings":
                {
                    // The scanner's own settings window (a TWAIN scanner, through
                    // the helper): show it, forget what was saved, or say if any is
                    var device = Str(msg, "device") ?? "";
                    var act = Str(msg, "act") ?? "state";
                    if (device.Length == 0) { Reply(id, new { error = "No scanner" }); break; }
                    if (act == "forget") Twain32.ForgetSettings(device);
                    else if (act == "show")
                    {
                        if (scanning is not null) { Reply(id, new { error = "The scanner is busy with a scan" }); break; }
                        try { await Twain32.SetupAsync(device); }
                        catch (Twain32.Failed e) { Reply(id, new { error = e.Message }); break; }
                    }
                    Reply(id, new { saved = Twain32.HasSettings(device), helper = Twain32.Exe is not null });
                    break;
                }
                case "cameras":
                {
                    var found = await Camera.Tether.FindAsync(options.FakeCamera);
                    Reply(id, new { cameras = found.Select(c => new { id = c.Id, name = c.Name, ready = c.Ready, note = c.Note }) });
                    break;
                }
                case "tether":
                    await TetherAsync(id, msg);
                    break;
                case "scanPreview":
                    await ScanPreviewAsync(id, msg);
                    break;
                case "smokeCheck":
                {
                    var step = Str(msg, "step") ?? "";
                    var (ok, detail) = smoke is null ? (false, "not a smoke test")
                        : step == "dragged" ? await smoke.Dragged(web, msg) : smoke.Check(step, msg);
                    Reply(id, new { ok, detail });
                    break;
                }
                case "installUpdate":
                {
                    const string working = "jEditor is still scanning, copying or burning. Update once that's finished.";
                    if (AppWindows.Working) { Reply(id, new { error = working }); break; }
                    var release = pendingUpdate ?? await Updater.LatestAsync();
                    if (!Updater.IsNewer(release.Tag, Updater.CurrentTag)) { Reply(id, new { error = "This is already the newest version" }); break; }
                    var setup = await Updater.DownloadAsync(release, (got, total) =>
                        BeginInvoke(() => Post(new { type = "updateProgress", received = got, total })));
                    // Everything that could keep jEditor open is settled before
                    // the setup starts: from there on it closes, whatever happens
                    if (AppWindows.Working) { Reply(id, new { error = working }); break; }
                    if (!await AppWindows.MayCloseAsync()) { Reply(id, new { error = "A window still has changes to keep. Update again when you're done with them." }); break; }
                    if (!await Quit.OthersAsync()) { Reply(id, new { error = "jEditor is open a second time, and that one didn't close. Close it, then update again." }); break; }
                    // Started first: if Windows won't run it (antivirus, say),
                    // the page hears the error instead of waiting forever
                    Updater.Install(setup, release.Tag);
                    Reply(id, new { ok = true });
                    Finish(0);
                    break;
                }
            }
        }
        catch (Exception e)
        {
            Log.Write($"{Str(msg, "type")} failed: {e}");
            Reply(id, new { error = e.Message });
        }
    }

    Updater.Release? pendingUpdate;

    // A scan into the order: { device, driver, folder, prefix, next, digits }.
    // Each photo saved is posted ({ type: 'scanned', scan: id, name }) as it
    // lands; the reply says how many, once the scanner is done. Preview and
    // crop adds { crops: [{ x, y, w, h }], dpi, gray, bedW, bedH }: no
    // scanner window, a photo per box
    async Task ScanAsync(long id, JsonNode msg)
    {
        if (scanning is not null) { Reply(id, new { error = "A scan is already running" }); return; }
        var folder = Str(msg, "folder") ?? "";
        if (!Path.IsPathFullyQualified(folder) || !Directory.Exists(folder)) { Reply(id, new { error = "The folder to scan into isn't there" }); return; }
        var request = new Scanner.Request(
            Str(msg, "device") ?? "",
            Str(msg, "driver") ?? "twain",
            folder,
            CleanPrefix(Str(msg, "prefix")),
            msg["next"]?.GetValue<int>() ?? 1,
            msg["digits"]?.GetValue<int>() ?? 3,
            msg["compat"]?.GetValue<bool>() ?? false)
        {
            Source = Str(msg, "source") is "glass" or "feeder" ? Str(msg, "source")! : "driver",
            Crops = Boxes(msg["crops"]),
            Dpi = Math.Clamp(msg["dpi"]?.GetValue<int>() ?? 300, 50, 4800),
            Gray = msg["gray"]?.GetValue<bool>() ?? false,
            BedW = msg["bedW"]?.GetValue<double>() ?? 0,
            BedH = msg["bedH"]?.GetValue<double>() ?? 0,
            Sides = Str(msg, "sides") is "back" or "both" ? Str(msg, "sides")! : "front",
            Swap = msg["swap"]?.GetValue<bool>() ?? false,
            AutoSize = msg["autosize"]?.GetValue<bool>() ?? false,
            Even = msg["even"]?.GetValue<bool>() ?? true,
            Streaks = msg["streaks"]?.GetValue<bool>() ?? true,
            Brightness = Math.Clamp(msg["brightness"]?.GetValue<int>() ?? 0, -100, 100),
            Contrast = Math.Clamp(msg["contrast"]?.GetValue<int>() ?? 0, -100, 100),
            Format = Str(msg, "format") is "tiff" or "png" ? Str(msg, "format")! : "jpeg",
            Quality = Math.Clamp(msg["quality"]?.GetValue<int>() ?? 95, 40, 100),
        };
        if (request.Crops is not null && (request.BedW <= 0 || request.BedH <= 0)) { Reply(id, new { error = "Preview first: the boxes need the bed's size" }); return; }
        int count = 0;
        var names = new List<string>();
        try
        {
            Log.Write($"Scanning from {request.DeviceId} ({request.Driver}) into {folder}" +
                (request.Crops is null ? "" : $": preview and crop, {request.Crops.Length} box{(request.Crops.Length == 1 ? "" : "es")} at {request.Dpi} dpi"));
            // Sent before the reply, in order: the page stops listening once
            // the reply comes, so the last photo's message mustn't trail it
            count = await Stoppable(cancel => Scanners.ScanAsync(request, Handle, name =>
            {
                count++;
                names.Add(name);
                if (InvokeRequired) Invoke(() => Post(new { type = "scanned", scan = id, name }));
                else Post(new { type = "scanned", scan = id, name });
            }, cancel));
            // autosized: the scanner cropped each photo itself (its own
            // auto-size took), so jEditor's Auto crop has nothing to do
            Reply(id, new { count, names, compat = scanner?.FellBackToCompat ?? false, autosized = request.AutoSize && Twain32.AutoSized });
        }
        catch (OperationCanceledException)
        {
            Reply(id, new { count, names, cancelled = true, compat = scanner?.FellBackToCompat ?? false, autosized = request.AutoSize && Twain32.AutoSized });
        }
        catch (Exception e)
        {
            Log.Write($"Scan failed: {e}");
            Reply(id, new { count, names, error = ScanError(e), code = ScanCode(e), compat = scanner?.FellBackToCompat ?? false });
        }
    }

    static Scanner.Box[]? Boxes(JsonNode? node)
    {
        if (node is not JsonArray list || list.Count == 0) return null;
        var boxes = new List<Scanner.Box>();
        foreach (var b in list)
        {
            if (b is null) continue;
            double V(string k) => Math.Clamp(b[k]?.GetValue<double>() ?? 0, 0, 1);
            var angle = Math.Clamp(b["angle"]?.GetValue<double>() ?? 0, -45, 45);
            var turn = (((b["turn"]?.GetValue<int>() ?? 0) / 90 * 90) % 360 + 360) % 360;
            var box = new Scanner.Box(V("x"), V("y"), V("w"), V("h"), angle, turn);
            if (box.W > 0.005 && box.H > 0.005) boxes.Add(box);
        }
        return boxes.Count > 0 ? boxes.ToArray() : null;
    }

    // Preview and crop, first: what the flatbed can do ({ device, driver,
    // compat } → { bedW, bedH, dpis, gray, guessed })
    async Task ScanCapsAsync(long id, JsonNode msg)
    {
        if (scanning is not null) { Reply(id, new { error = "The scanner is busy with a scan" }); return; }
        try
        {
            var caps = await Stoppable(cancel => Scanners.CapsAsync(Str(msg, "device") ?? "", Str(msg, "driver") ?? "twain", msg["compat"]?.GetValue<bool>() ?? false, cancel));
            Reply(id, new { bedW = caps.BedW, bedH = caps.BedH, dpis = caps.Dpis, gray = caps.Gray, guessed = caps.Guessed, flatbed = caps.Flatbed, feeder = caps.Feeder, duplex = caps.Duplex, feedW = caps.FeedW, feedH = caps.FeedH, compat = caps.Compat, dpisSure = caps.DpisSure, optical = caps.Optical, autoSize = caps.AutoSize });
        }
        catch (OperationCanceledException) { Reply(id, new { cancelled = true }); }
        catch (Exception e)
        {
            Log.Write($"Scanner caps failed: {e}");
            Reply(id, new { error = ScanError(e) });
        }
    }

    // Then the whole bed, small ({ device, driver, compat, bedW, bedH, dpi }
    // → { image: data URL, width, height, bedW, bedH })
    async Task ScanPreviewAsync(long id, JsonNode msg)
    {
        if (scanning is not null) { Reply(id, new { error = "The scanner is busy with a scan" }); return; }
        try
        {
            var bedW = msg["bedW"]?.GetValue<double>() ?? 0;
            var bedH = msg["bedH"]?.GetValue<double>() ?? 0;
            if (bedW <= 0 || bedH <= 0) { Reply(id, new { error = "The scanner's bed size isn't known" }); return; }
            var dpi = Math.Clamp(msg["dpi"]?.GetValue<int>() ?? 75, 50, 300);
            Log.Write($"Preview from {Str(msg, "device")} ({Str(msg, "driver")})");
            var p = await Stoppable(cancel => Scanners.PreviewAsync(Str(msg, "device") ?? "", Str(msg, "driver") ?? "twain", msg["compat"]?.GetValue<bool>() ?? false, bedW, bedH, dpi, Handle, cancel));
            Reply(id, new { image = "data:image/jpeg;base64," + Convert.ToBase64String(p.Jpeg), width = p.Width, height = p.Height, bedW = p.BedW, bedH = p.BedH, compat = scanner?.FellBackToCompat ?? false });
        }
        catch (OperationCanceledException) { Reply(id, new { cancelled = true }); }
        catch (Exception e)
        {
            Log.Write($"Preview failed: {e}");
            Reply(id, new { error = ScanError(e), code = ScanCode(e) });
        }
    }

    // Runs scanner work that Stop (cancelScan) can end. A driver stuck on its
    // own doesn't hear Stop, so 5 s after it the work is given up on, and the
    // scanning helper with it (a fresh one next time)
    async Task<T> Stoppable<T>(Func<CancellationToken, Task<T>> work)
    {
        using var cancel = scanning = new CancellationTokenSource();
        try
        {
            var task = work(cancel.Token);
            var stopped = new TaskCompletionSource();
            using (cancel.Token.Register(() => stopped.TrySetResult()))
            {
                var giveUp = stopped.Task.ContinueWith(_ => Task.Delay(5000)).Unwrap();
                if (await Task.WhenAny(task, giveUp) != task)
                {
                    Log.Write("The scanner didn't stop when asked: giving up on it, and on the scanning helper");
                    var stuck = scanner;
                    scanner = null;
                    _ = task.ContinueWith(_ => stuck?.Dispose());
                    try { stuck?.Dispose(); } catch (Exception e) { Log.Write("Closing the scanning helper: " + e.Message); }
                    throw new OperationCanceledException();
                }
            }
            return await task;
        }
        finally
        {
            scanning = null;
        }
    }

    // Tethered shooting: { camera, name, folder, prefix, next, digits,
    // keepOnCard, live }. What happens is posted ({ type: 'tether', session:
    // id, kind, … }: connected, frame, saved, status); the reply comes when
    // it ends: { count, names, error? }
    async Task TetherAsync(long id, JsonNode msg)
    {
        if (tether is not null) { Reply(id, new { error = "A camera is already connected in this window" }); return; }
        if (TetherTarget(msg) is not { } target) { Reply(id, new { error = "The folder to save into isn't there" }); return; }
        var cameraId = Str(msg, "camera") ?? "";
        Camera.ICamera camera = cameraId == Camera.Tether.FakeId && options.FakeCamera
            ? new Camera.FakeCamera()
            : new Camera.SonyCamera(cameraId, Str(msg, "name") ?? "the camera");
        var session = tether = new Camera.Tether(camera, target, msg["keepOnCard"]?.GetValue<bool>() ?? true, msg["live"]?.GetValue<bool>() ?? true, e =>
        {
            var node = JsonSerializer.SerializeToNode(e)!.AsObject();
            node["type"] = "tether";
            node["session"] = id;
            try
            {
                // In order, before the reply (as scanned photos are)
                if (!IsDisposed && IsHandleCreated) Invoke(() => PostIfReady(node));
            }
            catch (InvalidOperationException) { } // (closing)
        });
        try
        {
            Log.Write($"Tethering {cameraId} into {target.Folder}");
            session.Start();
            var why = await session.Done;
            if (IsDisposed || web.CoreWebView2 is null) return; // the window closed
            Reply(id, why is null ? new { count = session.Saved.Count, names = session.Saved } : (object)new { count = session.Saved.Count, names = session.Saved, error = why });
        }
        finally
        {
            tether = null;
            session.Dispose();
        }
    }

    static Camera.Tether.Target? TetherTarget(JsonNode msg)
    {
        var folder = Str(msg, "folder");
        if (folder is null || !Path.IsPathFullyQualified(folder) || !Directory.Exists(folder)) return null;
        return new Camera.Tether.Target(folder, CleanPrefix(Str(msg, "prefix")), msg["next"]?.GetValue<int>() ?? 1, msg["digits"]?.GetValue<int>() ?? 3);
    }

    // Only characters a file name can have
    static string CleanPrefix(string? prefix)
    {
        var bad = Path.GetInvalidFileNameChars();
        return new string((prefix ?? "").Where(c => !bad.Contains(c)).ToArray()).TrimStart();
    }

    // What kind of trouble, for the page's dialog: the scanner gone
    // (unplugged, off, asleep), paper jammed, or the feeder empty
    static string? ScanCode(Exception e) => e switch
    {
        NAPS2.Scan.Exceptions.DeviceOfflineException or NAPS2.Scan.Exceptions.DeviceNotFoundException or NAPS2.Scan.Exceptions.DeviceCommunicationException => "offline",
        NAPS2.Scan.Exceptions.DevicePaperJamException => "jam",
        NAPS2.Scan.Exceptions.DeviceFeederEmptyException => "empty",
        Twain32.Failed f when f.Message.Contains("isn't there") || f.Message.Contains("CheckDeviceOnline") => "offline",
        _ => null
    };

    static string ScanError(Exception e) => e switch
    {
        NAPS2.Scan.Exceptions.DeviceNotFoundException => "The scanner isn't connected or is turned off",
        NAPS2.Scan.Exceptions.DeviceBusyException => "The scanner is busy (is another program using it?)",
        NAPS2.Scan.Exceptions.AlreadyHandledDriverException => "The scanner's driver stopped with an error. Check the scanner is on and that no other program (its own scan utility, say) is using it. If it keeps happening, use the scanner's own window (Advanced).",
        NAPS2.Scan.Exceptions.DeviceException d => d.Message,
        DllNotFoundException => "TWAIN isn't set up on this PC (no TWAINDSM.dll)",
        _ => e.Message
    };

    void Reply(long id, object payload, CoreWebView2FileSystemHandle? handle = null)
    {
        var node = JsonSerializer.SerializeToNode(payload)!.AsObject();
        node["replyTo"] = id;
        Post(node, handle);
    }

    static string? Str(JsonNode msg, string key) =>
        msg[key] is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    void Post(object message, CoreWebView2FileSystemHandle? handle = null)
    {
        // The window closed while a request was still running: no one to tell
        if (IsDisposed || web.IsDisposed || web.CoreWebView2 is null) return;
        // Folder handles only ever go to jEditor's own page
        if (!IsOurs(Core.Source))
        {
            Log.Write($"Not posting to {Core.Source}");
            return;
        }
        var json = JsonSerializer.Serialize(message);
        if (handle is null) Core.PostWebMessageAsJson(json);
        else Core.PostWebMessageAsJson(json, new List<object> { handle });
    }

    // A folder handle the page can read and write, with permission already
    // granted: no "Let site edit files?" prompt
    CoreWebView2FileSystemHandle? FolderHandle(string path)
    {
        try
        {
            return Core.Environment.CreateWebFileSystemDirectoryHandle(path, CoreWebView2FileSystemHandlePermission.ReadWrite);
        }
        catch (Exception e)
        {
            Log.Write($"No handle for {path}: {e}");
            Program.Fail(options, $"jEditor couldn't open {path}.\n\n{e.Message}");
            smoke?.Fail("couldn't create a folder handle: " + e.Message);
            return null;
        }
    }

    // Windows' folder picker, opening where the last folder was picked so
    // the next order is a click away
    void PickFolder(long id)
    {
        using var dialog = new FolderBrowserDialog
        {
            Description = "Open a folder",
            UseDescriptionForTitle = true,
            ShowNewFolderButton = true,
        };
        if (settings.LastFolder is string last)
        {
            var parent = Path.GetDirectoryName(last);
            dialog.InitialDirectory = Directory.Exists(parent) ? parent : Directory.Exists(last) ? last : "";
        }
        if (dialog.ShowDialog(this) != DialogResult.OK || string.IsNullOrEmpty(dialog.SelectedPath))
        {
            Post(new { replyTo = id, cancelled = true });
            return;
        }
        var path = dialog.SelectedPath;
        var handle = FolderHandle(path);
        if (handle is null)
        {
            Post(new { replyTo = id, cancelled = true });
            return;
        }
        settings.LastFolder = path;
        if (smoke is null) Settings.Update(s => s.LastFolder = path);
        Log.Write($"Picked {path}");
        Post(new { replyTo = id, path }, handle);
    }

    void OpenFolder(string path)
    {
        if (!Directory.Exists(path))
        {
            Program.Fail(options, $"jEditor couldn't find the folder {path}");
            smoke?.Fail("folder not found: " + path);
            return;
        }
        var handle = FolderHandle(path);
        if (handle is null) return;
        Log.Write($"Opening {path}");
        Post(new { type = "openFolder", path, smoke = smoke is not null }, handle);
    }

    // ---- A theme's own title bar (app/themes.js) ----
    // The window's caption goes, keeping its edges (resizing, snapping, the
    // shadow); the page draws the title bar, which moves the window by its
    // app-region: drag, and has the minimise, maximise and close buttons.
    // The top edge resizes from the page too (WindowAction "resizeTop").

    bool ownTitleBar;
    const int WM_NCCALCSIZE = 0x0083, WM_NCLBUTTONDOWN = 0x00A1, HTTOP = 12;
    const uint SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10, SWP_FRAMECHANGED = 0x20;

    void SetOwnTitleBar(bool on)
    {
        if (on == ownTitleBar || !IsHandleCreated) return;
        ownTitleBar = on;
        Log.Write(on ? "Title bar: the theme's own" : "Title bar: Windows'");
        // The frame worked out again (WM_NCCALCSIZE)
        SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        PostWindowState();
    }

    // The usual frame at the sides and bottom, none at the top. Maximised,
    // a window reaches past the screen's edges by its frame: the top keeps
    // that much off, as the sides do.
    void OwnTitleBarFrame(ref Message m)
    {
        var before = Marshal.PtrToStructure<NcCalcSizeParams>(m.LParam);
        base.WndProc(ref m);
        var after = Marshal.PtrToStructure<NcCalcSizeParams>(m.LParam);
        int border = after.Rect0.Left - before.Rect0.Left;
        after.Rect0.Top = before.Rect0.Top + (IsZoomed(Handle) ? border : 0);
        Marshal.StructureToPtr(after, m.LParam, false);
        m.Result = IntPtr.Zero;
    }

    void WindowAction(string? action)
    {
        switch (action)
        {
            case "minimize":
                WindowState = FormWindowState.Minimized;
                break;
            case "maximize":
                WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                break;
            case "close":
                Close();
                break;
            case "resizeTop":
                if (WindowState != FormWindowState.Normal) break;
                ReleaseCapture();
                SendMessage(Handle, WM_NCLBUTTONDOWN, (IntPtr)HTTOP, IntPtr.Zero);
                break;
        }
    }

    // Maximised or not, for the page's maximise button
    void PostWindowState()
    {
        if (web.CoreWebView2 is not null && IsOurs(Core.Source))
            Post(new { type = "windowState", maximized = WindowState == FormWindowState.Maximized, own = ownTitleBar });
    }

    // Minimized or back, for Scan and Camera to pop out with it (devdock.js)
    bool wasMinimized;

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        if (ownTitleBar) PostWindowState();
        bool minimized = WindowState == FormWindowState.Minimized;
        if (minimized == wasMinimized) return;
        wasMinimized = minimized;
        if (web.CoreWebView2 is not null && IsOurs(Core.Source)) Post(new { type = "minimized", minimized });
    }

    [StructLayout(LayoutKind.Sequential)]
    struct NcRect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct NcCalcSizeParams { public NcRect Rect0, Rect1, Rect2; public IntPtr Pos; }

    [DllImport("user32.dll")]
    static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);

    [DllImport("user32.dll")]
    static extern bool IsZoomed(IntPtr hwnd);

    [DllImport("user32.dll")]
    static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam);

    // ---- Theme, full screen, window placement ----

    void SetBackground(bool dark, string? cssColor)
    {
        background = ParseCssColor(cssColor) ?? (dark ? Color.FromArgb(0x0b, 0x0b, 0x0b) : Color.FromArgb(0xe8, 0xe8, 0xe8));
        PaintBackground();
        // Mica and Acrylic follow the title bar's dark or light too
        if (settings.Dark != dark && IsHandleCreated) Shell.SetDarkTitleBar(Handle, dark);
        settings.Dark = dark;
    }

    // With a backdrop: black, which DWM shows through, and a clear page
    // background. The page then tints its own background (tokens.css).
    void PaintBackground()
    {
        BackColor = backdropOn ? Color.Black : background;
        web.DefaultBackgroundColor = backdropOn ? Color.Transparent : background;
    }

    void ApplyBackdrop()
    {
        if (!IsHandleCreated) return;
        bool want = backdrop is "mica" or "acrylic" && transparencyEffects;
        bool on = want && Shell.SetBackdrop(Handle, backdrop);
        if (!on && (backdropOn || want)) Shell.SetBackdrop(Handle, "none");
        if (want && !on) Log.Write($"Window background {backdrop}: not available on this Windows");
        else if (on != backdropOn) Log.Write($"Window background: {(on ? backdrop : "solid")}");
        backdropOn = on;
        PaintBackground();
    }

    // What the page's Settings shows: { supported, transparency, applied }
    object BackdropState() => new { supported = Shell.BackdropSupported, transparency = transparencyEffects, applied = backdropOn };

    // Transparency effects turned on or off in Windows' Settings
    void OnUserPreferenceChanged(object? sender, Microsoft.Win32.UserPreferenceChangedEventArgs e)
    {
        if (e.Category != Microsoft.Win32.UserPreferenceCategory.General || IsDisposed || !IsHandleCreated) return;
        BeginInvoke(() =>
        {
            bool now = Shell.TransparencyEffects();
            if (now == transparencyEffects) return;
            transparencyEffects = now;
            ApplyBackdrop();
            if (web.CoreWebView2 is not null) Post(new { type = "backdropState", state = BackdropState() });
        });
    }

    static Color? ParseCssColor(string? css)
    {
        if (css is null) return null;
        var m = Regex.Match(css, @"rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)");
        if (!m.Success) return null;
        int C(int g) => Math.Clamp(int.Parse(m.Groups[g].Value), 0, 255);
        return Color.FromArgb(C(1), C(2), C(3));
    }

    // The page's Fullscreen button and slideshow fill the screen
    void SetFullScreen(bool on)
    {
        if (on == fullScreen) return;
        fullScreen = on;
        if (on)
        {
            stateBeforeFullScreen = WindowState;
            FormBorderStyle = FormBorderStyle.None;
            if (WindowState == FormWindowState.Maximized) WindowState = FormWindowState.Normal;
            WindowState = FormWindowState.Maximized;
        }
        else
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            WindowState = stateBeforeFullScreen == FormWindowState.Maximized ? FormWindowState.Maximized : FormWindowState.Normal;
        }
    }

    void RestorePlacement()
    {
        StartPosition = FormStartPosition.Manual;
        var saved = new Rectangle(settings.X, settings.Y, settings.Width, settings.Height);
        bool visible = Screen.AllScreens.Any(s =>
        {
            var overlap = Rectangle.Intersect(s.WorkingArea, saved);
            return overlap.Width >= 200 && overlap.Height >= 100;
        });
        if (saved.Width >= MinimumSize.Width && saved.Height >= MinimumSize.Height && visible)
        {
            Bounds = saved;
        }
        else
        {
            var area = Screen.PrimaryScreen!.WorkingArea;
            int w = Math.Min(1440, area.Width * 9 / 10), h = Math.Min(920, area.Height * 9 / 10);
            Bounds = new Rectangle(area.X + (area.Width - w) / 2, area.Y + (area.Height - h) / 2, w, h);
        }
        if (settings.Maximized) WindowState = FormWindowState.Maximized;
    }

    void SavePlacement()
    {
        watcher?.Dispose();
        if (smoke is not null) return;
        var normal = WindowState == FormWindowState.Normal && !fullScreen ? Bounds : RestoreBounds;
        var maximized = fullScreen ? stateBeforeFullScreen == FormWindowState.Maximized : WindowState == FormWindowState.Maximized;
        // Only where this window was: the rest is as the other windows left it
        Settings.Update(s =>
        {
            s.X = normal.X;
            s.Y = normal.Y;
            s.Width = normal.Width;
            s.Height = normal.Height;
            s.Maximized = maximized;
            s.Dark = settings.Dark;
        });
    }

    // ---- The UI files ----

    static string ReadBridge()
    {
        using var stream = typeof(MainForm).Assembly.GetManifestResourceStream("bridge.js")
            ?? throw new InvalidOperationException("bridge.js is missing from the build");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    // A changed UI must never be served from WebView2's cache: in dev mode
    // the cache is off; otherwise it's cleared whenever the UI files change
    // (an update, or files replaced by hand). Only caches: jEditor's
    // settings, recents and stored data stay.
    async Task PrepareCacheAsync()
    {
        if (options.Dev)
        {
            await Core.CallDevToolsProtocolMethodAsync("Network.enable", "{}");
            await Core.CallDevToolsProtocolMethodAsync("Network.setCacheDisabled", "{\"cacheDisabled\":true}");
            return;
        }
        var stamp = UiStamp(options.UiDir!);
        // As the file says now: another window may have cleared them already
        if (settings.UiStamp == stamp || Settings.Load().UiStamp == stamp) { settings.UiStamp = stamp; return; }
        Log.Write($"UI changed ({settings.UiStamp ?? "first run"} → {stamp}): clearing caches");
        await Core.Profile.ClearBrowsingDataAsync(
            CoreWebView2BrowsingDataKinds.DiskCache | CoreWebView2BrowsingDataKinds.CacheStorage | CoreWebView2BrowsingDataKinds.ServiceWorkers);
        settings.UiStamp = stamp;
        if (smoke is null) Settings.Update(s => s.UiStamp = stamp);
    }

    static string UiStamp(string dir)
    {
        long newest = 0, bytes = 0;
        int count = 0;
        foreach (var f in new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories))
        {
            newest = Math.Max(newest, f.LastWriteTimeUtc.Ticks);
            bytes += f.Length;
            count++;
        }
        return $"{count}-{bytes}-{newest}";
    }

    // Dev mode: a saved stylesheet swaps in place (the open folder stays);
    // any other change reloads the page
    void WatchUi()
    {
        reloadTimer = new System.Windows.Forms.Timer { Interval = 200 };
        reloadTimer.Tick += (_, _) =>
        {
            reloadTimer.Stop();
            if (reloadPage) Core.Reload();
            else Post(new { type = "reloadCss" });
            reloadPage = false;
        };
        watcher = new FileSystemWatcher(options.UiDir!)
        {
            IncludeSubdirectories = true,
            NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.Size,
        };
        void Changed(string path)
        {
            if (IsDisposed || !IsHandleCreated) return;
            try { BeginInvoke(() => UiChanged(path)); } catch (InvalidOperationException) { }
        }
        watcher.Changed += (_, e) => Changed(e.FullPath);
        watcher.Created += (_, e) => Changed(e.FullPath);
        watcher.Deleted += (_, e) => Changed(e.FullPath);
        watcher.Renamed += (_, e) => Changed(e.FullPath);
        watcher.EnableRaisingEvents = true;
    }

    void UiChanged(string path)
    {
        if (!path.EndsWith(".css", StringComparison.OrdinalIgnoreCase)) reloadPage = true;
        reloadTimer!.Stop();
        reloadTimer.Start();
    }
}
