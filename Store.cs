// App state in %USERPROFILE%\.podr\state.json (override with PODR_HOME).
// Writes are atomic: write a temp file, then swap it in.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace Podr
{
    using Dict = Dictionary<string, object>;

    public static class Store
    {
        public static readonly object Lock = new object();
        public static Dict State;
        static readonly Random Rng = new Random();

        public static string Home
        {
            get
            {
                var h = Environment.GetEnvironmentVariable("PODR_HOME");
                if (string.IsNullOrEmpty(h))
                    h = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".podr");
                return h;
            }
        }

        static string FilePath { get { return Path.Combine(Home, "state.json"); } }

        static List<object> DefaultPresets()
        {
            return new List<object> {
                J.Obj("id", "claude", "label", "Claude Code", "command", "claude -p"),
                J.Obj("id", "codex", "label", "Codex", "command", "codex exec -"),
                J.Obj("id", "gemini", "label", "Gemini CLI", "command", "gemini -p {prompt}"),
                J.Obj("id", "shell", "label", "PowerShell", "command", "powershell -NoLogo -Command -")
            };
        }

        public static void Load()
        {
            lock (Lock)
            {
                Dict s = null;
                try { if (File.Exists(FilePath)) s = J.ParseObj(File.ReadAllText(FilePath, Encoding.UTF8)); }
                catch { s = null; }
                if (s == null) s = new Dict();
                if (!J.Has(s, "version")) s["version"] = 1;
                J.A(s, "repos");
                J.A(s, "workspaces");
                if (J.A(s, "presets").Count == 0) s["presets"] = DefaultPresets();
                State = s;
            }
        }

        public static void Save()
        {
            lock (Lock)
            {
                try
                {
                    Directory.CreateDirectory(Home);
                    var tmp = FilePath + ".tmp";
                    File.WriteAllText(tmp, J.Str(State), new UTF8Encoding(false));
                    if (File.Exists(FilePath)) File.Replace(tmp, FilePath, null);
                    else File.Move(tmp, FilePath);
                }
                catch (Exception e) { Console.Error.WriteLine("podr: could not save state: " + e.Message); }
            }
        }

        public static string Id(string prefix)
        {
            const string a = "0123456789abcdefghijklmnopqrstuvwxyz";
            var sb = new StringBuilder(prefix).Append('_');
            long t = J.Now();
            var ts = new StringBuilder();
            while (t > 0) { ts.Insert(0, a[(int)(t % 36)]); t /= 36; }
            sb.Append(ts);
            lock (Rng) { for (int i = 0; i < 5; i++) sb.Append(a[Rng.Next(36)]); }
            return sb.ToString();
        }
    }
}
