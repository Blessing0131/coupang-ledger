using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("쿠팡 PC 장부")]
[assembly: AssemblyProduct("쿠팡 PC 장부")]
[assembly: AssemblyVersion("1.0.0.0")]

internal sealed class LocalLedger : IDisposable {
    internal const string Address = "http://127.0.0.1:49273/";
    private Process child;

    // Do not open a different program just because it listens on our port.
    private bool Ready(string url) {
        var req = (HttpWebRequest)WebRequest.Create(url);
        req.AllowAutoRedirect = false;
        req.Proxy = null;
        req.Timeout = 4000;
        req.ReadWriteTimeout = 4000;
        try {
            using (var res = (HttpWebResponse)req.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream())) {
                var chars = new char[1024];
                string html = new string(chars, 0, reader.ReadBlock(chars,0,chars.Length));
                if (res.StatusCode == HttpStatusCode.OK && res.ContentType.StartsWith("text/html") &&
                    html.Contains("<title>쿠팡 장부 · PC</title>")) return true;
                throw new InvalidOperationException();
            }
        } catch (WebException ex) {
            if (ex.Status == WebExceptionStatus.ConnectFailure) return false;
            throw;
        }
    }

    public string Start(bool test) {
        if (!test && Ready(Address)) return Address;
        var dir = AppDomain.CurrentDomain.BaseDirectory;
        var start = new ProcessStartInfo(Path.Combine(dir,"node.exe"),
            "--no-warnings host.mjs" + (test ? " --check" : ""));
        start.WorkingDirectory = dir;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardInput = true;
        start.RedirectStandardOutput = true;
        start.EnvironmentVariables.Remove("NODE_OPTIONS");
        start.EnvironmentVariables.Remove("NODE_PATH");
        child = Process.Start(start);
        var line = child.StandardOutput.ReadLineAsync();
        if (!line.Wait(25000)) throw new TimeoutException();
        Uri local;
        if (!Uri.TryCreate(line.Result, UriKind.Absolute, out local) ||
            local.Scheme != "http" || local.Host != "127.0.0.1" ||
            (!test && local.AbsoluteUri != Address) || !Ready(local.AbsoluteUri))
            throw new InvalidOperationException();
        return local.AbsoluteUri;
    }

    public void Dispose() {
        if (child == null) return;
        try {
            if (!child.HasExited) {
                child.StandardInput.Close();
                child.WaitForExit(5000);
            }
        } catch (IOException) {} catch (InvalidOperationException) {}
        child.Dispose();
    }
}

internal sealed class LedgerWindow : Form {
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    private readonly LocalLedger ledger;
    private readonly System.Windows.Forms.Timer wake = new System.Windows.Forms.Timer();
    private readonly Label note = new Label();
    private WebView2 view;
    private Task<string> startup;
    private string address;
    public LedgerWindow(LocalLedger ledger, EventWaitHandle opened) {
        this.ledger = ledger;
        Text = "쿠팡 PC 장부";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1420,940);
        MinimumSize = new Size(580,440);
        WindowState = FormWindowState.Maximized;
        BackColor = Color.FromArgb(243,246,249);
        note.Dock = DockStyle.Fill;
        note.TextAlign = ContentAlignment.MiddleCenter;
        note.Font = new Font("맑은 고딕",14);
        note.ForeColor = Color.FromArgb(25,57,77);
        note.Text = "PC 장부를 여는 중입니다.";
        Controls.Add(note);
        wake.Interval = 250;
        wake.Tick += delegate {
            if (!opened.WaitOne(0)) return;
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            SetForegroundWindow(Handle);
        };
        wake.Start();
        Shown += LoadLedger;
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (startup != null && !startup.IsCompleted && e.CloseReason == CloseReason.UserClosing)
                e.Cancel = true;
        };
        FormClosed += delegate { wake.Dispose(); };
    }
    private bool Allowed(string target) {
        Uri uri;
        return Uri.TryCreate(target, UriKind.Absolute, out uri) && uri.GetLeftPart(UriPartial.Authority) + "/" == address;
    }
    private async void LoadLedger(object sender, EventArgs e) {
        try {
            startup = Task.Run(() => ledger.Start(false));
            address = await startup;
        } catch {
            note.Text = "장부를 열지 못했습니다.\n다른 프로그램이 장부 주소를 쓰고 있는지 확인한 뒤 다시 열어 주세요.";
            return;
        }
        if (IsDisposed) return;
        try {
            var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "CoupangLedgerPC","WindowProfile");
            view = new WebView2();
            view.Dock = DockStyle.Fill;
            view.CreationProperties = new CoreWebView2CreationProperties { UserDataFolder = profile };
            Controls.Add(view);
            view.BringToFront();
            await view.EnsureCoreWebView2Async(null);
            if (IsDisposed) return;
            var core = view.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.NavigationStarting += delegate(object o, CoreWebView2NavigationStartingEventArgs a) {
                if (!Allowed(a.Uri)) a.Cancel = true;
            };
            core.NewWindowRequested += delegate(object o, CoreWebView2NewWindowRequestedEventArgs a) {
                a.Handled = true;
                if (Allowed(a.Uri) && new Uri(a.Uri).AbsolutePath == "/pc-ledger/index.html")
                    Process.Start(new ProcessStartInfo(a.Uri) { UseShellExecute = true });
            };
            core.NavigationCompleted += delegate(object o, CoreWebView2NavigationCompletedEventArgs a) {
                if (!a.IsSuccess) {
                    note.Text = "장부 연결이 끊겼습니다. 창을 닫고 다시 열어 주세요.";
                    note.BringToFront();
                }
            };
            core.Navigate(address);
        } catch {
            if (!IsDisposed) {
                note.Text = "장부 창을 열지 못했습니다.\n이 창을 열어 두고 브라우저에서 " + address + " 주소를 열어 주세요.";
                note.BringToFront();
            }
        }
    }
}

internal static class Program {
    [STAThread]
    public static int Main(string[] args) {
        using (var ledger = new LocalLedger()) {
            if (args.Length == 1 && args[0] == "--check") {
                try {
                    CoreWebView2Environment.GetAvailableBrowserVersionString();
                    ledger.Start(true);
                    return 0;
                } catch { return 2; }
            }
            bool first;
            using (var mutex = new Mutex(true, @"Local\CoupangLedgerPC.v1", out first))
            using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\CoupangLedgerPC.v1.Open")) {
                if (!first) { show.Set(); return 0; }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new LedgerWindow(ledger, show));
                GC.KeepAlive(mutex);
            }
        }
        return 0;
    }
}
