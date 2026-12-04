using System.Collections;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using Microsoft.Win32.SafeHandles;

namespace JEditor;

// Burning a project onto a CD or DVD (Blu-ray too), with Windows' own
// IMAPI2: no admin, nothing installed.
//
//   Burners  the disc burners and what's in each: blank, open (more can be
//            added) or closed, rewritable, the room left
//   List     the project's files and sizes, for the page to split it
//            across discs (disc.js plan)
//   Write    a project (or one disc's share of it) onto the disc, as a data
//            disc any computer reads (ISO 9660, Joliet and UDF): closed for
//            CD/DVD players, or left open so a later burn adds on top; at a
//            speed; an RW disc erased first if asked; checked after by
//            reading every file back; ejected after if asked
//
// How far it's got comes from counting the bytes the drive reads from the
// disc image (CountingStream), since IMAPI2's own progress events can't be
// had on many PCs (0x80040202). Stages: preparing, erasing, writing,
// finishing (closing the disc), checking.
//
// IMAPI2 is used through late binding (dynamic): its COM objects by their
// ProgIDs, no interop assembly.
static class Burn
{
    const int FsIso9660 = 1, FsJoliet = 2, FsUdf = 4;
    const int SectorSize = 2048;
    // IMAPI_FORMAT2_DATA_MEDIA_STATE
    const int StateAppendable = 0x4, StateFinalized = 0x4000, StateWriteProtected = 0x2000, StateDamaged = 0x400;

    // A burn going on: the sidebar's look at the drives leaves the drive
    // alone till it's done (and gets the last answer)
    static int busy;
    static List<Burner> lastBurners = new();
    public static bool Busy => Volatile.Read(ref busy) > 0;

    static dynamic Create(string progId)
    {
        var type = Type.GetTypeFromProgID(progId) ?? throw new InvalidOperationException("Burning discs isn't available on this PC");
        return Activator.CreateInstance(type) ?? throw new InvalidOperationException("Burning discs isn't available on this PC");
    }

    // IMAPI_MEDIA_PHYSICAL_TYPE → a name
    static string MediaName(int type) => type switch
    {
        1 => "CD-ROM", 2 => "CD-R", 3 => "CD-RW",
        4 => "DVD-ROM", 5 => "DVD-RAM", 6 => "DVD+R", 7 => "DVD+RW", 8 => "DVD+R DL",
        9 => "DVD-R", 10 => "DVD-RW", 11 => "DVD-R DL", 12 => "Disc",
        13 => "DVD+RW DL", 14 => "HD DVD-ROM", 15 => "HD DVD-R", 16 => "HD DVD-RAM",
        17 => "BD-ROM", 18 => "BD-R", 19 => "BD-RE",
        _ => "Disc"
    };

    // Rewritable: CD-RW, DVD-RAM, DVD+RW, DVD-RW, DVD+RW DL, BD-RE
    static bool Rewritable(int type) => type is 3 or 5 or 7 or 10 or 13 or 19;
    // Erased as a whole (the rest are simply written over)
    static bool Erasable(int type) => type is 3 or 10;

    // IMAPI2 on a thread of its own (a single-threaded apartment, as its
    // COM objects like best for looking), so the window keeps going
    public static Task<T> RunAsync<T>(Func<T> work) => Run(work, ApartmentState.STA);

    // A burn on a thread of the multithreaded apartment: the drive reads
    // the disc image (CountingStream) from threads of its own, which then
    // reach the image straight, not through a message queue
    public static Task<T> RunWriteAsync<T>(Func<T> work) => Run(work, ApartmentState.MTA);

    static Task<T> Run<T>(Func<T> work, ApartmentState apartment)
    {
        var done = new TaskCompletionSource<T>();
        var thread = new Thread(() =>
        {
            try { done.SetResult(work()); }
            catch (Exception ex) { done.SetException(ex); }
        }) { IsBackground = true, Name = "jEditor burn" };
        if (OperatingSystem.IsWindows()) thread.SetApartmentState(apartment);
        thread.Start();
        return done.Task;
    }

    // What's in a burner, from its data format: (media, blank, open, rewritable, room)
    // (an object, so what it gives back is typed: called with a dynamic, it wouldn't be)
    static (string media, int type, bool blank, bool open, long free) Media(object format)
    {
        dynamic fmt = format;
        int type = (int)fmt.CurrentPhysicalMediaType;
        bool blank = (bool)fmt.MediaHeuristicallyBlank;
        int state = 0;
        try { state = (int)fmt.CurrentMediaStatus; } catch { /* not said */ }
        bool open = !blank && (state & StateAppendable) != 0 && (state & (StateFinalized | StateWriteProtected | StateDamaged)) == 0;
        long free = (long)(int)fmt.FreeSectorsOnMedia * SectorSize;
        return (MediaName(type), type, blank, open, free);
    }

    // A burner and what's in it. CanWrite: blank, or open with room; a
    // rewritable disc with files on it can be erased (or written over) first
    public sealed record Burner(string Id, string Name, string Drive, string Media, bool Blank, bool Open, bool Rewritable, long Free, bool CanWrite)
    {
        public object Json => new { id = Id, name = Name, drive = Drive, media = Media, blank = Blank, open = Open, rewritable = Rewritable, free = Free, canWrite = CanWrite };
    }

    // Every burner
    public static List<Burner> Burners()
    {
        if (Busy) return lastBurners;
        var list = new List<Burner>();
        dynamic master;
        try { master = Create("IMAPI2.MsftDiscMaster2"); } catch { return list; }
        if (!(bool)master.IsSupportedEnvironment) return list;
        foreach (object o in (IEnumerable)master)
        {
            var id = o as string;
            if (string.IsNullOrEmpty(id)) continue;
            try
            {
                dynamic rec = Create("IMAPI2.MsftDiscRecorder2");
                rec.InitializeDiscRecorder(id);
                string name = $"{((string)rec.VendorId ?? "").Trim()} {((string)rec.ProductId ?? "").Trim()}".Trim();
                string drive = "";
                if (rec.VolumePathNames is object[] paths && paths.Length > 0) drive = paths[0] as string ?? "";
                dynamic fmt = Create("IMAPI2.MsftDiscFormat2Data");
                bool supported = (bool)fmt.IsRecorderSupported(rec);
                string media = "none";
                bool blank = false, open = false, rewritable = false, inside = false;
                long free = 0;
                if (supported)
                {
                    try
                    {
                        if ((bool)fmt.IsCurrentMediaSupported(rec))
                        {
                            fmt.Recorder = rec;
                            inside = true;
                            var m = Media((object)fmt);
                            (media, blank, open, free) = (m.media, m.blank, m.open, m.free);
                            rewritable = Rewritable(m.type);
                        }
                    }
                    catch { /* no disc, or one it can't write */ }
                }
                list.Add(new Burner(id, name.Length > 0 ? name : "Disc drive", drive, media, blank, open, rewritable, free,
                    supported && inside && (blank || open) && free > 0));
            }
            catch (Exception ex)
            {
                Log.Write($"Burn: couldn't look at {id}: {ex.Message}");
            }
        }
        lastBurners = list;
        return list;
    }

    // ---- The project's files ----

    static readonly EnumerationOptions Walk = new()
    {
        RecurseSubdirectories = true, IgnoreInaccessible = true,
        AttributesToSkip = FileAttributes.Hidden | FileAttributes.System
    };

    // Not for the disc: jEditor's own .jeditor folder, dot files
    static bool Skipped(string rel) => rel.Split('/').Any(p => p.StartsWith('.') || p.StartsWith('$'));

    static string Rel(string folder, string file) => Path.GetRelativePath(folder, file).Replace('\\', '/');

    // Every file in the project that goes on a disc: [(rel with '/', bytes)]
    public static List<(string Rel, long Bytes)> Files(string folder)
    {
        if (!Directory.Exists(folder)) throw new InvalidOperationException("The folder isn't there any more");
        var list = new List<(string, long)>();
        foreach (var f in new DirectoryInfo(folder).EnumerateFiles("*", Walk))
        {
            var rel = Rel(folder, f.FullName);
            if (Skipped(rel)) continue;
            try { list.Add((rel, f.Length)); } catch (IOException) { /* gone */ }
        }
        return list;
    }

    // A disc's share (items: top-level folders whole, or files by their
    // path), as the files in it
    static List<(string Rel, string Full)> FilesOf(string folder, string[] items)
    {
        var list = new List<(string, string)>();
        foreach (var item in items)
        {
            var full = Inside(folder, item);
            if (Directory.Exists(full))
            {
                foreach (var f in new DirectoryInfo(full).EnumerateFiles("*", Walk))
                {
                    var rel = Rel(folder, f.FullName);
                    if (!Skipped(rel)) list.Add((rel, f.FullName));
                }
            }
            else if (File.Exists(full)) list.Add((item.Replace('\\', '/'), full));
        }
        return list;
    }

    static string Inside(string folder, string rel)
    {
        var full = Path.GetFullPath(Path.Combine(folder, rel.Replace('/', Path.DirectorySeparatorChar)));
        var root = Path.GetFullPath(folder).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Not in the project: " + rel);
        return full;
    }

    // The top-level things in the project that go on a disc
    static string[] TopItems(string folder) =>
        new DirectoryInfo(folder).EnumerateFileSystemInfos()
            .Where(i => (i.Attributes & (FileAttributes.Hidden | FileAttributes.System)) == 0 && !Skipped(i.Name))
            .Select(i => i.Name).ToArray();

    // ---- Burning ----

    public sealed record Job(string Burner, string Folder, string[]? Items, string Label, bool Close, string Speed, bool Verify, bool Eject, bool Erase);

    public sealed record Result(long Bytes, bool Checked, List<string> Different, string? NotChecked);

    // A disc burned. progress(stage, done, total): bytes while writing and
    // checking, 0 and 0 for a stage that can't say (preparing, erasing,
    // finishing). Cancelled → OperationCanceledException (the disc may be
    // spoiled: the page says so before)
    public static Result Write(Job job, Action<string, long, long> progress, CancellationToken cancel)
    {
        Interlocked.Increment(ref busy);
        progress = Throttled(progress);
        var streams = new List<IStream>();
        try
        {
            if (!Directory.Exists(job.Folder)) throw new InvalidOperationException("The folder isn't there any more");
            progress("preparing", 0, 0);
            dynamic rec = Create("IMAPI2.MsftDiscRecorder2");
            rec.InitializeDiscRecorder(job.Burner);
            dynamic fmt = Format(rec);
            var m = Media((object)fmt);
            int blocks = (int)fmt.FreeSectorsOnMedia;
            if (!m.blank && !m.open)
            {
                if (!job.Erase || !Rewritable(m.type)) throw new InvalidOperationException($"The {m.media} isn't blank: put in a blank disc");
                if (Erasable(m.type))
                {
                    progress("erasing", 0, 0);
                    dynamic erase = Create("IMAPI2.MsftDiscFormat2Erase");
                    erase.Recorder = rec;
                    erase.ClientName = "jEditor";
                    erase.FullErase = false;
                    erase.EraseMedia();
                    fmt = Format(rec);
                    m = Media((object)fmt);
                    blocks = (int)fmt.FreeSectorsOnMedia;
                    progress("preparing", 0, 0);
                }
                else
                {
                    // DVD+RW, DVD-RAM, BD-RE: written over from the start, all of it
                    blocks = (int)fmt.TotalSectorsOnMedia;
                    m = m with { free = (long)blocks * SectorSize };
                }
            }
            cancel.ThrowIfCancellationRequested();
            fmt.ForceMediaToBeClosed = job.Close;
            SetSpeed(fmt, job.Speed);

            // The disc's file system: what's on an open disc already, and
            // this disc's share of the project at its top
            dynamic fsi = Create("IMAPI2FS.MsftFileSystemImage");
            fsi.ChooseImageDefaults(rec);
            fsi.FileSystemsToCreate = FsIso9660 | FsJoliet | FsUdf;
            if (m.open)
            {
                fsi.MultisessionInterfaces = fmt.MultisessionInterfaces;
                fsi.ImportFileSystem();
            }
            fsi.FreeMediaBlocks = blocks;
            fsi.VolumeName = VolumeName(job.Label);
            var items = job.Items is { Length: > 0 } ? job.Items : TopItems(job.Folder);
            var files = FilesOf(job.Folder, items);
            long size = files.Sum(f => { try { return new FileInfo(f.Full).Length; } catch { return 0L; } });
            if (size > m.free) throw new InvalidOperationException($"It doesn't fit: it needs {Size(size)}, and the {m.media} has room for {Size(m.free)}");
            dynamic root = fsi.Root;
            foreach (var item in items)
            {
                cancel.ThrowIfCancellationRequested();
                var full = Inside(job.Folder, item);
                var inImage = item.Replace('/', '\\').Trim('\\');
                // An older burn's copy on an open disc: this one takes its place
                // (the old one is hidden, its room not given back)
                int there = (int)fsi.Exists("\\" + inImage);
                if (there == 1) root.RemoveTree(inImage);
                else if (there == 2) root.Remove(inImage);
                if (Directory.Exists(full))
                {
                    var parent = Path.GetDirectoryName(inImage) ?? "";
                    if (parent.Length == 0) root.AddTree(full, true);
                    else
                    {
                        Folders(fsi, root, inImage);
                        foreach (var f in FilesOf(job.Folder, [item])) AddFile(fsi, root, f.Rel, f.Full, streams);
                    }
                }
                else if (File.Exists(full)) AddFile(fsi, root, item, full, streams);
            }
            cancel.ThrowIfCancellationRequested();
            dynamic image;
            try { image = fsi.CreateResultImage(); }
            catch (COMException ex)
            {
                Log.Write($"Burn: the image: {ex.Message}");
                throw new InvalidOperationException($"It doesn't fit on the {m.media}: put in a bigger disc");
            }
            var inner = (IStream)image.ImageStream;
            long total = (long)(int)image.TotalBlocks * (int)image.BlockSize;

            // Written: the bytes the drive has read from the image. All read
            // means it's closing the disc
            bool finishing = false;
            var counted = new CountingStream(inner, cancel, done =>
            {
                if (done >= total) { if (!finishing) { finishing = true; progress("finishing", 0, 0); } }
                else progress("writing", done, total);
            });
            progress("writing", 0, total);
            try
            {
                fmt.Write(new UnknownWrapper(counted));
            }
            catch (Exception) when (cancel.IsCancellationRequested)
            {
                throw new OperationCanceledException();
            }
            Log.Write($"Burn: wrote {total} bytes ({files.Count} files) to the {m.media}{(job.Close ? ", closed" : ", left open")}");

            // Checked: every file read back from the disc and compared
            List<string> different = new();
            string? notChecked = null;
            bool isChecked = false;
            if (job.Verify)
            {
                notChecked = Check(rec, job.Folder, files, size, progress, cancel, different);
                isChecked = notChecked is null;
            }
            if (job.Eject)
            {
                try { rec.EjectMedia(); } catch (Exception ex) { Log.Write($"Burn: couldn't eject: {ex.Message}"); }
            }
            return new Result(total, isChecked, different, notChecked);
        }
        finally
        {
            foreach (var s in streams) { try { Marshal.ReleaseComObject(s); } catch { /* gone */ } }
            Interlocked.Decrement(ref busy);
        }
    }

    // How far it's got, said at most four times a second (a new stage, and
    // the end, straight away)
    static Action<string, long, long> Throttled(Action<string, long, long> progress)
    {
        var gate = new object();
        long last = 0;
        string stage = "";
        return (s, done, total) =>
        {
            lock (gate)
            {
                var now = Environment.TickCount64;
                if (s == stage && now - last < 250 && done < total) return;
                stage = s;
                last = now;
            }
            progress(s, done, total);
        };
    }

    static dynamic Format(dynamic rec)
    {
        dynamic fmt = Create("IMAPI2.MsftDiscFormat2Data");
        if (!(bool)fmt.IsRecorderSupported(rec)) throw new InvalidOperationException("This drive can't burn discs");
        if (!(bool)fmt.IsCurrentMediaSupported(rec)) throw new InvalidOperationException("There's no disc in the drive that it can write: put in a blank CD or DVD");
        fmt.Recorder = rec;
        fmt.ClientName = "jEditor";
        return fmt;
    }

    // Three plain speeds: the drive's own choice for the disc (best), its
    // fastest, or its slowest (safe: older drives, cheap discs)
    static void SetSpeed(dynamic fmt, string speed)
    {
        if (speed != "fast" && speed != "safe") return;
        try
        {
            var speeds = new List<int>();
            if (fmt.SupportedWriteSpeeds is object[] all) foreach (var s in all) { var v = Convert.ToInt32(s); if (v > 0) speeds.Add(v); }
            if (speeds.Count > 0) fmt.SetWriteSpeed(speed == "fast" ? speeds.Max() : speeds.Min(), false);
        }
        catch (Exception ex) { Log.Write($"Burn: couldn't set the speed: {ex.Message}"); }
    }

    // The folders on the way to a folder (or a file's folder), in the image
    static void Folders(dynamic fsi, dynamic root, string inImage)
    {
        var parts = inImage.Split('\\', StringSplitOptions.RemoveEmptyEntries);
        var at = "";
        foreach (var p in parts)
        {
            at = at.Length == 0 ? p : at + "\\" + p;
            if ((int)fsi.Exists("\\" + at) == 0) root.AddDirectory(at);
        }
    }

    static void AddFile(dynamic fsi, dynamic root, string rel, string full, List<IStream> streams)
    {
        var inImage = rel.Replace('/', '\\');
        var parent = Path.GetDirectoryName(inImage) ?? "";
        if (parent.Length > 0) Folders(fsi, root, parent);
        if ((int)fsi.Exists("\\" + inImage) != 0) return;
        SHCreateStreamOnFileEx(full, 0x20 /* STGM_READ | STGM_SHARE_DENY_WRITE */, 0, false, null, out var stream);
        streams.Add(stream);
        root.AddFile(inImage, stream);
    }

    // The files read back from the disc and compared with the project's.
    // → null when it could check, else why not
    static string? Check(dynamic rec, string folder, List<(string Rel, string Full)> files, long size,
        Action<string, long, long> progress, CancellationToken cancel, List<string> different)
    {
        progress("checking", 0, size);
        string drive = "";
        try { if (rec.VolumePathNames is object[] paths && paths.Length > 0) drive = paths[0] as string ?? ""; } catch { }
        if (drive.Length == 0) return "the drive has no letter";
        // Windows takes a moment to see what's on the disc now; if it
        // doesn't, the disc goes out and back in
        if (!Ready(drive, 60, cancel))
        {
            try { rec.EjectMedia(); rec.CloseTray(); } catch { /* a slim drive's tray doesn't close itself */ }
            if (!Ready(drive, 60, cancel)) return "Windows didn't open the disc after burning";
        }
        long done = 0;
        var a = new byte[1 << 20];
        var b = new byte[1 << 20];
        foreach (var (rel, full) in files)
        {
            cancel.ThrowIfCancellationRequested();
            var on = Path.Combine(drive, rel.Replace('/', '\\'));
            try
            {
                using var x = new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 1 << 16);
                using var y = new FileStream(on, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 16);
                bool same = x.Length == y.Length;
                while (same)
                {
                    cancel.ThrowIfCancellationRequested();
                    int n = x.ReadAtLeast(a, a.Length, false);
                    int m = y.ReadAtLeast(b, n, false);
                    if (n != m || !a.AsSpan(0, n).SequenceEqual(b.AsSpan(0, m))) { same = false; break; }
                    done += n;
                    progress("checking", Math.Min(done, size), size);
                    if (n == 0) break;
                }
                if (!same) different.Add(rel);
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception ex)
            {
                Log.Write($"Burn: checking {rel}: {ex.Message}");
                different.Add(rel);
            }
        }
        Log.Write($"Burn: checked {files.Count} files, {different.Count} different");
        return null;
    }

    static bool Ready(string drive, int seconds, CancellationToken cancel)
    {
        for (int i = 0; i < seconds * 2; i++)
        {
            cancel.ThrowIfCancellationRequested();
            try { if (new DriveInfo(drive).IsReady) return true; } catch { /* not yet */ }
            Thread.Sleep(500);
        }
        return false;
    }

    // Joliet keeps 16 characters of a disc's name; ISO 9660 wants plain ones
    public static string VolumeName(string label)
    {
        var chars = (label ?? "").Where(c => char.IsLetterOrDigit(c) || c == ' ' || c == '_' || c == '-').ToArray();
        var name = new string(chars).Trim();
        if (name.Length == 0) name = "Photos";
        return name.Length > 16 ? name[..16].Trim() : name;
    }

    static string Size(long bytes) => bytes >= 1L << 30 ? $"{bytes / (double)(1L << 30):0.0} GB" : $"{bytes / (double)(1L << 20):0} MB";

    // ---- A disc in a drive, without asking the burner (the sidebar) ----

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DeviceIoControl(SafeFileHandle device, uint code, IntPtr inBuffer, uint inSize, IntPtr outBuffer, uint outSize, out uint returned, IntPtr overlapped);

    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateStreamOnFileEx(string file, uint mode, uint attributes, bool create, IStream? template, out IStream stream);

    const uint IoctlStorageCheckVerify2 = 0x002D0800;

    // Whether there's a disc in the drive ("E:\"), blank or not: asked of
    // the drive itself, which is quick (a blank disc is never "ready")
    public static bool DiscIn(string drive)
    {
        if (!OperatingSystem.IsWindows()) return false;
        try
        {
            using var h = CreateFile(@"\\.\" + drive.TrimEnd('\\'), 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
            if (h.IsInvalid) return false;
            return DeviceIoControl(h, IoctlStorageCheckVerify2, IntPtr.Zero, 0, IntPtr.Zero, 0, out _, IntPtr.Zero);
        }
        catch { return false; }
    }

    // The disc drives and what's in them, as a line that changes when a
    // disc goes in or out (MainForm watches it)
    public static string DiscState()
    {
        if (Busy) return "";
        var parts = new List<string>();
        foreach (var d in DriveInfo.GetDrives())
        {
            if (d.DriveType != DriveType.CDRom) continue;
            bool ready = false;
            try { ready = d.IsReady; } catch { }
            parts.Add($"{d.Name}{(ready ? "r" : DiscIn(d.Name) ? "b" : "-")}");
        }
        return string.Join(",", parts);
    }

    // The disc image, handed to the drive: counts what it reads
    // (Read → done), and stops it when cancelled
    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.None)]
    public sealed class CountingStream : IStream
    {
        readonly IStream inner;
        readonly CancellationToken cancel;
        readonly Action<long> report;
        long position;

        public CountingStream(IStream inner, CancellationToken cancel, Action<long> report)
        {
            this.inner = inner;
            this.cancel = cancel;
            this.report = report;
        }

        public void Read(byte[] pv, int cb, IntPtr pcbRead)
        {
            if (cancel.IsCancellationRequested) throw new COMException("Stopped", unchecked((int)0x80004004)); // E_ABORT
            var read = Marshal.AllocHGlobal(sizeof(int));
            try
            {
                Marshal.WriteInt32(read, 0);
                inner.Read(pv, cb, read);
                int n = Marshal.ReadInt32(read);
                if (pcbRead != IntPtr.Zero) Marshal.WriteInt32(pcbRead, n);
                report(Interlocked.Add(ref position, n));
            }
            finally { Marshal.FreeHGlobal(read); }
        }

        public void Seek(long dlibMove, int dwOrigin, IntPtr plibNewPosition)
        {
            var to = Marshal.AllocHGlobal(sizeof(long));
            try
            {
                Marshal.WriteInt64(to, 0);
                inner.Seek(dlibMove, dwOrigin, to);
                long p = Marshal.ReadInt64(to);
                Interlocked.Exchange(ref position, p);
                if (plibNewPosition != IntPtr.Zero) Marshal.WriteInt64(plibNewPosition, p);
            }
            finally { Marshal.FreeHGlobal(to); }
        }

        public void Write(byte[] pv, int cb, IntPtr pcbWritten) => inner.Write(pv, cb, pcbWritten);
        public void SetSize(long libNewSize) => inner.SetSize(libNewSize);
        public void CopyTo(IStream pstm, long cb, IntPtr pcbRead, IntPtr pcbWritten) => inner.CopyTo(pstm, cb, pcbRead, pcbWritten);
        public void Commit(int grfCommitFlags) => inner.Commit(grfCommitFlags);
        public void Revert() => inner.Revert();
        public void LockRegion(long libOffset, long cb, int dwLockType) => inner.LockRegion(libOffset, cb, dwLockType);
        public void UnlockRegion(long libOffset, long cb, int dwLockType) => inner.UnlockRegion(libOffset, cb, dwLockType);
        public void Stat(out System.Runtime.InteropServices.ComTypes.STATSTG pstatstg, int grfStatFlag) => inner.Stat(out pstatstg, grfStatFlag);
        public void Clone(out IStream ppstm) => inner.Clone(out ppstm);
    }
}
