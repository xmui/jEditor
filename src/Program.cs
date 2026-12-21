using Microsoft.Web.WebView2.Core;

namespace JEditor;

static class Program
{
    // Held while jEditor runs, so the installer can ask to close it first
    // (AppMutex in installer/jEditor.iss)
    const string MutexName = "jEditor.Windows.App";

    // Microsoft's Evergreen bootstrapper: installs the WebView2 runtime for
    // the current user when run without admin
    const string WebView2Download = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

    [STAThread]
    static int Main(string[] args)
    {
        Options options;
        try
        {
            options = Options.Parse(args);
        }
        catch (ArgumentException e)
        {
            Log.Init(null);
            Fail(null, e.Message);
            return 64;
        }
        // Always a log (what a scan or an update did, for when one goes
        // wrong): --log's file, else %LOCALAPPDATA%\jEditor\logs\jEditor.log
        Log.Init(options.LogFile ?? Log.Default());
        // The smoke test keeps its order data out of the real one
        // (its store beside the order, out of %LOCALAPPDATA% as the real one is)
        if (options.SmokeDir is not null)
        {
            Shell.DataDir = Path.Combine(Path.GetTempPath(), "jEditor-smoke-data-" + Guid.NewGuid().ToString("N"));
            Shell.StoreDir = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(options.SmokeDir))!, "jEditor-smoke-store");
        }
        else
        {
            // A store of its own (--store: timing a cold start)
            if (options.StoreDir is not null)
            {
                Shell.DataDir = Path.Combine(options.StoreDir, "data");
                Shell.StoreDir = Path.Combine(options.StoreDir, "store");
            }
            // The cache folder chosen in Settings → Projects, while it's there
            var cache = Settings.Load().CacheDir;
            if (cache is not null && Directory.Exists(cache)) Shell.CacheDir = cache;
            else if (cache is not null) Log.Write($"The cache folder {cache} isn't there: using the default");
            Shell.MoveOldOrders();
        }
        Log.Write($"jEditor {Application.ProductVersion} starting: {string.Join(' ', args)}");

        ApplicationConfiguration.Initialize();

        if (options.UiDir is null)
        {
            Fail(options, "jEditor's app folder is missing next to jEditor.exe. Reinstalling jEditor should fix this.");
            return 65;
        }
        if (!RuntimeAvailable(options)) return 66;

        var mutex = new Mutex(false, MutexName);
        // Runs until the last window closes (New window opens more)
        AppWindows.Run(new MainForm(options));
        // Ended here, not by returning: a thread or a driver could keep the
        // process, and jEditor.exe, in use with no window to be seen
        Quit.Now(AppWindows.ExitCode);
        GC.KeepAlive(mutex);
        return AppWindows.ExitCode;
    }

    static bool RuntimeAvailable(Options options)
    {
        try
        {
            var version = CoreWebView2Environment.GetAvailableBrowserVersionString();
            Log.Write($"WebView2 runtime {version}");
            return true;
        }
        catch (WebView2RuntimeNotFoundException)
        {
            Log.Write("WebView2 runtime not found");
            if (options.SmokeDir is not null) return false;
            var answer = MessageBox.Show(
                "jEditor needs the Microsoft Edge WebView2 Runtime. It comes with Windows 11 and up-to-date " +
                "Windows 10, but it's missing on this PC.\n\nDownload it from Microsoft now? It installs " +
                "without admin rights. Start jEditor again once it's installed.",
                "jEditor", MessageBoxButtons.YesNo, MessageBoxIcon.Information);
            if (answer == DialogResult.Yes) Shell.OpenExternal(WebView2Download);
            return false;
        }
    }

    // An error before the window is up: a message box, or just the log in
    // the smoke test, where nobody is there to click OK
    public static void Fail(Options? options, string message)
    {
        Log.Write("Error: " + message);
        if (options?.SmokeDir is null) MessageBox.Show(message, "jEditor", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }
}
