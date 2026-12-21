using Microsoft.Web.WebView2.Core;

namespace JEditor;

// jEditor's windows. Each shows one project; New window opens another, and
// Split puts two side by side. They share one WebView2 environment (one
// browser, one profile), and jEditor runs until the last one closes.
static class AppWindows
{
    public static readonly List<MainForm> All = [];
    public static int ExitCode;
    static Task<CoreWebView2Environment>? environment;
    static ApplicationContext? context;

    public static Task<CoreWebView2Environment> Environment(string userData) =>
        environment ??= CoreWebView2Environment.CreateAsync(null, userData, Options());

    // JEDITOR_DEVTOOLS=1: DevTools on a free port (written to the profile's
    // EBWebView\DevToolsActivePort), for test/grid-speed.perf.js to drive
    // the app. Given to WebView2 directly as well as by its own variable
    static CoreWebView2EnvironmentOptions? Options()
    {
        if (System.Environment.GetEnvironmentVariable("JEDITOR_DEVTOOLS") != "1") return null;
        Log.Write("DevTools: on (JEDITOR_DEVTOOLS)");
        return new CoreWebView2EnvironmentOptions("--remote-debugging-port=0");
    }

    // The first window, and the message loop that ends with the last one
    public static void Run(MainForm first)
    {
        context = new ApplicationContext();
        first.Show();
        Application.Run(context);
    }

    public static void Added(MainForm form) => All.Add(form);

    public static void Closed(MainForm form)
    {
        All.Remove(form);
        if (All.Count == 0) context?.ExitThread();
    }

    // The window (other than `except`) that has this project open, brought
    // to the front: two windows on one project would each write its flags
    // and edits over the other's
    public static bool ShowOpen(string path, MainForm? except)
    {
        static string Norm(string p)
        {
            try { return Path.TrimEndingDirectorySeparator(Path.GetFullPath(p)); }
            catch (Exception) { return p; }
        }
        var want = Norm(path);
        foreach (var f in All)
        {
            if (f == except || f.IsDisposed || f.PageState is null) continue;
            var open = f.PageState["path"] is System.Text.Json.Nodes.JsonValue v && v.TryGetValue<string>(out var s) ? s : null;
            if (open is null || !string.Equals(Norm(open), want, StringComparison.OrdinalIgnoreCase)) continue;
            if (f.WindowState == FormWindowState.Minimized) f.WindowState = FormWindowState.Normal;
            f.Activate();
            return true;
        }
        return false;
    }

    // Another window, a little below and right of `from`
    public static MainForm Open(Options options, MainForm? from)
    {
        var form = new MainForm(options);
        if (from is not null)
        {
            var b = from.WindowState == FormWindowState.Normal ? from.Bounds : from.RestoreBounds;
            form.StartAt(new Rectangle(b.X + 40, b.Y + 40, b.Width, b.Height));
        }
        form.Show();
        form.Activate();
        return form;
    }

    // `form` on the left half of its screen, another window on the right
    // (a new one if it's the only one)
    public static void Split(MainForm form)
    {
        var other = All.FirstOrDefault(f => f != form && f.Visible && !f.IsDisposed)
            ?? Open(form.WindowOptions(null), form);
        var area = Screen.FromControl(form).WorkingArea;
        int half = area.Width / 2;
        foreach (var (f, x, w) in new[] { (form, area.X, half), (other, area.X + half, area.Width - half) })
        {
            f.LeaveFullScreen();
            f.WindowState = FormWindowState.Normal;
            f.Bounds = new Rectangle(x, area.Y, w, area.Height);
        }
        other.Activate();
        form.Activate();
    }

    public static void CloseAll(int code)
    {
        ExitCode = code;
        // Each window stops its scan and camera, and closes what it popped out
        foreach (var f in All.ToList()) f.CloseNow();
        Quit.Within(15, code);
    }

    // A window is in the middle of that closing would spoil (a disc
    // being burned, a copy, a scan)
    public static bool Working => All.Any(f => f.Working);

    // Before an update: each window with changes in Adjust or Paint asks
    // about them, as closing it does. → false: one wants to stay open
    public static async Task<bool> MayCloseAsync()
    {
        foreach (var f in All.ToList())
            if (!await f.MayCloseAsync()) return false;
        return true;
    }

    public static void PostAll(object message)
    {
        foreach (var f in All.ToList()) f.PostIfReady(message);
    }
}

// Photos moved or copied between projects (between windows), by path. Each
// gets a free name in the folder it goes to. → what went where
static class Transfer
{
    public sealed record Item(string From, string? To, string? Error);

    public static List<Item> Run(IEnumerable<string> paths, string dest, bool copy)
    {
        var done = new List<Item>();
        if (!Directory.Exists(dest)) throw new DirectoryNotFoundException("The folder to put them in isn't there");
        foreach (var from in paths)
        {
            try
            {
                if (!File.Exists(from)) { done.Add(new Item(from, null, "not there any more")); continue; }
                if (string.Equals(Path.GetDirectoryName(from), dest.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                {
                    done.Add(new Item(from, null, "already in that folder"));
                    continue;
                }
                var to = FreeName(dest, Path.GetFileName(from));
                if (copy) File.Copy(from, to);
                else File.Move(from, to);
                done.Add(new Item(from, to, null));
            }
            catch (Exception e)
            {
                done.Add(new Item(from, null, e.Message));
            }
        }
        return done;
    }

    // Undo: the moved ones go back; the copies go to the Recycle Bin (or are
    // deleted where there's no bin: they're copies)
    public static async Task<List<string?>> UndoAsync(List<(string From, string To)> items, bool copy, IntPtr owner)
    {
        if (copy)
        {
            var results = await RecycleBin.RecycleAsync(items.Select(i => i.To).ToList(), owner);
            return results.Select(r =>
            {
                if (r.BinPath is not null) return null;
                if (r.NoBin)
                {
                    try { File.Delete(r.Path); return null; } catch (Exception e) { return e.Message; }
                }
                return r.Error ?? "not removed";
            }).ToList();
        }
        return items.Select(i =>
        {
            try
            {
                if (File.Exists(i.From)) return "another file with that name is in its place";
                File.Move(i.To, i.From);
                return (string?)null;
            }
            catch (Exception e) { return e.Message; }
        }).ToList();
    }

    static string FreeName(string dir, string name)
    {
        var path = Path.Combine(dir, name);
        var stem = Path.GetFileNameWithoutExtension(name);
        var ext = Path.GetExtension(name);
        for (int n = 2; File.Exists(path); n++) path = Path.Combine(dir, $"{stem} ({n}){ext}");
        return path;
    }
}
