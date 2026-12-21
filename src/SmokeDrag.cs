using System.Diagnostics;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text.Json.Nodes;
using ComData = System.Runtime.InteropServices.ComTypes.IDataObject;

namespace JEditor;

// The smoke test's drags out of jEditor (DragOut.cs): the data and the
// picture on their own, and photos really dragged from their tile with the
// pointer, onto a window that shows the drag's picture and into an Explorer
// window.
sealed partial class Smoke
{
    // Both kinds of drag hold the photos as files and nothing else; the
    // shell takes the picture, the files are still there after it, and the
    // shell's own drop onto a folder copies them
    (bool, string?) DragOutData()
    {
        var paths = Photos(dir).ToArray();
        if (paths.Length == 0) return (false, "no photos to drag");
        try
        {
            if (OnlyFiles(MainForm.DragOutData(paths), paths) is string plain) return (false, "the plain drag: " + plain);
            var data = DragOut.Files(paths);
            if (OnlyFiles(new DataObject(data), paths) is string wrong) return (false, wrong);
            using (var picture = new Bitmap(112, 112, PixelFormat.Format32bppArgb)) DragOut.SetPicture(data, picture);
            var after = new DataObject(data);
            if (!after.GetFormats(false).Contains("DragImageBits")) return (false, "no picture on the data: " + string.Join(", ", after.GetFormats(false)));
            if (after.GetData(DataFormats.FileDrop) is not string[] kept || !kept.SequenceEqual(paths)) return (false, "the files are gone once it has its picture");
            var folder = DropFolder("Dropped by the shell");
            DropOnFolder(data, folder);
            return Arrived(folder, paths) is string lost ? (false, "dropped on a folder: " + lost) : (true, null);
        }
        catch (Exception e) { return (false, e.Message); }
    }

    static string? OnlyFiles(DataObject data, string[] paths)
    {
        if (data.GetData(DataFormats.FileDrop) is not string[] got || !got.SequenceEqual(paths)) return "FileDrop doesn't hold the photos' paths";
        if (data.GetFileDropList().Count != paths.Length) return "the file drop list is short";
        var extra = data.GetFormats(false).Where(f => f != DataFormats.FileDrop).ToArray();
        return extra.Length > 0 ? "it carries more than the files: " + string.Join(", ", extra) : null;
    }

    // Beside the test's folder, so its photos stay as they are
    string DropFolder(string name) =>
        Directory.CreateDirectory(Path.Combine(Path.GetDirectoryName(Path.GetFullPath(dir))!, name)).FullName;

    // The files in the folder, whole (the shell copies on a thread of its
    // own) → what's missing after 10 s, or null
    static string? Arrived(string folder, string[] paths)
    {
        var wait = Stopwatch.StartNew();
        while (true)
        {
            var missing = paths.Where(p => Hash(Path.Combine(folder, Path.GetFileName(p))) != Hash(p)).Select(Path.GetFileName).ToArray();
            if (missing.Length == 0) return null;
            if (wait.ElapsedMilliseconds > 10_000) return $"{string.Join(", ", missing)} didn't arrive";
            Application.DoEvents();
            Thread.Sleep(50);
        }
    }

    // As when it's dropped on the folder in Explorer: its own drop target
    static void DropOnFolder(ComData data, string folder)
    {
        var itemId = typeof(IShellItem).GUID;
        Marshal.ThrowExceptionForHR(SHCreateItemFromParsingName(folder, IntPtr.Zero, ref itemId, out var item));
        Guid handler = new("3981E225-F559-11D3-8E3A-00C04F6837D5"), id = typeof(IOleDropTarget).GUID; // (BHID_SFUIObject)
        Marshal.ThrowExceptionForHR(item.BindToHandler(IntPtr.Zero, ref handler, ref id, out var found));
        var target = (IOleDropTarget)found;
        int effect = 1;
        Marshal.ThrowExceptionForHR(target.DragEnter(data, 1, default, ref effect));
        if ((effect & 1) == 0) { target.DragLeave(); throw new InvalidOperationException("the folder won't take them"); }
        effect = 1;
        Marshal.ThrowExceptionForHR(target.Drop(data, 0, default, ref effect));
    }

    // The page has its photos selected in the grid, a tile's middle at x, y
    // (in the page's own pixels): dragged from there with the pointer, first
    // inside jEditor (the picture shows; let go in their own folder, they
    // stay as they are), then onto another window (it shows there, and the
    // files are dropped), then into an Explorer window (they're copied)
    public async Task<(bool, string?)> Dragged(Control web, JsonNode msg)
    {
        try
        {
            var paths = (msg["names"] as JsonArray ?? []).Select(n => Path.Combine(dir, ((string?)n ?? "").Replace('/', '\\'))).ToArray();
            var from = web.PointToScreen(new Point((int)(msg["x"]?.GetValue<double>() ?? 0), (int)(msg["y"]?.GetValue<double>() ?? 0)));
            // At the corner of the screen away from the tile
            var screen = Screen.FromControl(web).WorkingArea;
            var size = new Size(screen.Width / 2 - 40, screen.Height / 2 - 40);
            var place = new Rectangle(new Point(from.X < screen.Left + screen.Width / 2 ? screen.Right - size.Width : screen.Left,
                from.Y < screen.Top + screen.Height / 2 ? screen.Bottom - size.Height : screen.Top), size);
            var to = new Point(place.X + place.Width * 2 / 3, place.Y + place.Height * 2 / 3);
            form.Activate();
            string? wrong = null;

            var inside = await Task.Run(() => Drag(from, new Point(from.X + 200, from.Y + 150)));
            Log.Write($"Smoke drag inside jEditor: {inside} of its picture's pixels");
            if (!Seen(inside)) return (false, $"no picture under the pointer inside jEditor ({inside} pixels)");
            await Task.Delay(300);

            using (var target = new DropWindow { Bounds = place })
            {
                target.Show();
                target.Bounds = place;
                var drawn = await Task.Run(() => Drag(from, to));
                await Task.Delay(300);
                Log.Write($"Smoke drag: {target.Entered} in, {drawn} of its picture's pixels, dropped {target.Dropped?.Length.ToString() ?? "nothing"}");
                if (target.Dropped is null) wrong = target.Entered == 0 ? "the drag never came to the other window" : "nothing was dropped";
                else if (!target.Dropped.Order().SequenceEqual(paths.Order())) wrong = "dropped " + string.Join(", ", target.Dropped);
                else if (!Seen(drawn)) wrong = $"no picture under the pointer ({drawn} pixels)";
            }
            if (wrong is not null) return (false, wrong);

            // (a name of its own, and only a window that wasn't there before: the
            // last run's, still closing, was once taken for this one's)
            var folder = DropFolder("Dropped in Explorer " + Environment.ProcessId);
            var explorer = await OpenExplorer(folder, place, [.. ExplorerWindows()]);
            if (explorer == IntPtr.Zero) return (false, "no Explorer window opened");
            try
            {
                form.Dragged = null;
                await Task.Run(() => Drag(from, to));
                for (int i = 0; i < 20 && form.Dragged is null; i++) await Task.Delay(100);
                if (form.Dragged is null) return (false, "no drag into Explorer began");
                if (form.Dragged == false) return (false, "Explorer didn't take the drop");
                return Arrived(folder, paths) is string lost ? (false, "Explorer took the drop, but " + lost) : (true, null);
            }
            finally { PostMessage(explorer, 0x10, IntPtr.Zero, IntPtr.Zero); } // (WM_CLOSE)
        }
        catch (Exception e) { return (false, e.Message); }
    }

    // The stack is 112 wide in the 120 looked at, about half of it drawn: far
    // more than a cursor, and not all of it (that's what's under it changing)
    static bool Seen(int pixels) => pixels is > 2000 and < 12000;

    static Bitmap Around(Point at)
    {
        var shot = new Bitmap(120, 120);
        using var g = Graphics.FromImage(shot);
        g.CopyFromScreen(at.X - 60, at.Y - 60, 0, 0, shot.Size);
        return shot;
    }

    // The left button down at from, moved to to, held there a moment, let go
    // → how many of the pixels round to had changed while it was held there
    static int Drag(Point from, Point to)
    {
        SetCursorPos(from.X, from.Y);
        Thread.Sleep(300);
        using var before = Around(to);
        mouse_event(2, 0, 0, 0, IntPtr.Zero);
        try
        {
            Thread.Sleep(150);
            const int steps = 30;
            for (int i = 1; i <= steps; i++)
            {
                SetCursorPos(from.X + (to.X - from.X) * i / steps, from.Y + (to.Y - from.Y) * i / steps);
                mouse_event(1, 0, 0, 0, IntPtr.Zero);
                Thread.Sleep(i < 5 ? 100 : 30); // (the page starts the drag after the first few)
            }
            Thread.Sleep(700);
            using var shot = Around(to);
            int drawn = 0;
            for (int y = 0; y < shot.Height; y++)
                for (int x = 0; x < shot.Width; x++)
                {
                    Color a = before.GetPixel(x, y), b = shot.GetPixel(x, y);
                    if (Math.Abs(a.R - b.R) + Math.Abs(a.G - b.G) + Math.Abs(a.B - b.B) > 12) drawn++;
                }
            return drawn;
        }
        finally { mouse_event(4, 0, 0, 0, IntPtr.Zero); Thread.Sleep(200); }
    }

    static IEnumerable<IntPtr> ExplorerWindows()
    {
        for (var w = FindWindowEx(IntPtr.Zero, IntPtr.Zero, "CabinetWClass", null); w != IntPtr.Zero; w = FindWindowEx(IntPtr.Zero, w, "CabinetWClass", null)) yield return w;
    }

    // An Explorer window on the folder, there → its handle. before: the ones
    // there already, which aren't it
    static async Task<IntPtr> OpenExplorer(string folder, Rectangle place, IntPtr[] before)
    {
        Process.Start(new ProcessStartInfo("explorer.exe", $"\"{folder}\"") { UseShellExecute = true })?.Dispose();
        for (int i = 0; i < 100; i++)
        {
            await Task.Delay(200);
            foreach (var w in ExplorerWindows().Except(before))
            {
                var title = new char[300];
                if (!new string(title, 0, GetWindowText(w, title, title.Length)).Contains(Path.GetFileName(folder))) continue;
                SetWindowPos(w, -1, place.X, place.Y, place.Width, place.Height, 0x40); // (on top, shown)
                await Task.Delay(2000); // (its folder view comes in)
                return w;
            }
        }
        return IntPtr.Zero;
    }

    // A white window that takes files, and shows the drag's picture as
    // Explorer's windows and the page do (the shell's IDropTargetHelper)
    sealed class DropWindow : Form, IOleDropTarget
    {
        public string[]? Dropped;
        public int Entered;
        readonly IDropTargetHelper helper = (IDropTargetHelper)Activator.CreateInstance(Type.GetTypeFromCLSID(DragOut.DragDropHelper, true)!)!;

        public DropWindow()
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.White;
            ShowInTaskbar = false;
            TopMost = true;
        }

        protected override bool ShowWithoutActivation => true;

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            Marshal.ThrowExceptionForHR(RegisterDragDrop(Handle, this));
        }

        protected override void OnHandleDestroyed(EventArgs e)
        {
            RevokeDragDrop(Handle);
            base.OnHandleDestroyed(e);
        }

        int IOleDropTarget.DragEnter(ComData data, int keys, Point at, ref int effect)
        {
            Entered++;
            effect = 1;
            return helper.DragEnter(Handle, data, ref at, effect);
        }

        int IOleDropTarget.DragOver(int keys, Point at, ref int effect)
        {
            effect = 1;
            return helper.DragOver(ref at, effect);
        }

        int IOleDropTarget.DragLeave() => helper.DragLeave();

        int IOleDropTarget.Drop(ComData data, int keys, Point at, ref int effect)
        {
            effect = 1;
            helper.Drop(data, ref at, effect);
            Dropped = new DataObject(data).GetData(DataFormats.FileDrop) as string[];
            return 0;
        }
    }

    [ComImport, Guid("00000122-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IOleDropTarget
    {
        [PreserveSig] int DragEnter(ComData data, int keys, Point at, ref int effect);
        [PreserveSig] int DragOver(int keys, Point at, ref int effect);
        [PreserveSig] int DragLeave();
        [PreserveSig] int Drop(ComData data, int keys, Point at, ref int effect);
    }

    [ComImport, Guid("4657278B-411B-11D2-839A-00C04FD918D0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDropTargetHelper
    {
        [PreserveSig] int DragEnter(IntPtr hwnd, ComData data, ref Point at, int effect);
        [PreserveSig] int DragLeave();
        [PreserveSig] int DragOver(ref Point at, int effect);
        [PreserveSig] int Drop(ComData data, ref Point at, int effect);
        [PreserveSig] int Show(bool show);
    }

    // (only its first method's used)
    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem
    {
        [PreserveSig] int BindToHandler(IntPtr bind, ref Guid handler, ref Guid id, [MarshalAs(UnmanagedType.IUnknown)] out object found);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern int SHCreateItemFromParsingName(string path, IntPtr bind, ref Guid id, out IShellItem item);

    [DllImport("ole32.dll")]
    static extern int RegisterDragDrop(IntPtr hwnd, IOleDropTarget target);

    [DllImport("ole32.dll")]
    static extern int RevokeDragDrop(IntPtr hwnd);

    [DllImport("user32.dll")]
    static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    static extern void mouse_event(uint flags, int dx, int dy, uint data, IntPtr extra);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string? type, string? title);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hwnd, [Out] char[] text, int max);

    [DllImport("user32.dll")]
    static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);

    [DllImport("user32.dll")]
    static extern bool PostMessage(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam);
}
