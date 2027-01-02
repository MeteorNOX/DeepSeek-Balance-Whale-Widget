# Compile once, then keep the hot loop in C# (adapted from Bongo WhaleNativeHelper.cs).

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

using System.Threading;
using System.Diagnostics;

public class DshWhaleWindows {
  // Optional local animation only. Keep counts by horizontal keyboard band.
  // No mouse buttons, text conversion, per-key history or key events on the pipe.
  private static readonly int[][] bands = {
    new int[]{27,192,9,20,160,162},
    new int[]{112,49,81,65,90,91},
    new int[]{113,50,87,83,88,164},
    new int[]{114,51,69,68,67},
    new int[]{115,52,82,70},
    new int[]{116,53,84,71,86,66},
    new int[]{117,54,89,72,78,32,55,85},
    new int[]{118,56,73,74,77},
    new int[]{119,57,79,75,188},
    new int[]{120,48,80,76,190,165},
    new int[]{121,189,219,186,191,92,93},
    new int[]{122,123,187,221,220,222,8,13,161,163},
    new int[]{33,34,35,36,37,38,39,40,44,45,46,144,145,19,
              96,97,98,99,100,101,102,103,104,105,106,107,109,110,111}
  };
  private static bool Held(int vk) { return GetAsyncKeyState(vk)<0; }
  private static void SampleHands(int[] counts, bool filter) {
    bool shortcut=filter && (Held(17)||Held(18)||Held(91)||Held(92));
    bool dirty=false;
    for (int i=0;i<bands.Length;i++) {
      int n=0;
      foreach (int vk in bands[i]) {
        if (filter && (vk==20 || (vk>=91 && vk<=93) || (vk>=160 && vk<=165))) continue;
        if (Held(vk)) n++;
      }
      // Never synthesize a press on modifier release.
      int held=counts[i+bands.Length];
      int next=Math.Min(n,counts[i]+(shortcut ? 0 : Math.Max(0,n-held)));
      counts[i+bands.Length]=n;
      if (counts[i]!=next) { counts[i]=next; dirty=true; }
    }
    if (dirty) {
      var output=new StringBuilder("hands [");
      for (int i=0;i<bands.Length;i++) {
        if (i>0) output.Append(',');
        output.Append(counts[i]);
      }
      Console.WriteLine(output.Append(']').ToString());
    }
  }
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")]
  private static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")]
  private static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")]
  private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")]
  private static extern int GetWindowLong(IntPtr hWnd, int index);
  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetClassName(IntPtr hWnd, StringBuilder text, int maxCount);
  [DllImport("dwmapi.dll")]
  private static extern int DwmGetWindowAttribute(IntPtr hWnd, int attribute, out RECT rect, int size);
  [DllImport("dwmapi.dll")]
  private static extern int DwmGetWindowAttribute(IntPtr hWnd, int attribute, out int value, int size);

  [StructLayout(LayoutKind.Sequential)]
  private struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)]
  private struct POINT { public int X, Y; }
  [DllImport("user32.dll")]
  private static extern bool GetPhysicalCursorPos(out POINT point);

  private static readonly HashSet<string> IgnoredClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
    "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd",
    "Windows.UI.Core.CoreWindow"
  };

  // Bongo's native sampling cadence, but only inspect the pinned HWND while
  // following. The full z-ordered list is only needed for a drag/drop.
  [DllImport("winmm.dll")]
  private static extern uint timeBeginPeriod(uint period);
  [DllImport("winmm.dll")]
  private static extern uint timeEndPeriod(uint period);
  [DllImport("user32.dll")]
  private static extern short GetAsyncKeyState(int button);

  private static void Append(StringBuilder result, IntPtr hwnd, uint excludedPid) {
    if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return;
    uint pid;
    GetWindowThreadProcessId(hwnd, out pid);
    if (pid == excludedPid || (GetWindowLong(hwnd,-20) & 0x80) != 0) return;
    if (GetWindowTextLength(hwnd) == 0) return;
    var cls = new StringBuilder(256);
    GetClassName(hwnd, cls, cls.Capacity);
    if (IgnoredClasses.Contains(cls.ToString())) return;
    int cloaked;
    if (DwmGetWindowAttribute(hwnd,14,out cloaked,sizeof(int))==0 && cloaked!=0) return;
    RECT rect;
    if (DwmGetWindowAttribute(hwnd,9,out rect,16)!=0 && !GetWindowRect(hwnd,out rect)) return;
    if (rect.Right-rect.Left<120 || rect.Bottom-rect.Top<80) return;
    if (result.Length>1) result.Append(',');
    result.Append("{\"hwnd\":\"").Append(hwnd.ToInt64()).Append("\",\"left\":").Append(rect.Left)
      .Append(",\"top\":").Append(rect.Top).Append(",\"right\":").Append(rect.Right)
      .Append(",\"bottom\":").Append(rect.Bottom).Append('}');
  }

  private static string Snapshot(uint excludedPid, long target) {
    var result = new StringBuilder("[");
    if (target!=0) Append(result,new IntPtr(target),excludedPid);
    else EnumWindows(delegate(IntPtr h, IntPtr p) { Append(result,h,excludedPid); return true; },IntPtr.Zero);
    return result.Append(']').ToString();
  }

  // On Windows 11 a hidden/occluded process can still get ~16 ms waits
  // despite timeBeginPeriod. Use a high-resolution one-shot timer when present.
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
  private static extern IntPtr CreateWaitableTimerEx(IntPtr attributes,string name,uint flags,uint access);
  [DllImport("kernel32.dll")]
  private static extern bool SetWaitableTimer(IntPtr handle,ref long due,int period,IntPtr callback,IntPtr state,bool resume);
  [DllImport("kernel32.dll")]
  private static extern uint WaitForSingleObject(IntPtr handle,uint timeout);
  [DllImport("kernel32.dll")]
  private static extern bool CloseHandle(IntPtr handle);

  private static readonly AutoResetEvent changed = new AutoResetEvent(false);
  private static string command = "idle";
  private static void ReadCommands() {
    try {
      string line;
      while ((line = Console.ReadLine()) != null) {
        command=line;
        changed.Set();
      }
    } finally { command=null; changed.Set(); }
  }
  public static void Run(int parentId, bool typing, bool filter) {
    Process parent=Process.GetProcessById(parentId);
    var reader=new Thread(ReadCommands);
    reader.IsBackground=true;
    reader.Start();
    var clock=Stopwatch.StartNew();
    IntPtr timer=CreateWaitableTimerEx(IntPtr.Zero,null,2,0x00100002);
    long hotUntil=0, checkParent=0;
    int[] counts=typing ? new int[bands.Length*2] : null;
    long nextScan=0;
    string last=null, previous=null;
    bool fine=false;
    try {
      for (;;) {
        string mode=Volatile.Read(ref command);
        if (mode==null) return;
        long now=clock.ElapsedMilliseconds;
        if (now>=checkParent) {
          if (parent.HasExited) return;
          checkParent=now+1000;
        }
        if (typing) SampleHands(counts,filter);
        if (!Object.ReferenceEquals(mode,previous)) { last=null; previous=mode; nextScan=0; }
        bool handoff=mode=="handoff";
        if (mode!="idle" && (handoff || now<hotUntil || now>=nextScan)) {
          nextScan=now+33;
          long target=0;
          if (mode.StartsWith("track:")) Int64.TryParse(mode.Substring(6),out target);
          bool released=handoff && (GetAsyncKeyState(1) & 0x8000)==0;
          POINT drop=new POINT();
          bool located=released && GetPhysicalCursorPos(out drop);
          string json=Snapshot((uint)parentId,target);
          if (json!=last) {
            last=json;
            hotUntil=now+500;
            Console.WriteLine(json);
          }
          // Only the left mouse button during the DSH -> desktop drag.
          if (released) {
            Interlocked.CompareExchange(ref command,"idle",mode);
            Console.WriteLine(located ? "released "+drop.X+" "+drop.Y : "released");
          }
        }
        bool hot=handoff || (mode!="idle" && now<hotUntil);
        if (hot && !fine) fine=timeBeginPeriod(1)==0;
        if (!hot && fine) { timeEndPeriod(1); fine=false; }
        long due=hot ? -60000L : -80000L; // relative interval in 100 ns units
        if ((hot || typing) && timer!=IntPtr.Zero && SetWaitableTimer(timer,ref due,0,IntPtr.Zero,IntPtr.Zero,false))
          WaitForSingleObject(timer,30);
        else changed.WaitOne(hot ? 6 : typing ? 8 : mode=="idle" ? 500 : 33);
      }
    } finally {
      if (fine) timeEndPeriod(1);
      if (timer!=IntPtr.Zero) CloseHandle(timer);
      parent.Dispose();
    }
  }
}
'@

[DshWhaleWindows]::Run([int]$env:DSH_WHALE_HELPER_PID, $env:WHALE_HANDS -eq '1', $env:WHALE_FILTER -eq '1')
