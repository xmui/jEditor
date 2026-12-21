using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace JEditor;

// Scan or Camera popped out (app/devdock.js): a small window of its own that
// stays on top of every app, isn't in the taskbar, and snaps to the screen's
// edges, and resizes by its own, so a scan or a shoot can go on with jEditor minimized. The page in
// it (app/mini.html) is filled by the jEditor page that opened it
// (window.open keeps them together), so there's still one scan and one
// camera. Closing it docks them again: the page hears it go (pagehide).
sealed class MiniForm : Form
{
    // How near a screen edge it has to come to snap to it (at 96 dpi)
    const int SnapAt = 16;

    static readonly List<MiniForm> open = [];
    // Its smallest (at 96 dpi)
    static readonly Size Smallest = new(220, 260);
    // Where each was last put and its size (its name: jeditor-mini-scan or -cam), while jEditor runs
    static readonly Dictionary<string, Rectangle> places = new();

    readonly WebView2 web = new() { Dock = DockStyle.Fill };
    public MainForm Opener { get; }

    MiniForm(MainForm opener, string name, Size size, Color background)
    {
        Opener = opener;
        Text = name.EndsWith("-cam", StringComparison.Ordinal) ? "Camera" : "Scan";
        FormBorderStyle = FormBorderStyle.SizableToolWindow;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        BackColor = background;
        web.DefaultBackgroundColor = background;
        ClientSize = size;
        Controls.Add(web);
        open.Add(this);
        FormClosed += (_, _) => open.Remove(this);
        Move += (_, _) => Remember(name);
        Resize += (_, _) => Remember(name);
    }

    void Remember(string name)
    {
        if (Visible && WindowState == FormWindowState.Normal) places[name] = Bounds;
    }

    // From MainForm's NewWindowRequested, for window.open(mini.html, 'jeditor-mini-…')
    public static async void Open(MainForm opener, CoreWebView2Environment env, CoreWebView2NewWindowRequestedEventArgs e, string hostName, string uiDir, Color background)
    {
        var deferral = e.GetDeferral();
        try
        {
            float scale = opener.DeviceDpi / 96f;
            var f = e.WindowFeatures;
            var css = new Size(f.HasSize ? (int)f.Width : 260, f.HasSize ? (int)f.Height : 340);
            var form = new MiniForm(opener, e.Name, new Size((int)(css.Width * scale), (int)(css.Height * scale)), background);
            form.MinimumSize = new Size((int)(Smallest.Width * scale), (int)(Smallest.Height * scale));
            if (places.TryGetValue(e.Name, out var at) && Screen.AllScreens.Any(s => s.WorkingArea.Contains(at.Location))) form.Bounds = at;
            else form.Location = form.FirstPlace(opener);
            form.Show();
            form.DarkCaption(background.GetBrightness() < 0.5f);
            await form.web.EnsureCoreWebView2Async(env);
            form.Configure(hostName, uiDir);
            e.NewWindow = form.web.CoreWebView2;
            e.Handled = true;
            Log.Write($"Popped out: {form.Text}");
        }
        catch (Exception ex)
        {
            Log.Write("Pop out: " + ex.Message);
            e.Handled = true; // window.open gets nothing; the page keeps it docked
        }
        finally
        {
            deferral.Complete();
        }
    }

    public static int Count => open.Count;

    // The ones this jEditor window opened, closed with it
    public static void CloseFor(MainForm opener)
    {
        foreach (var f in open.Where(f => f.Opener == opener).ToList()) f.Close();
    }

    // At the right edge of the screen jEditor is on, near the top; the
    // camera's below the scanner's
    Point FirstPlace(MainForm opener)
    {
        var area = Screen.FromControl(opener).WorkingArea;
        int gap = (int)(SnapAt * DeviceDpi / 96f);
        int y = area.Top + 4 * gap + (Text == "Camera" ? Height + gap : 0);
        return new Point(area.Right - Width, Math.Min(y, area.Bottom - Height));
    }

    void Configure(string hostName, string uiDir)
    {
        var core = web.CoreWebView2;
        var s = core.Settings;
        s.AreBrowserAcceleratorKeysEnabled = false;
        s.IsZoomControlEnabled = false;
        s.IsPinchZoomEnabled = false;
        s.IsSwipeNavigationEnabled = false;
        s.IsStatusBarEnabled = false;
        s.IsGeneralAutofillEnabled = false;
        s.IsPasswordAutosaveEnabled = false;
        s.AreDefaultContextMenusEnabled = false;
        s.AreHostObjectsAllowed = false;
        // Its page is jEditor's own (mini.html), from the same folder
        core.SetVirtualHostNameToFolderMapping(hostName, uiDir, CoreWebView2HostResourceAccessKind.Allow);
        // Nothing else opens in it, and nothing opens from it
        core.NavigationStarting += (_, e) =>
        {
            if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var u) || !string.Equals(u.Host, hostName, StringComparison.OrdinalIgnoreCase))
                e.Cancel = true;
        };
        core.NewWindowRequested += (_, e) => e.Handled = true;
        // The page docked it again (window.close)
        core.WindowCloseRequested += (_, _) => BeginInvoke(Close);
        core.DocumentTitleChanged += (_, _) =>
        {
            if (!string.IsNullOrWhiteSpace(core.DocumentTitle)) Text = core.DocumentTitle;
        };
    }

    // ---- Snapping to the screen's edges, as it's dragged ----

    const int WM_MOVING = 0x0216;

    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_MOVING && m.LParam != IntPtr.Zero)
        {
            var r = Marshal.PtrToStructure<Rect>(m.LParam);
            int w = r.Right - r.Left, h = r.Bottom - r.Top;
            var area = Screen.FromRectangle(Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom)).WorkingArea;
            int near = (int)(SnapAt * DeviceDpi / 96f);
            if (Math.Abs(r.Left - area.Left) < near) r.Left = area.Left;
            else if (Math.Abs(area.Right - r.Right) < near) r.Left = area.Right - w;
            if (Math.Abs(r.Top - area.Top) < near) r.Top = area.Top;
            else if (Math.Abs(area.Bottom - r.Bottom) < near) r.Top = area.Bottom - h;
            r.Right = r.Left + w;
            r.Bottom = r.Top + h;
            Marshal.StructureToPtr(r, m.LParam, false);
            m.Result = (IntPtr)1;
            return;
        }
        base.WndProc(ref m);
    }

    // ---- Its title bar dark when jEditor is ----

    const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    void DarkCaption(bool dark)
    {
        int on = dark ? 1 : 0;
        try { DwmSetWindowAttribute(Handle, DWMWA_USE_IMMERSIVE_DARK_MODE, ref on, sizeof(int)); }
        catch (Exception) { /* older Windows: its usual title bar */ }
    }

    // ---- jEditor's window back in front (from the popped-out window) ----

    const int SW_RESTORE = 9;

    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hwnd, int cmd);

    // Back from minimized as it was (maximised too), and in front
    public static void Restore(Form f)
    {
        if (f.WindowState == FormWindowState.Minimized) ShowWindow(f.Handle, SW_RESTORE);
        f.Activate();
    }
}
