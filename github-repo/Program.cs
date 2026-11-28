// podr entry point.
//
// The same source builds two programs (see build.cmd):
//   podr.exe   console program: `podr diff`, `podr version`, and `podr` to launch the app
//   podrw.exe  the app itself: no console window, opens the podr window, sits in the tray
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace Podr
{
    using Dict = Dictionary<string, object>;

    public static class Program
    {
        public const string Version = "0.2.0";

        const string Help =
@"podr {0}: run AI coding agents side by side

Usage
  podr                         Open the app
  podr diff <old> <new> [...]  Compare two files in the terminal
  podr version | help

Options for the app
  --port <n>       Preferred port (default 4747)
  --no-window      Start without opening a window (prints the URL)

Options for diff
  -s, --side-by-side   two-column view          -w  ignore whitespace
  -i                   ignore case              -u  print a unified patch
  -c <n>               context lines (default 3)
  -o <file>            with -u, write the patch to a UTF-8 file
";

        static bool IsAppExe
        {
            get { return Path.GetFileNameWithoutExtension(Assembly.GetExecutingAssembly().Location).EndsWith("w", StringComparison.OrdinalIgnoreCase); }
        }

        [STAThread]
        public static int Main(string[] argv)
        {
            var args = new Args(argv);
            string cmd = args.Rest.Count > 0 ? args.Rest[0] : "";
            try
            {
                if (cmd == "diff") { args.Rest.RemoveAt(0); return DiffCommand.Run(args); }
                if (cmd == "selftest") return SelfTest.Run();
                if (cmd == "help" || args.Has("help") || args.Has("h")) { Console.Write(Help, Version); return 0; }
                if (cmd == "version" || args.Has("version") || args.Has("v")) { Console.WriteLine(Version); return 0; }
                if (cmd != "" && cmd != "start") { Console.Error.WriteLine("unknown command: " + cmd + "\n"); Console.Write(Help, Version); return 2; }

                // `podr` from a terminal hands over to the windowed app and returns at once.
                if (!IsAppExe && !args.Has("no-window"))
                {
                    string appExe = Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "podrw.exe");
                    if (File.Exists(appExe))
                    {
                        Process.Start(new ProcessStartInfo(appExe, string.Join(" ", Array.ConvertAll(argv, Git.Quote))) { UseShellExecute = false });
                        return 0;
                    }
                }
                return App.Run(args);
            }
            catch (Exception e)
            {
                if (IsAppExe) MessageBox.Show(e.Message, "podr", MessageBoxButtons.OK, MessageBoxIcon.Error);
                else Console.Error.WriteLine("podr: " + e.Message);
                return 1;
            }
        }
    }

    /// <summary>Tiny argument parser: --name, --name value, -abc, and positionals.</summary>
    public class Args
    {
        public readonly List<string> Rest = new List<string>();
        readonly Dictionary<string, string> opts = new Dictionary<string, string>();
        static readonly HashSet<string> WithValue = new HashSet<string> { "port", "c", "o" };

        public Args(string[] argv)
        {
            for (int i = 0; i < argv.Length; i++)
            {
                string a = argv[i];
                if (a.StartsWith("--") && a.Length > 2) Set(a.Substring(2), argv, ref i);
                else if (a.StartsWith("-") && a.Length > 1)
                {
                    string flags = a.Substring(1);
                    if (WithValue.Contains(flags)) Set(flags, argv, ref i);
                    else foreach (char ch in flags) opts[ch.ToString()] = "";
                }
                else Rest.Add(a);
            }
        }

        void Set(string name, string[] argv, ref int i)
        {
            opts[name] = WithValue.Contains(name) && i + 1 < argv.Length ? argv[++i] : "";
        }

        public bool Has(string name) { return opts.ContainsKey(name); }
        public string Get(string name, string def) { string v; return opts.TryGetValue(name, out v) && v != "" ? v : def; }
    }

    static class App
    {
        static Server server;
        static NotifyIcon tray;
        static string instanceFile;

        public static int Run(Args args)
        {
            Store.Load();
            Directory.CreateDirectory(Store.Home);
            instanceFile = Path.Combine(Store.Home, "instance.json");
            bool wantWindow = !args.Has("no-window");

            // Already running? Open another window on the running copy and leave.
            string running = RunningInstanceUrl();
            if (running != null)
            {
                if (wantWindow) OpenWindow(running, false);
                else Console.WriteLine("podr is already running at " + running);
                return 0;
            }

            var tokenBytes = new byte[16];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(tokenBytes);
            string token = BitConverter.ToString(tokenBytes).Replace("-", "").ToLowerInvariant();

            int port;
            if (!int.TryParse(args.Get("port", Environment.GetEnvironmentVariable("PODR_PORT") ?? "4747"), out port)) port = 4747;
            server = new Server(token);
            server.Start(port);
            string url = server.Url + "#token=" + token;
            File.WriteAllText(instanceFile, J.Str(J.Obj("pid", Process.GetCurrentProcess().Id, "port", server.Port, "token", token)));

            Application.EnableVisualStyles();
            var ctx = new ApplicationContext();
            bool quitting = false;
            Action quit = () =>
            {
                if (quitting) return;
                quitting = true;
                if (tray != null) { tray.Visible = false; tray.Dispose(); }
                ctx.ExitThread();
            };

            // Tray icon: shows that podr (and its agents) are still running.
            Icon icon = null;
            try { icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location); } catch { }
            var menu = new ContextMenuStrip();
            menu.Items.Add("Open podr", null, (s, e) => OpenWindow(url, false));
            menu.Items.Add("Copy address", null, (s, e) => { try { Clipboard.SetText(url); } catch { } });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Quit podr", null, (s, e) => quit());
            tray = new NotifyIcon { Icon = icon ?? SystemIcons.Application, Text = "podr", Visible = true, ContextMenuStrip = menu };
            tray.DoubleClick += (s, e) => OpenWindow(url, false);

            // A hidden control gives background threads a way back onto the UI thread.
            var marshal = new Control();
            marshal.CreateControl();

            if (wantWindow)
            {
                Process win = OpenWindow(url, true);
                if (win != null)
                {
                    // Closing the podr window quits the app (unless agents are still working).
                    var started = DateTime.UtcNow;
                    var watcher = new Thread(() =>
                    {
                        try { win.WaitForExit(); } catch { return; }
                        if ((DateTime.UtcNow - started).TotalSeconds < 3) return; // browser handed the window to another process
                        try
                        {
                            marshal.BeginInvoke((Action)(() =>
                            {
                                if (AnyAgentRunning())
                                    tray.ShowBalloonTip(6000, "podr is still running", "Agents are working in the background. Use the tray icon to reopen or quit.", ToolTipIcon.Info);
                                else quit();
                            }));
                        }
                        catch { }
                    });
                    watcher.IsBackground = true;
                    watcher.Start();
                }
            }
            else Console.WriteLine("podr " + Program.Version + " running at\n\n  " + url + "\n\nCtrl+C to stop. The token in the URL protects the API; do not share it.");

            Console.CancelKeyPress += (s, e) => { e.Cancel = true; try { marshal.BeginInvoke(quit); } catch { } };

            try { Application.Run(ctx); }
            finally
            {
                try { server.Stop(); } catch { }
                try { File.Delete(instanceFile); } catch { }
            }
            return 0;
        }

        static bool AnyAgentRunning()
        {
            foreach (Dict a in server.Agents.List()) if (J.S(a, "status") == "running") return true;
            return false;
        }

        /// <summary>URL (with token) of a live podr instance, or null.</summary>
        static string RunningInstanceUrl()
        {
            try
            {
                if (!File.Exists(instanceFile)) return null;
                var info = J.ParseObj(File.ReadAllText(instanceFile));
                string baseUrl = "http://127.0.0.1:" + J.L(info, "port") + "/";
                var req = (HttpWebRequest)WebRequest.Create(baseUrl + "api/health");
                req.Timeout = 1500;
                req.Proxy = null;
                req.Headers["X-Podr-Token"] = J.S(info, "token");
                using (var res = (HttpWebResponse)req.GetResponse())
                using (var r = new StreamReader(res.GetResponseStream()))
                {
                    if (J.S(J.ParseObj(r.ReadToEnd()), "name") == "podr") return baseUrl + "#token=" + J.S(info, "token");
                }
            }
            catch { }
            return null;
        }

        // --------------------------------------------------------- window

        static string FindBrowser()
        {
            foreach (var exe in new[] { "msedge.exe", "chrome.exe" })
            {
                foreach (var hive in new[] { Registry.LocalMachine, Registry.CurrentUser })
                {
                    try
                    {
                        using (var k = hive.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exe))
                        {
                            string p = k == null ? null : k.GetValue(null) as string;
                            if (!string.IsNullOrEmpty(p) && File.Exists(p)) return p;
                        }
                    }
                    catch { }
                }
            }
            foreach (var env in new[] { "ProgramFiles(x86)", "ProgramFiles", "LocalAppData" })
            {
                string root = Environment.GetEnvironmentVariable(env);
                if (string.IsNullOrEmpty(root)) continue;
                foreach (var rel in new[] { @"Microsoft\Edge\Application\msedge.exe", @"Google\Chrome\Application\chrome.exe" })
                {
                    string p = Path.Combine(root, rel);
                    if (File.Exists(p)) return p;
                }
            }
            return null;
        }

        /// <summary>
        /// Open the UI in its own chromeless window (Edge or Chrome "app mode", with a
        /// private profile under the podr folder). Falls back to the default browser.
        /// Returns the window process when its lifetime can be tracked.
        /// </summary>
        static Process OpenWindow(string url, bool track)
        {
            string browser = FindBrowser();
            if (browser != null)
            {
                try
                {
                    string profile = Path.Combine(Store.Home, "window");
                    string a = "--app=" + Git.Quote(url) + " --user-data-dir=" + Git.Quote(profile) +
                               " --no-first-run --no-default-browser-check --disable-sync --window-size=1320,860";
                    var p = Process.Start(new ProcessStartInfo(browser, a) { UseShellExecute = false });
                    return track ? p : null;
                }
                catch { }
            }
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
            return null;
        }
    }

    static class DiffCommand
    {
        [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
        [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr h, out uint mode);
        [DllImport("kernel32.dll")] static extern bool SetConsoleMode(IntPtr h, uint mode);

        static bool color;

        static string Paint(string code, string s) { return color ? "\x1b[" + code + "m" + s + "\x1b[0m" : s; }
        static string Red(string s) { return Paint("31", s); }
        static string Green(string s) { return Paint("32", s); }
        static string Dim(string s) { return Paint("2", s); }
        static string Cyan(string s) { return Paint("36", s); }

        static string Words(List<Part> parts, bool old)
        {
            var sb = new StringBuilder();
            foreach (var p in parts)
            {
                if (p.T == '=') sb.Append(old ? Red(p.Text) : Green(p.Text));
                else sb.Append(Paint(old ? "41;97" : "42;30", p.Text));
            }
            return sb.ToString();
        }

        static string ReadText(string path)
        {
            if (!File.Exists(path)) throw new FileNotFoundException("file not found: " + path);
            return File.ReadAllText(path); // detects UTF-8/UTF-16 byte order marks, defaults to UTF-8
        }

        public static int Run(Args args)
        {
            if (args.Rest.Count < 2) { Console.Error.WriteLine("usage: podr diff <old> <new> [-s] [-u] [-w] [-i] [-c n] [-o file]"); return 2; }
            string a = args.Rest[0], b = args.Rest[1];
            var rows = Diff.Lines(ReadText(a), ReadText(b), args.Has("w"), args.Has("i"));
            var st = Diff.Stats(rows);
            int context;
            if (!int.TryParse(args.Get("c", "3"), out context) || context < 0) context = 3;

            Console.OutputEncoding = new UTF8Encoding(false);
            color = !Console.IsOutputRedirected && Environment.GetEnvironmentVariable("NO_COLOR") == null;
            if (color)
            {
                uint mode; IntPtr h = GetStdHandle(-11);
                color = GetConsoleMode(h, out mode) && SetConsoleMode(h, mode | 0x0004); // enable ANSI colors
            }

            if (st.Changed == 0) { Console.WriteLine(Dim("files are identical")); return 0; }

            if (args.Has("u"))
            {
                string patch = Diff.Unified(rows, "a/" + a.Replace('\\', '/'), "b/" + b.Replace('\\', '/'), context);
                string outFile = args.Get("o", "");
                if (outFile != "") { File.WriteAllText(outFile, patch, new UTF8Encoding(false)); Console.WriteLine("wrote " + outFile); }
                else Console.Write(patch);
                return 1;
            }

            Console.WriteLine(Cyan(a) + " \u2192 " + Cyan(b) + "  " + Green("+" + st.Additions) + " " + Red("-" + st.Deletions) + "  " + Dim(Math.Round(st.Similarity * 100) + "% similar"));
            var hunks = Diff.Hunks(rows, context);

            if (args.Has("s") || args.Has("side-by-side"))
            {
                int cols = 120;
                try { if (!Console.IsOutputRedirected) cols = Console.WindowWidth; } catch { }
                int width = Math.Max(30, (cols - 15) / 2);
                foreach (var h in hunks)
                {
                    Console.WriteLine(Dim(h.Header));
                    foreach (var p in Diff.SideBySide(h.Rows))
                    {
                        Console.WriteLine(Dim(No(p.Left, true)) + " " + Cell(p.Left, true, p.WL, width) + Dim(" \u2502") + Dim(No(p.Right, false)) + " " + Cell(p.Right, false, p.WR, width));
                    }
                }
            }
            else
            {
                foreach (var h in hunks)
                {
                    Console.WriteLine(Dim(h.Header));
                    Diff.AddWordHighlights(h.Rows);
                    foreach (var r in h.Rows)
                    {
                        if (r.Type == "equal") Console.WriteLine("  " + r.Text);
                        else if (r.Type == "del") Console.WriteLine(Red("- ") + (r.Words != null ? Words(r.Words, true) : Red(r.Text)));
                        else Console.WriteLine(Green("+ ") + (r.Words != null ? Words(r.Words, false) : Green(r.Text)));
                    }
                }
            }
            return 1;
        }

        static string No(Row r, bool old)
        {
            int n = r == null ? 0 : old ? r.OldNo : r.NewNo;
            return (n == 0 ? "" : n.ToString()).PadLeft(5);
        }

        static string Cell(Row r, bool old, List<Part> words, int width)
        {
            if (r == null) return new string(' ', width);
            string text = (old && r.OldText != null ? r.OldText : r.Text).Replace("\t", "  ");
            bool cut = text.Length > width;
            if (cut) text = text.Substring(0, width - 1) + "\u2026";
            string pad = new string(' ', Math.Max(0, width - text.Length));
            if (r.Type == "equal") return text + pad;
            if (words != null && !cut) return Words(words, old).Replace("\t", "  ") + pad;
            return (old ? Red(text) : Green(text)) + pad;
        }
    }

    /// <summary>`podr selftest`: randomized checks of the diff engine.</summary>
    static class SelfTest
    {
        static int Lcs(string[] a, string[] b)
        {
            var dp = new int[a.Length + 1, b.Length + 1];
            for (int i = 1; i <= a.Length; i++)
                for (int j = 1; j <= b.Length; j++)
                    dp[i, j] = a[i - 1] == b[j - 1] ? dp[i - 1, j - 1] + 1 : Math.Max(dp[i - 1, j], dp[i, j - 1]);
            return dp[a.Length, b.Length];
        }

        static string[] Rand(Random r, int max, string alphabet)
        {
            var x = new string[r.Next(max)];
            for (int i = 0; i < x.Length; i++) x[i] = alphabet[r.Next(alphabet.Length)].ToString();
            return x;
        }

        // Apply a unified patch produced by Diff.Unified and return the new lines.
        static List<string> Apply(string[] old, string patch)
        {
            var res = new List<string>(); int i = 0;
            foreach (var line in Diff.SplitLines(patch))
            {
                if (line.StartsWith("---") || line.StartsWith("+++")) continue;
                if (line.StartsWith("@@"))
                {
                    var parts = line.Split(' ')[1].Substring(1).Split(',');
                    int start = int.Parse(parts[0]), count = int.Parse(parts[1]);
                    int target = count == 0 ? start : start - 1;
                    while (i < target) res.Add(old[i++]);
                    continue;
                }
                string body = line.Substring(1);
                if (line[0] == ' ') { if (old[i] != body) throw new Exception("context mismatch"); res.Add(old[i++]); }
                else if (line[0] == '-') { if (old[i] != body) throw new Exception("delete mismatch"); i++; }
                else res.Add(body);
            }
            while (i < old.Length) res.Add(old[i++]);
            return res;
        }

        public static int Run()
        {
            var rnd = new Random(12345);
            int fails = 0;
            for (int t = 0; t < 400; t++)
            {
                string[] a = Rand(rnd, 30, "abcde"), b = Rand(rnd, 30, "abcde");
                int eq = 0;
                var ra = new List<string>(); var rb = new List<string>();
                foreach (var o in Diff.Seq(a, b))
                {
                    if (o.T == '=') eq++;
                    if (o.T != '+') ra.Add(a[o.A]);
                    if (o.T != '-') rb.Add(b[o.B]);
                }
                if (eq != Lcs(a, b) || string.Join("", ra) != string.Join("", a) || string.Join("", rb) != string.Join("", b)) fails++;
            }
            Console.WriteLine("minimal + reconstructs both sides: " + (fails == 0 ? "ok" : fails + " FAILED"));

            int pf = 0;
            for (int t = 0; t < 400; t++)
            {
                string[] a = Rand(rnd, 40, "abcdefg"), b = Rand(rnd, 40, "abcdefg");
                try
                {
                    string patch = Diff.Unified(Diff.Lines(string.Join("\n", a), string.Join("\n", b)), "a/x", "b/x", new[] { 0, 1, 3 }[t % 3]);
                    if (string.Join("\n", Apply(a, patch)) != string.Join("\n", b)) pf++;
                }
                catch { pf++; }
            }
            Console.WriteLine("patches apply cleanly: " + (pf == 0 ? "ok" : pf + " FAILED"));

            List<Part> l, r;
            Diff.Words("const a = 1;", "const b = 1;", out l, out r);
            bool wordsOk = l.Count == 3 && l[1].T == '-' && l[1].Text == "a" && r[1].T == '+' && r[1].Text == "b";
            Console.WriteLine("word diff: " + (wordsOk ? "ok" : "FAILED"));

            bool ign = Diff.Stats(Diff.Lines("a  b\nC", "a b\nc", true, true)).Changed == 0 && Diff.Stats(Diff.Lines("a  b", "a b")).Changed == 2;
            Console.WriteLine("ignore whitespace/case: " + (ign ? "ok" : "FAILED"));

            var big = new string[20000]; for (int i = 0; i < big.Length; i++) big[i] = "line " + i;
            var big2 = (string[])big.Clone(); for (int i = 0; i < 300; i++) big2[(i * 6151) % 20000] = "changed " + i;
            var sw = Stopwatch.StartNew();
            var st = Diff.Stats(Diff.Lines(string.Join("\n", big), string.Join("\n", big2)));
            sw.Stop();
            bool fast = st.Additions == st.Deletions && sw.ElapsedMilliseconds < 3000;
            Console.WriteLine("20,000 lines in " + sw.ElapsedMilliseconds + " ms: " + (fast ? "ok" : "FAILED"));

            bool q = Git.Quote("a b") == "\"a b\"" && Git.Quote("x") == "x" && Git.Quote("a\"b") == "\"a\\\"b\"" && Git.Quote("c:\\dir with space\\") == "\"c:\\dir with space\\\\\"";
            Console.WriteLine("argument quoting: " + (q ? "ok" : "FAILED"));

            bool all = fails == 0 && pf == 0 && wordsOk && ign && fast && q;
            Console.WriteLine(all ? "\nall checks passed" : "\nSOME CHECKS FAILED");
            return all ? 0 : 1;
        }
    }
}
