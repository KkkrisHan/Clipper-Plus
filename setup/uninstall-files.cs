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

    static IOException Error(string path, int code) {
        return new IOException(path + " (" + code + ") " + new Win32Exception(code).Message);
    }
    static SafeFileHandle Open(string path, bool remove, out Info info) {
        // BACKUP_SEMANTICS | OPEN_REPARSE_POINT. Never open a link's target.
        var file = CreateFile(path, remove ? 0x10080u : 0x80u, 3, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
        if (file.IsInvalid || !GetFileInformationByHandle(file, out info)) {
            int code = Marshal.GetLastWin32Error();
            file.Dispose();
            throw Error(path, code);
        }
        return file;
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
            throw Error(path, code);
        }
        try {
            do {
                if (entry.Name != "." && entry.Name != "..") yield return entry;
            } while (FindNextFile(search, out entry));
            int code = Marshal.GetLastWin32Error();
            if (code != 18) throw Error(path, code);
        } finally { FindClose(search); }
    }

    static void Visit(string path, bool remove, string expected, List<string> results, bool rejectLinks) {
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
                        try { Visit(child, remove, null, results, rejectLinks); }
                        catch (IOException e) {
                            if (!remove) throw;
                            results.Add(e.Message);
                        }
                    }
                }
            }
            if (remove) {
                // FileDispositionInfoEx permits read-only files without changing other hard links.
                uint flags = 1 | 16;
                if (!SetFileInformationByHandle(file, 21, ref flags, 4)) {
                    flags = 1;
                    if (!SetFileInformationByHandle(file, 4, ref flags, 4))
                        throw Error(path, Marshal.GetLastWin32Error());
                }
            }
        }
    }

    public static string[] Walk(string root, string expected, bool remove, bool rejectLinks = false) {
        if (String.IsNullOrEmpty(expected) || !System.Text.RegularExpressions.Regex.IsMatch(root, @"^[a-zA-Z]:\\[^\\]") ||
            Path.GetFullPath(root) != root) throw new IOException("Invalid project root: " + root);
        var held = new Stack<SafeFileHandle>();
        var results = new List<string>();
        try {
            for (int i = root.IndexOf('\\', 3); i >= 0; i = root.IndexOf('\\', i + 1)) {
                Info parent;
                held.Push(Open(@"\\?\" + root.Substring(0, i), false, out parent));
                if ((parent.Attributes & (Directory | Reparse)) != Directory)
                    throw new IOException("Unsafe parent: " + root.Substring(0, i));
            }
            try { Visit(@"\\?\" + root, remove, expected, results, rejectLinks); }
            catch (IOException e) {
                if (!remove) throw;
                results.Add(e.Message);
            }
            return results.ToArray();
        } finally { while (held.Count > 0) held.Pop().Dispose(); }
    }
}
