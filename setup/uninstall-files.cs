// Windows PowerShell 5.1's recursive removal can follow directory junctions.
// Keep ancestors open without delete sharing and delete the inspected object by handle.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class ClipperTree {
    const uint Directory = 16, Reparse = 1024;
    [StructLayout(LayoutKind.Sequential)]
    struct Info {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Access, Written;
        public uint Volume, High, Low, Links, IndexHigh, IndexLow;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Entry {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Access, Written;
        public uint High, Low, Reserved1, Reserved2;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string Short;
    }
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr sa, uint mode, uint flags, IntPtr template);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle file, out Info info);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint size, uint flags);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle file, int kind, ref uint data, uint size);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr FindFirstFile(string path, out Entry entry);
    [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool FindNextFile(IntPtr search, out Entry entry);
    [DllImport("kernel32")] static extern bool FindClose(IntPtr search);

    [StructLayout(LayoutKind.Sequential)]
    struct IoStatus { public IntPtr Status, Size; }
    [DllImport("ntdll")]
    static extern int NtQueryInformationFile(SafeFileHandle file, out IoStatus status, IntPtr data, int size, int kind);

    // FileProcessIdsUsingFileInformation is reserved. A missing or partial list proves nothing.
    static int[] Users(SafeFileHandle file) {
        const int size = 65536;
        var buffer = Marshal.AllocHGlobal(size);
        try {
            IoStatus io;
            if (NtQueryInformationFile(file, out io, buffer, size, 47) != 0 || io.Size.ToInt64() < 4)
                return new int[0];
            int count = Marshal.ReadInt32(buffer);
            if (count < 1 || count >= size / IntPtr.Size || (count + 1) * IntPtr.Size > io.Size.ToInt64())
                return new int[0];
            var ids = new List<int>();
            for (int i = 1; i <= count; i++) {
                int id = Marshal.ReadIntPtr(buffer, i * IntPtr.Size).ToInt32();
                if (!ids.Contains(id)) ids.Add(id);
            }
            return ids.ToArray();
        } catch (EntryPointNotFoundException) { return new int[0]; }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    public sealed class Failure : IOException {
        public readonly string Operation, Path;
        public readonly int Code;
        internal Failure(string operation, string path, int code)
            : base(operation + " " + path + " (" + code + ") " + new Win32Exception(code).Message) {
            Operation = operation;
            Path = path;
            Code = code;
        }

        public bool DeleteBlocked { get; private set; }
        public int[] Inspect(string root, string expected) {
            DeleteBlocked = false;
            string prefix = @"\\?\" + root;
            if (Code != 32 || (Path != prefix && !Path.StartsWith(prefix + "\\", StringComparison.Ordinal)))
                throw new IOException("Invalid lock target: " + Path);
            var held = new Stack<SafeFileHandle>();
            try {
                HoldParents(Path, held);
                Info info;
                using (var file = Open(Path, false, out info)) {
                    if (Identity(root) != expected || (Path == prefix && Id(info) != expected))
                        throw new IOException("Project directory was replaced: " + root);
                    if (Operation == "CreateFile") {
                        try {
                            using (Open(Path, true, out info)) return null;
                        } catch (Failure e) {
                            if (e.Code != 32 || e.Operation != "CreateFile") throw;
                        }
                    }
                    // Distinguish a denial of DELETE from a conflict with our stricter pin.
                    using (var probe = CreateFile(Path, 0x10080, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
                        if (probe.IsInvalid) {
                            int code = Marshal.GetLastWin32Error();
                            if (code != 32) throw new Failure("CreateFile", Path, code);
                            DeleteBlocked = true;
                        }
                    }
                    return Users(file);
                }
            } catch (Failure e) {
                if (e.Code == 2 || e.Code == 3) return null;
                throw;
            } finally { while (held.Count > 0) held.Pop().Dispose(); }
        }
    }
    static SafeFileHandle Open(string path, bool remove, out Info info) {
        // BACKUP_SEMANTICS | OPEN_REPARSE_POINT. Never open a link's target.
        var file = CreateFile(path, remove ? 0x10080u : 0x80u, 3, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
        if (file.IsInvalid) throw new Failure("CreateFile", path, Marshal.GetLastWin32Error());
        if (!GetFileInformationByHandle(file, out info)) {
            int code = Marshal.GetLastWin32Error();
            file.Dispose();
            throw new Failure("GetFileInformationByHandle", path, code);
        }
        return file;
    }

    public static string FinalDirectoryPath(string directory) {
        // Follow aliases for comparison and release the handle before any uninstall work.
        using (var file = CreateFile(directory, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            if (file.IsInvalid) throw new Win32Exception();
            var path = new StringBuilder(32768);
            uint length = GetFinalPathNameByHandle(file, path, (uint)path.Capacity, 1); // VOLUME_NAME_GUID
            if (length == 0) throw new Win32Exception();
            if (length >= path.Capacity) throw new IOException("Directory path is too long: " + directory);
            return path.ToString().TrimEnd('\\');
        }
    }

    public static string Identity(string root) {
        Info info;
        using (var file = Open(@"\\?\" + root, false, out info)) {
            var path = new StringBuilder(32768);
            uint length = GetFinalPathNameByHandle(file, path, (uint)path.Capacity, 0);
            if (length == 0 || (info.Attributes & (Directory | Reparse)) != Directory ||
                !String.Equals(path.ToString(), @"\\?\" + root, StringComparison.OrdinalIgnoreCase))
                throw new IOException("Unsafe directory or alias: " + root);
            return Id(info);
        }
    }
    static string Id(Info info) {
        return String.Join("-", info.Volume, info.IndexHigh, info.IndexLow, info.Created.dwHighDateTime, info.Created.dwLowDateTime);
    }

    static IEnumerable<Entry> Children(string path) {
        Entry entry;
        var search = FindFirstFile(path + @"\*", out entry);
        if (search == new IntPtr(-1)) {
            int code = Marshal.GetLastWin32Error();
            if (code == 2) yield break;
            throw new Failure("FindFirstFile", path, code);
        }
        try {
            do {
                if (entry.Name != "." && entry.Name != "..") yield return entry;
            } while (FindNextFile(search, out entry));
            int code = Marshal.GetLastWin32Error();
            if (code != 18) throw new Failure("FindNextFile", path, code);
        } finally { FindClose(search); }
    }

    static void Visit(string path, bool remove, string expected, List<string> results, bool rejectLinks, List<Failure> locks) {
        try { VisitEntry(path, remove, expected, results, rejectLinks, locks); }
        catch (IOException e) {
            if (!remove) throw;
            results.Add(e.Message);
            var failure = e as Failure;
            if (locks != null && failure != null && failure.Code == 32) locks.Add(failure);
        }
    }

    static void VisitEntry(string path, bool remove, string expected, List<string> results, bool rejectLinks, List<Failure> locks) {
        Info info;
        using (var file = Open(path, remove, out info)) {
            bool tree = (info.Attributes & (Directory | Reparse)) == Directory;
            if (expected != null && (!tree || Id(info) != expected))
                throw new IOException("Project directory was replaced: " + path);

            if (tree) {
                foreach (Entry item in Children(path)) {
                    string child = path + "\\" + item.Name;
                    if (rejectLinks && (item.Attributes & Reparse) != 0)
                        throw new IOException("Redirected Python file or directory: " + child);
                    if (!remove && (expected != null || (item.Attributes & Reparse) != 0 ||
                        item.Name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ||
                        item.Name.EndsWith(".dist-info", StringComparison.OrdinalIgnoreCase) ||
                        item.Name == "pyvenv.cfg" || item.Name == "site-packages" ||
                        path.EndsWith(@"\downloads") || path.EndsWith(@"\runtime") ||
                        path.EndsWith(@"\models") || path.EndsWith(@"\diarization")))
                        results.Add(child.Substring(4));
                    if (remove || (item.Attributes & (Directory | Reparse)) == Directory) {
                        Visit(child, remove, null, results, rejectLinks, locks);
                    }
                }
            }
            if (remove) {
                // Unlink even with delete-sharing readers. Never change attributes on other hard links.
                uint flags = 1 | 2 | 16;
                if (!SetFileInformationByHandle(file, 21, ref flags, 4)) {
                    int code = Marshal.GetLastWin32Error();
                    if (code == 32) throw new Failure("SetFileInformationByHandle (FileDispositionInfoEx)", path, code);
                    flags = 1;
                    if (!SetFileInformationByHandle(file, 4, ref flags, 4))
                        throw new Failure("SetFileInformationByHandle (FileDispositionInfo)", path, Marshal.GetLastWin32Error());
                }
            }
        }
    }

    static void HoldParents(string path, Stack<SafeFileHandle> held) {
        for (int i = path.IndexOf('\\', 7); i >= 0; i = path.IndexOf('\\', i + 1)) {
            Info parent;
            held.Push(Open(path.Substring(0, i), false, out parent));
            if ((parent.Attributes & (Directory | Reparse)) != Directory)
                throw new IOException("Unsafe parent: " + path.Substring(0, i));
        }
    }

    [DllImport("kernel32")] static extern bool IsProcessCritical(IntPtr process, out bool critical);
    [DllImport("kernel32")] static extern bool GetProcessInformation(IntPtr process, int kind, out uint level, int size);
    public static bool CanStop(IntPtr process) {
        bool critical;
        uint level;
        return IsProcessCritical(process, out critical) && !critical &&
            GetProcessInformation(process, 7, out level, 4) && level == 0xfffffffe; // PROTECTION_LEVEL_NONE
    }

    [DllImport("user32")] static extern IntPtr GetShellWindow();
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    public static int ShellPid() {
        int pid;
        return GetWindowThreadProcessId(GetShellWindow(), out pid) == 0 ? 0 : pid;
    }

    public static string[] Walk(string root, string expected, bool remove, bool rejectLinks = false, List<Failure> locks = null) {
        if (String.IsNullOrEmpty(expected) || !System.Text.RegularExpressions.Regex.IsMatch(root, @"^[a-zA-Z]:\\[^\\]") ||
            Path.GetFullPath(root) != root) throw new IOException("Invalid project root: " + root);
        var held = new Stack<SafeFileHandle>();
        var results = new List<string>();
        try {
            HoldParents(@"\\?\" + root, held);
            Visit(@"\\?\" + root, remove, expected, results, rejectLinks, locks);
            return results.ToArray();
        } finally { while (held.Count > 0) held.Pop().Dispose(); }
    }
}
