# 한글 이름의 바로가기를 Windows 표시 언어와 상관없이 읽고 쓴다. WScript.Shell은 한국어 Windows에서만 된다.
if(!('LedgerShortcut' -as [type])){
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
[ComImport, Guid("00021401-0000-0000-C000-000000000046")] class LedgerShellLink {}
[ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
interface ILedgerShellLink {
  void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int size, IntPtr data, uint flags);
  void GetIDList(out IntPtr list);
  void SetIDList(IntPtr list);
  void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, int size);
  void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
  void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int size);
  void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
  void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int size);
  void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
  void GetHotkey(out short key);
  void SetHotkey(short key);
  void GetShowCmd(out int show);
  void SetShowCmd(int show);
  void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, out int index);
  void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
  void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
  void Resolve(IntPtr window, uint flags);
  void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
}
public static class LedgerShortcut {
  static ILedgerShellLink Open(string path) {
    var link=(ILedgerShellLink)new LedgerShellLink();
    ((IPersistFile)link).Load(path,0);
    return link;
  }
  public static string Target(string path) {
    var text=new StringBuilder(1024);
    Open(path).GetPath(text,text.Capacity,IntPtr.Zero,0);
    return text.ToString();
  }
  public static string Folder(string path) {
    var text=new StringBuilder(1024);
    Open(path).GetWorkingDirectory(text,text.Capacity);
    return text.ToString();
  }
  // 있던 바로가기는 대상과 폴더만 바꾸고 나머지는 그대로 둔다.
  public static void Write(string path,string target,string folder,string description) {
    bool exists=System.IO.File.Exists(path);
    var link=exists?Open(path):(ILedgerShellLink)new LedgerShellLink();
    link.SetPath(target);
    link.SetWorkingDirectory(folder);
    if(!exists){link.SetIconLocation(target,0);link.SetDescription(description);}
    ((IPersistFile)link).Save(path,true);
  }
}
'@
}
