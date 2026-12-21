using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using ComData = System.Runtime.InteropServices.ComTypes.IDataObject;

namespace JEditor;

// Photos dragged out of jEditor as files, with a picture under the pointer
// (the stack of their thumbnails, drawn by the page: folders.js,
// stackCanvas). As Explorer does it: the shell's own data object holds the
// files, the shell's drag helper (IDragSourceHelper) puts the picture on
// it, and OLE runs the drag with its own cursors.
//
// Not Control.DoDragDrop with a picture (2.1.0-beta.1): Windows Forms keeps
// the helper's private data in its own managed DataObject, turns the
// cursors off and sets the picture again at every change. It left a second
// picture behind in a gray box, and on the owner's PC nothing was dropped.
// Its plain DoDragDrop works, and is what's used when the picture can't be
// made (MainForm.DragPhotos).
static class DragOut
{
    // The files and nothing else (CF_HDROP), in a data object of the
    // shell's: it takes the drag helper's private data as it should
    public static ComData Files(string[] paths)
    {
        var id = typeof(ComData).GUID;
        Marshal.ThrowExceptionForHR(SHCreateDataObject(IntPtr.Zero, 0, IntPtr.Zero, IntPtr.Zero, ref id, out var data));
        // DROPFILES (20 bytes: where the names start, a point, not in a
        // window's frame, wide), then each path and one more null
        var names = Encoding.Unicode.GetBytes(string.Join('\0', paths) + "\0\0");
        var bytes = new byte[20 + names.Length];
        bytes[0] = 20;
        bytes[16] = 1;
        names.CopyTo(bytes, 20);
        var memory = GlobalAlloc(GMEM_MOVEABLE, (nuint)bytes.Length);
        if (memory == IntPtr.Zero) throw new OutOfMemoryException();
        Marshal.Copy(bytes, 0, GlobalLock(memory), bytes.Length);
        GlobalUnlock(memory);
        var format = FileFormat;
        var medium = new STGMEDIUM { tymed = TYMED.TYMED_HGLOBAL, unionmember = memory };
        try { data.SetData(ref format, ref medium, true); } // (it frees the memory)
        catch { GlobalFree(memory); throw; }
        return data;
    }

    internal static FORMATETC FileFormat => new()
    {
        cfFormat = CF_HDROP, dwAspect = DVASPECT.DVASPECT_CONTENT, lindex = -1, tymed = TYMED.TYMED_HGLOBAL,
    };

    // The picture, held at its middle. Throws if the shell won't have it
    public static void SetPicture(ComData data, Bitmap picture)
    {
        var image = new DragImage
        {
            Width = picture.Width, Height = picture.Height,
            X = picture.Width / 2, Y = picture.Height / 2,
            Bitmap = Dib(picture), ColorKey = 0xFFFFFFFF, // (CLR_NONE)
        };
        var helper = Activator.CreateInstance(Type.GetTypeFromCLSID(DragDropHelper, true)!)!;
        try
        {
            var hr = ((IDragSourceHelper)helper).InitializeFromBitmap(ref image, data);
            if (hr < 0) { DeleteObject(image.Bitmap); Marshal.ThrowExceptionForHR(hr); }
            // (else the bitmap's the shell's now)
        }
        finally { Marshal.ReleaseComObject(helper); }
    }

    // The drag itself, till the button's let go or Esc. Copies only → whether
    // something took them
    public static bool Run(ComData data)
    {
        var hr = DoDragDrop(data, new Source(), DROPEFFECT_COPY, out var effect);
        Marshal.ThrowExceptionForHR(hr);
        return hr == DRAGDROP_S_DROP && effect != 0;
    }

    // What the drag helper takes: 32 bits a pixel, top row first, its
    // colors premultiplied by their alpha
    static IntPtr Dib(Bitmap picture)
    {
        int w = picture.Width, h = picture.Height;
        var info = new BitmapInfo { Size = 40, Width = w, Height = -h, Planes = 1, BitCount = 32 };
        var dib = CreateDIBSection(IntPtr.Zero, ref info, 0, out var bits, IntPtr.Zero, 0);
        if (dib == IntPtr.Zero) throw new OutOfMemoryException("no bitmap for the picture");
        var from = picture.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
        try
        {
            var row = new byte[w * 4];
            for (int y = 0; y < h; y++)
            {
                Marshal.Copy(from.Scan0 + y * from.Stride, row, 0, row.Length);
                Marshal.Copy(row, 0, bits + y * row.Length, row.Length);
            }
        }
        finally { picture.UnlockBits(from); }
        return dib;
    }

    // Goes on while the left button's held, with the system's own cursors
    sealed class Source : IDropSource
    {
        public int QueryContinueDrag(int escape, int keys) =>
            escape != 0 ? DRAGDROP_S_CANCEL : (keys & MK_LBUTTON) == 0 ? DRAGDROP_S_DROP : 0;

        public int GiveFeedback(int effect) => DRAGDROP_S_USEDEFAULTCURSORS;
    }

    internal static readonly Guid DragDropHelper = new("4657278A-411B-11D2-839A-00C04FD918D0");
    const short CF_HDROP = 15;
    const int DROPEFFECT_COPY = 1, MK_LBUTTON = 1;
    const int DRAGDROP_S_DROP = 0x40100, DRAGDROP_S_CANCEL = 0x40101, DRAGDROP_S_USEDEFAULTCURSORS = 0x40102;
    const uint GMEM_MOVEABLE = 2;

    [StructLayout(LayoutKind.Sequential)]
    struct DragImage { public int Width, Height, X, Y; public IntPtr Bitmap; public uint ColorKey; }

    // (BITMAPINFO: its header, and room for the one color after it)
    [StructLayout(LayoutKind.Sequential)]
    struct BitmapInfo
    {
        public int Size, Width, Height;
        public short Planes, BitCount;
        public int Compression, SizeImage, XPels, YPels, ClrUsed, ClrImportant, Color;
    }

    [ComImport, Guid("DE5BF786-477A-11D2-839D-00C04FD918D0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDragSourceHelper
    {
        [PreserveSig] int InitializeFromBitmap(ref DragImage image, ComData data);
        [PreserveSig] int InitializeFromWindow(IntPtr hwnd, IntPtr point, ComData data);
    }

    [ComImport, Guid("00000121-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDropSource
    {
        [PreserveSig] int QueryContinueDrag(int escape, int keys);
        [PreserveSig] int GiveFeedback(int effect);
    }

    [DllImport("shell32.dll")]
    static extern int SHCreateDataObject(IntPtr folder, uint count, IntPtr items, IntPtr inner, ref Guid id, out ComData data);

    [DllImport("ole32.dll")]
    static extern int DoDragDrop(ComData data, IDropSource source, int allowed, out int effect);

    [DllImport("kernel32.dll")]
    static extern IntPtr GlobalAlloc(uint flags, nuint bytes);

    [DllImport("kernel32.dll")]
    static extern IntPtr GlobalLock(IntPtr memory);

    [DllImport("kernel32.dll")]
    static extern bool GlobalUnlock(IntPtr memory);

    [DllImport("kernel32.dll")]
    static extern IntPtr GlobalFree(IntPtr memory);

    [DllImport("gdi32.dll")]
    static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapInfo info, uint usage, out IntPtr bits, IntPtr section, uint offset);

    [DllImport("gdi32.dll")]
    static extern bool DeleteObject(IntPtr handle);
}
