using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace JEditor;

// jEditor really ending. Once its windows are closed, the process itself
// could stay behind, unseen, for as long as a thread or a DLL of a scanner,
// a camera or a disc drive held it up: jEditor.exe was still in use, and an
// update couldn't replace it. So it ends itself here, whatever is left.
static class Quit
{
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool TerminateProcess(IntPtr process, uint code);

    // At once, waiting for no thread and no DLL. The windows are closed and
    // what they keep is saved by now
    public static void Now(int code)
    {
        Log.Write($"Exiting with code {code}");
        TerminateProcess(GetCurrentProcess(), (uint)code);
    }

    // The windows have been told to close: if one is held up (a driver that
    // doesn't let go, a Windows dialog still open), jEditor ends anyway
    public static void Within(int seconds, int code)
    {
        new Thread(() =>
        {
            Thread.Sleep(seconds * 1000);
            Log.Write($"Still closing after {seconds} s: ending");
            Now(code);
        }) { IsBackground = true, Name = "quit" }.Start();
    }

    // The other jEditors running from this same exe (opened a second time,
    // or one left behind with no window), before an update replaces it. Their
    // windows are asked to close, so one with changes to keep asks about them;
    // one with no window is ended. → false: one is still open after a minute
    public static async Task<bool> OthersAsync()
    {
        var others = Others();
        if (others.Count == 0) return true;
        Log.Write($"Before the update: {others.Count} more jEditor process(es)");
        var asked = new HashSet<IntPtr>();
        var windowless = new Dictionary<int, DateTime>();
        var until = DateTime.UtcNow.AddSeconds(60);
        while (true)
        {
            others.RemoveAll(Gone);
            if (others.Count == 0) return true;
            if (DateTime.UtcNow > until) return false;
            foreach (var p in others)
            {
                try
                {
                    p.Refresh();
                    var window = p.MainWindowHandle;
                    if (window != IntPtr.Zero)
                    {
                        windowless.Remove(p.Id);
                        if (asked.Add(window)) p.CloseMainWindow();
                    }
                    // (a few seconds: one may be starting, or just closing)
                    else if (!windowless.TryGetValue(p.Id, out var since)) windowless[p.Id] = DateTime.UtcNow;
                    else if (DateTime.UtcNow - since > TimeSpan.FromSeconds(5))
                    {
                        Log.Write($"Ending a jEditor with no window (process {p.Id})");
                        p.Kill();
                    }
                }
                catch (Exception e) when (e is InvalidOperationException or Win32Exception) { } // just gone, or ending
            }
            await Task.Delay(300);
        }
    }

    static List<Process> Others()
    {
        var mine = Environment.ProcessPath!;
        var list = new List<Process>();
        foreach (var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(mine)))
        {
            try
            {
                if (p.Id != Environment.ProcessId && string.Equals(p.MainModule?.FileName, mine, StringComparison.OrdinalIgnoreCase)) list.Add(p);
            }
            catch (Exception e) when (e is InvalidOperationException or Win32Exception) { } // gone, or another user's
        }
        return list;
    }

    static bool Gone(Process p)
    {
        try { return p.HasExited; }
        catch (Exception e) when (e is InvalidOperationException or Win32Exception) { return true; }
    }
}
