using System;
using System.IO;
using System.Threading;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

public static class WhaleWindowBridge
{
    private const int GWL_EXSTYLE = -20;
    private const int WS_EX_TOOLWINDOW = 0x80;
    private const int WS_EX_TRANSPARENT = 0x20;
    private const int VK_LBUTTON = 0x01;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOZORDER = 0x0004;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_FRAMECHANGED = 0x0020;

    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll")] private static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr SetCapture(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern IntPtr GetCapture();
    [DllImport("user32.dll")] private static extern bool ReleaseCapture();
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int vKey);

    public static bool SetClickThrough(bool on)
    {
        if (targetHwnd == IntPtr.Zero) return false;
        try
        {
            int ex = GetWindowLong(targetHwnd, GWL_EXSTYLE);
            int want = on ? (ex | WS_EX_TRANSPARENT) : (ex & ~WS_EX_TRANSPARENT);
            if (want != ex)
            {
                SetWindowLong(targetHwnd, GWL_EXSTYLE, want);
                if (!SetWindowPos(targetHwnd, IntPtr.Zero, 0, 0, 0, 0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED)) return false;
            }
            if ((GetWindowLong(targetHwnd, GWL_EXSTYLE) & WS_EX_TRANSPARENT) != (want & WS_EX_TRANSPARENT)) return false;
            return true;
        }
        catch { return false; }
    }

    public static bool ApplyToolWindowStyle(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero) return false;
        try
        {
            int exStyle = GetWindowLong(hwnd, GWL_EXSTYLE);
            SetWindowLong(hwnd, GWL_EXSTYLE, exStyle | WS_EX_TOOLWINDOW);
            return (GetWindowLong(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) != 0;
        }
        catch { return false; }
    }

    private static IntPtr targetHwnd = IntPtr.Zero;
    private static CoreWebView2 attachedCore = null;
    public static bool Captured { get; private set; }

    public static void SetTargetWindow(IntPtr hwnd) { targetHwnd = hwnd; }

    private static void BeginDrag()
    {
        if (!LeftButtonDown) { ForcePageDragEnd(); return; }
        try
        {
            if (targetHwnd != IntPtr.Zero) SetCapture(targetHwnd);
            Captured = GetCapture() == targetHwnd && targetHwnd != IntPtr.Zero;
        }
        catch { Captured = false; }
        if (!Captured) ForcePageDragEnd();
    }

    public static void EndDrag()
    {
        if (!Captured) return;
        Captured = false;
        try { if (GetCapture() == targetHwnd && targetHwnd != IntPtr.Zero) ReleaseCapture(); } catch { }
    }

    public static bool LeftButtonDown
    {
        get { try { return (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0; } catch { return false; } }
    }

    public static bool CaptureLost
    {
        get { try { return GetCapture() != targetHwnd; } catch { return true; } }
    }

    public static void ForcePageDragEnd()
    {
        CoreWebView2 core = attachedCore;
        if (core == null) return;
        try { core.ExecuteScriptAsync("window.__dshwForceEndDrag&&window.__dshwForceEndDrag(" + dragId + ")"); } catch { }
    }

    // Pipe ownership ties commands and heartbeats to a single launch.
    public static volatile bool Quit;
    private static int Topmost = -1;

    public static void Listen()
    {
        var thread = new Thread(ReadCommands);
        thread.IsBackground = true;
        thread.Start();
    }

    private static void ReadCommands()
    {
        try
        {
            using (var input = new StreamReader(Console.OpenStandardInput()))
            {
                string cmd;
                while ((cmd = input.ReadLine()) != null)
                {
                    if (cmd == "quit") break;
                    if (cmd == "topmost:1") Interlocked.Exchange(ref Topmost, 1);
                    if (cmd == "topmost:0") Interlocked.Exchange(ref Topmost, 0);
                }
            }
        }
        catch (IOException) { }
        finally { Quit = true; }
    }

    public static int TakeTopmost() { return Interlocked.Exchange(ref Topmost, -1); }

    // WebView events and the dispatcher timer both run on the UI thread.
    private static Task<string> pending;
    private static int dragId;
    public static bool Ready { get; private set; }
    public static bool Failed { get; private set; }
    public static int Navigation { get; private set; }
    public static bool Busy { get { return pending != null && !pending.IsCompleted; } }

    public static void Attach(CoreWebView2 core, string page)
    {
        attachedCore = core;
        core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (e.Uri != page || e.IsRedirected) { e.Cancel = true; return; }
            Navigation++;
            Ready = false;
            CancelHitRequest();
            EndDrag();
        };
        core.NavigationCompleted += delegate(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            if (!e.IsSuccess && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled) Failed = true;
        };
        core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true;
        };
        core.ProcessFailed += delegate(object sender, CoreWebView2ProcessFailedEventArgs e)
        {
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) Failed = true;
        };
        core.WebMessageReceived += delegate(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (e.Source != page || core.Source != page) return;
            string text;
            try { text = e.TryGetWebMessageAsString(); } catch (ArgumentException) { return; }
            if (text == "ready") { Ready = true; return; }
            if (text == "failed") { Failed = true; return; }
            if (!Ready || text == null) return;
            int id;
            if (text.StartsWith("drag:1:") && int.TryParse(text.Substring(7), out id) && id > 0)
            {
                dragId = id;
                BeginDrag();
            }
            else if (text == "drag:0:" + dragId) EndDrag();
        };
    }

    public static void HitRequest()
    {
        if (pending != null) return;
        pending = attachedCore.ExecuteScriptAsync("window.__dshwGetWindowRegion()");
    }

    public static void CancelHitRequest()
    {
        if (pending != null)
            pending.ContinueWith(t => { var ignored = t.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
        pending = null;
    }

    // null means no request. An empty string means a completed, failed request.
    public static string TakeHitResult()
    {
        var task = pending;
        if (task == null || !task.IsCompleted) return null;
        pending = null;
        if (task.Status == TaskStatus.RanToCompletion) return task.Result ?? "";
        if (task.IsFaulted) { var ignored = task.Exception; }
        return "";
    }
}
