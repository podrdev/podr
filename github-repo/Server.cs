// Local server behind the app window: the UI (embedded in the exe), a JSON API
// and Server-Sent Events. Listens on 127.0.0.1 only and requires a per-launch
// token on every API call.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace Podr
{
    using Dict = Dictionary<string, object>;
    using Handler = Func<System.Text.RegularExpressions.Match, Dictionary<string, object>, System.Net.HttpListenerRequest, object>;

    public class Server
    {
        public readonly string Token;
        public int Port;
        public readonly AgentManager Agents = new AgentManager();

        HttpListener listener;
        readonly List<HttpListenerResponse> clients = new List<HttpListenerResponse>();
        readonly List<Tuple<string, Regex, Handler>> routes = new List<Tuple<string, Regex, Handler>>();
        System.Threading.Timer ping;
        int picking;
        const int MaxBody = 4 * 1024 * 1024;
        static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);

        public Server(string token)
        {
            Token = token;
            Agents.Emit = (ev, data) => Broadcast(ev, J.Str(data));
            Agents.Changed = () => Broadcast("state", SnapshotJson());
            AddRoutes();
        }

        public string Url { get { return "http://127.0.0.1:" + Port + "/"; } }

        public void Start(int preferredPort)
        {
            Exception last = null;
            for (int p = preferredPort; p < preferredPort + 30; p++)
            {
                var l = new HttpListener();
                l.Prefixes.Add("http://127.0.0.1:" + p + "/");
                try { l.Start(); listener = l; Port = p; break; }
                catch (HttpListenerException e) { last = e; }
            }
            if (listener == null) throw new Exception("No free port near " + preferredPort + ": " + (last == null ? "" : last.Message));

            var t = new Thread(() =>
            {
                while (listener.IsListening)
                {
                    HttpListenerContext ctx;
                    try { ctx = listener.GetContext(); } catch { break; }
                    ThreadPool.QueueUserWorkItem(_ => Handle(ctx));
                }
            });
            t.IsBackground = true;
            t.Start();
            ping = new System.Threading.Timer(_ => BroadcastRaw(Utf8.GetBytes(": ping\n\n")), null, 25000, 25000);
        }

        public void Stop()
        {
            try { if (ping != null) ping.Dispose(); } catch { }
            Agents.StopAll();
            lock (Store.Lock) Store.Save();
            try { listener.Stop(); } catch { }
        }

        // ------------------------------------------------------------ state

        string SnapshotJson()
        {
            lock (Store.Lock)
            {
                var wsl = new List<object>();
                foreach (Dict w in J.A(Store.State, "workspaces"))
                {
                    var c = new Dict(w);
                    c["queue"] = new List<object>(Agents.Queue(J.S(w, "id")));
                    c["running"] = Agents.Running(J.S(w, "id"));
                    wsl.Add(c);
                }
                return J.Str(J.Obj("repos", J.A(Store.State, "repos"), "workspaces", wsl, "agents", Agents.List(), "presets", J.A(Store.State, "presets")));
            }
        }

        Dict Ws(string id)
        {
            lock (Store.Lock)
            {
                var w = J.Find(J.A(Store.State, "workspaces"), id);
                if (w == null) throw new HttpError(404, "workspace not found");
                return w;
            }
        }

        string WsDir(Dict w) { lock (Store.Lock) return J.S(w, "dir"); }

        Dict Checkpoint(Dict w, string id)
        {
            lock (Store.Lock)
            {
                var c = J.Find(J.A(w, "checkpoints"), id);
                if (c == null) throw new HttpError(404, "checkpoint not found");
                return c;
            }
        }

        static string Trunc(string s, int n) { return s.Length > n ? s.Substring(0, n) : s; }

        Dict MakeCheckpoint(Dict w, string label)
        {
            string cid = Store.Id("cp"), name, dir;
            lock (Store.Lock) { name = J.S(w, "name"); dir = J.S(w, "dir"); }
            string rf = "refs/podr/checkpoints/" + Git.SafeName(name) + "/" + cid;
            string sha = Git.Snapshot(dir, rf);
            var c = J.Obj("id", cid, "label", Trunc(label, 120), "sha", sha, "ref", rf, "createdAt", J.Now());
            lock (Store.Lock) { J.A(w, "checkpoints").Insert(0, c); Store.Save(); }
            return c;
        }

        // ----------------------------------------------------------- routes

        void R(string method, string pattern, Handler h) { routes.Add(Tuple.Create(method, new Regex(pattern), h)); }

        void AddRoutes()
        {
            var ok = J.Obj("ok", true);
            const string ID = @"([\w-]+)";

            R("GET", "^/api/health$", (m, b, q) => J.Obj("ok", true, "name", "podr", "version", Program.Version, "git", Git.Available()));
            R("GET", "^/api/state$", (m, b, q) => new RawJson(SnapshotJson()));

            R("POST", "^/api/pick-folder$", (m, b, q) => J.Obj("path", PickFolder()));

            R("POST", "^/api/repos$", (m, b, q) =>
            {
                string p = J.S(b, "path").Trim().Trim('"');
                if (p.Length == 0) throw new HttpError(400, "path is required");
                if (p.StartsWith("~")) p = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) + p.Substring(1);
                string top = Git.Toplevel(Path.GetFullPath(p));
                string branch;
                try { branch = Git.CurrentBranch(top); } catch { branch = "HEAD"; }
                lock (Store.Lock)
                {
                    foreach (Dict r in J.A(Store.State, "repos"))
                        if (string.Equals(J.S(r, "path"), top, StringComparison.OrdinalIgnoreCase)) return r;
                    var repo = J.Obj("id", Store.Id("repo"), "path", top, "name", Path.GetFileName(top.TrimEnd('\\', '/')), "defaultBase", branch);
                    J.A(Store.State, "repos").Add(repo);
                    Store.Save();
                    return repo;
                }
            });

            R("DELETE", "^/api/repos/" + ID + "$", (m, b, q) =>
            {
                lock (Store.Lock) { J.A(Store.State, "repos").RemoveAll(r => J.S((Dict)r, "id") == m.Groups[1].Value); Store.Save(); }
                return ok;
            });

            R("POST", "^/api/workspaces$", (m, b, q) =>
            {
                Dict repo; string repoPath, baseRef;
                lock (Store.Lock)
                {
                    repo = J.Find(J.A(Store.State, "repos"), J.S(b, "repoId"));
                    if (repo == null) throw new HttpError(404, "repo not found");
                    repoPath = J.S(repo, "path");
                    baseRef = J.S(b, "base").Trim();
                    if (baseRef.Length == 0) baseRef = J.S(repo, "defaultBase", "HEAD");
                }
                string name = J.S(b, "name").Trim();
                if (name.Length == 0) name = "task";
                string dir, branch;
                Git.AddWorktree(repoPath, name, baseRef, out dir, out branch);
                var w = J.Obj("id", Store.Id("ws"), "repoId", J.S(repo, "id"), "name", name, "dir", dir, "branch", branch, "base", baseRef,
                    "createdAt", J.Now(), "notes", "", "comments", new List<object>(), "checkpoints", new List<object>(),
                    "usage", J.Obj("runs", 0, "ms", 0, "bytesOut", 0), "history", new List<object>());
                lock (Store.Lock) { J.A(Store.State, "workspaces").Add(w); Store.Save(); }
                Agents.Changed();
                return w;
            });

            R("DELETE", "^/api/workspaces/" + ID + "$", (m, b, q) =>
            {
                var w = Ws(m.Groups[1].Value);
                string wid, dir, repoPath = null;
                lock (Store.Lock)
                {
                    wid = J.S(w, "id"); dir = J.S(w, "dir");
                    var repo = J.Find(J.A(Store.State, "repos"), J.S(w, "repoId"));
                    if (repo != null) repoPath = J.S(repo, "path");
                }
                foreach (Dict a in Agents.List()) if (J.S(a, "workspaceId") == wid) Agents.Remove(J.S(a, "id"));
                if (repoPath != null && q.QueryString["keepFiles"] != "1")
                {
                    Thread.Sleep(300); // give killed agents a moment to release the folder
                    try { Git.RemoveWorktree(repoPath, dir); } catch { }
                }
                lock (Store.Lock) { J.A(Store.State, "workspaces").Remove(w); Store.Save(); }
                Agents.Changed();
                return ok;
            });

            R("PATCH", "^/api/workspaces/" + ID + "$", (m, b, q) =>
            {
                var w = Ws(m.Groups[1].Value);
                lock (Store.Lock)
                {
                    foreach (var k in new[] { "name", "notes", "color", "pinned" }) if (b.ContainsKey(k)) w[k] = b[k];
                    Store.Save();
                }
                return w;
            });

            R("POST", "^/api/workspaces/" + ID + "/open$", (m, b, q) =>
            {
                string dir = WsDir(Ws(m.Groups[1].Value));
                if (!Directory.Exists(dir)) throw new HttpError(404, "Workspace folder is missing: " + dir);
                if (J.S(b, "target") == "terminal") OpenTerminal(dir);
                else Process.Start(new ProcessStartInfo("explorer.exe", Git.Quote(dir)) { UseShellExecute = false });
                return ok;
            });

            R("GET", "^/api/workspaces/" + ID + "/status$", (m, b, q) =>
            {
                string dir = WsDir(Ws(m.Groups[1].Value));
                var s = Git.Status(dir);
                try { s["log"] = Git.Log(dir, 15); } catch { s["log"] = new List<object>(); }
                return s;
            });

            R("GET", "^/api/workspaces/" + ID + "/diff$", (m, b, q) =>
            {
                var w = Ws(m.Groups[1].Value);
                string dir, against;
                lock (Store.Lock) { dir = J.S(w, "dir"); against = q.QueryString["against"] == "base" ? J.S(w, "base", "HEAD") : "HEAD"; }
                return J.Obj("patch", Git.DiffTree(dir, against), "against", against);
            });

            R("POST", "^/api/workspaces/" + ID + "/commit$", (m, b, q) =>
            {
                string msg = J.S(b, "message");
                if (msg.Trim().Length == 0) throw new HttpError(400, "message is required");
                return J.Obj("sha", Git.CommitAll(WsDir(Ws(m.Groups[1].Value)), msg));
            });

            // checkpoints
            R("POST", "^/api/workspaces/" + ID + "/checkpoints$", (m, b, q) =>
                MakeCheckpoint(Ws(m.Groups[1].Value), J.S(b, "label", "checkpoint")));

            R("GET", "^/api/workspaces/" + ID + "/checkpoints/" + ID + "/diff$", (m, b, q) =>
            {
                var w = Ws(m.Groups[1].Value);
                string sha; lock (Store.Lock) sha = J.S(Checkpoint(w, m.Groups[2].Value), "sha");
                return J.Obj("patch", Git.DiffAgainstCommit(WsDir(w), sha));
            });

            R("POST", "^/api/workspaces/" + ID + "/checkpoints/" + ID + "/restore$", (m, b, q) =>
            {
                var w = Ws(m.Groups[1].Value);
                string sha, label;
                lock (Store.Lock) { var c = Checkpoint(w, m.Groups[2].Value); sha = J.S(c, "sha"); label = J.S(c, "label"); }
                var safety = MakeCheckpoint(w, "before restore of \"" + label + "\"");
                Git.Restore(WsDir(w), sha);
                return J.Obj("ok", true, "safety", safety);
            });

            R("DELETE", "^/api/workspaces/" + ID + "/checkpoints/" + ID + "$", (m, b, q) =>
            {
                var w = Ws(m.Groups[1].Value);
                string rf = null;
                lock (Store.Lock)
                {
                    var c = J.Find(J.A(w, "checkpoints"), m.Groups[2].Value);
                    if (c != null) { rf = J.S(c, "ref"); J.A(w, "checkpoints").Remove(c); Store.Save(); }
                }
                if (!string.IsNullOrEmpty(rf)) { try { Git.Run(WsDir(w), "update-ref", "-d", rf); } catch { } }
                return ok;
            });

            // review comments
            R("POST", "^/api/workspaces/" + ID + "/comments$", (m, b, q) =>
            {
                var w = Ws(m.Groups[1].Value);
                if (J.S(b, "text").Length == 0) throw new HttpError(400, "text is required");
                var c = J.Obj("id", Store.Id("c"), "file", J.S(b, "file"), "line", J.L(b, "line"), "side", J.S(b, "side") == "old" ? "old" : "new",
                    "code", Trunc(J.S(b, "code"), 400), "text", J.S(b, "text"), "createdAt", J.Now());
                lock (Store.Lock) { J.A(w, "comments").Add(c); Store.Save(); }
                return c;
            });

            R("DELETE", "^/api/workspaces/" + ID + "/comments(?:/" + ID + ")?$", (m, b, q) =>
            {
                var w = Ws(m.Groups[1].Value);
                lock (Store.Lock)
                {
                    if (m.Groups[2].Success) J.A(w, "comments").RemoveAll(c => J.S((Dict)c, "id") == m.Groups[2].Value);
                    else J.A(w, "comments").Clear();
                    Store.Save();
                }
                return ok;
            });

            // agents and queue
            R("POST", "^/api/workspaces/" + ID + "/run$", (m, b, q) =>
            {
                var w = Ws(m.Groups[1].Value);
                if (J.S(b, "command").Trim().Length == 0) throw new HttpError(400, "command is required");
                if (!(b.ContainsKey("checkpoint") && b["checkpoint"] is bool && !(bool)b["checkpoint"]))
                {
                    string what = J.S(b, "label");
                    if (what.Length == 0) what = J.S(b, "prompt");
                    if (what.Length == 0) what = J.S(b, "command");
                    try { MakeCheckpoint(w, "before: " + Trunc(what.Replace("\r", " ").Replace("\n", " "), 60)); } catch { }
                }
                if (J.B(b, "queue")) return J.Obj("queue", Agents.Enqueue(w, b));
                return Agents.Start(w, b);
            });

            R("DELETE", "^/api/workspaces/" + ID + "/queue/" + ID + "$", (m, b, q) => { Agents.Dequeue(m.Groups[1].Value, m.Groups[2].Value); return ok; });

            R("GET", "^/api/agents/" + ID + "/output$", (m, b, q) =>
            {
                var a = Agents.Get(m.Groups[1].Value);
                if (a == null) throw new HttpError(404, "agent not found");
                lock (Store.Lock) return J.Obj("output", a.Output.ToString());
            });
            R("POST", "^/api/agents/" + ID + "/input$", (m, b, q) => { Agents.Input(m.Groups[1].Value, J.S(b, "text")); return ok; });
            R("POST", "^/api/agents/" + ID + "/stop$", (m, b, q) => { Agents.Stop(m.Groups[1].Value); return ok; });
            R("DELETE", "^/api/agents/" + ID + "$", (m, b, q) => { Agents.Remove(m.Groups[1].Value); return ok; });

            R("PUT", "^/api/presets$", (m, b, q) =>
            {
                var incoming = J.Has(b, "presets") ? b["presets"] as List<object> : null;
                if (incoming == null) throw new HttpError(400, "presets must be an array");
                var list = new List<object>();
                foreach (var x in incoming)
                {
                    var p = x as Dict;
                    if (p == null || J.S(p, "command").Length == 0) continue;
                    list.Add(J.Obj("id", J.S(p, "id", Store.Id("p")), "label", J.S(p, "label", J.S(p, "command")), "command", J.S(p, "command")));
                }
                lock (Store.Lock) { Store.State["presets"] = list; Store.Save(); }
                return list;
            });
        }

        // ---------------------------------------------------- native helpers

        string PickFolder()
        {
            if (Interlocked.Exchange(ref picking, 1) == 1) throw new HttpError(409, "A folder dialog is already open.");
            string result = null;
            try
            {
                var t = new Thread(() =>
                {
                    using (var owner = new Form { TopMost = true, ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.CenterScreen, Width = 1, Height = 1, Opacity = 0 })
                    using (var dlg = new FolderBrowserDialog { Description = "Choose the folder of a git repository", ShowNewFolderButton = false })
                    {
                        owner.Show();
                        owner.Activate();
                        if (dlg.ShowDialog(owner) == DialogResult.OK) result = dlg.SelectedPath;
                    }
                });
                t.SetApartmentState(ApartmentState.STA);
                t.Start();
                t.Join();
            }
            finally { Interlocked.Exchange(ref picking, 0); }
            return result;
        }

        static void OpenTerminal(string dir)
        {
            try { Process.Start(new ProcessStartInfo("wt.exe", "-d " + Git.Quote(dir)) { UseShellExecute = true }); }
            catch { Process.Start(new ProcessStartInfo("powershell.exe", "-NoExit") { UseShellExecute = true, WorkingDirectory = dir }); }
        }

        // ------------------------------------------------------------- http

        class RawJson { public readonly string Text; public RawJson(string t) { Text = t; } }

        void Handle(HttpListenerContext ctx)
        {
            var req = ctx.Request; var res = ctx.Response;
            string path = req.Url.AbsolutePath;
            try
            {
                if (path == "/api/events")
                {
                    if (!TokenOk(req.QueryString["token"])) throw new HttpError(401, "bad token");
                    res.ContentType = "text/event-stream";
                    res.Headers["Cache-Control"] = "no-cache";
                    res.SendChunked = true;
                    byte[] hello = Utf8.GetBytes("event: state\ndata: " + SnapshotJson() + "\n\n");
                    lock (clients)
                    {
                        res.OutputStream.Write(hello, 0, hello.Length);
                        res.OutputStream.Flush();
                        clients.Add(res);
                    }
                    return; // the response stays open
                }

                if (path.StartsWith("/api/"))
                {
                    if (!TokenOk(req.Headers["X-Podr-Token"])) throw new HttpError(401, "bad token");
                    string origin = req.Headers["Origin"];
                    if (!string.IsNullOrEmpty(origin) && origin.TrimEnd('/') != Url.TrimEnd('/')) throw new HttpError(403, "forbidden");

                    Handler handler = null; Match match = null;
                    foreach (var r in routes)
                    {
                        if (r.Item1 != req.HttpMethod) continue;
                        var mm = r.Item2.Match(path);
                        if (mm.Success) { handler = r.Item3; match = mm; break; }
                    }
                    if (handler == null) throw new HttpError(404, "no such route");
                    Dict body = req.HttpMethod == "GET" ? new Dict() : ReadBody(req);
                    SendJson(res, 200, handler(match, body, req));
                    return;
                }

                ServeStatic(path, res);
            }
            catch (HttpError e) { SendJson(res, e.Status, J.Obj("error", e.Message)); }
            catch (Exception e) { SendJson(res, 500, J.Obj("error", e.Message)); }
        }

        bool TokenOk(string given)
        {
            if (given == null || given.Length != Token.Length) return false;
            int diff = 0;
            for (int i = 0; i < Token.Length; i++) diff |= given[i] ^ Token[i];
            return diff == 0;
        }

        static Dict ReadBody(HttpListenerRequest req)
        {
            if (!req.HasEntityBody) return new Dict();
            if (req.ContentLength64 > MaxBody) throw new HttpError(413, "body too large");
            using (var ms = new MemoryStream())
            {
                var buf = new byte[16384]; int n;
                while ((n = req.InputStream.Read(buf, 0, buf.Length)) > 0)
                {
                    ms.Write(buf, 0, n);
                    if (ms.Length > MaxBody) throw new HttpError(413, "body too large");
                }
                try { return J.ParseObj(Utf8.GetString(ms.ToArray())); }
                catch (HttpError) { throw; }
                catch { throw new HttpError(400, "invalid JSON"); }
            }
        }

        static void SendJson(HttpListenerResponse res, int status, object obj)
        {
            try
            {
                string json;
                var raw = obj as RawJson;
                if (raw != null) json = raw.Text;
                else lock (Store.Lock) json = J.Str(obj); // results may reference live state
                byte[] data = Utf8.GetBytes(json);
                res.StatusCode = status;
                res.ContentType = "application/json; charset=utf-8";
                res.Headers["Cache-Control"] = "no-store";
                res.ContentLength64 = data.Length;
                res.OutputStream.Write(data, 0, data.Length);
                res.Close();
            }
            catch { try { res.Abort(); } catch { } }
        }

        static readonly Dictionary<string, string> Mime = new Dictionary<string, string> {
            { ".html", "text/html; charset=utf-8" }, { ".js", "text/javascript; charset=utf-8" }, { ".css", "text/css; charset=utf-8" },
            { ".svg", "image/svg+xml" }, { ".ico", "image/x-icon" }, { ".json", "application/json" }
        };

        static void ServeStatic(string path, HttpListenerResponse res)
        {
            string name = path.TrimStart('/');
            if (name.Length == 0) name = "index.html";
            if (name == "favicon.ico") name = "favicon.svg";
            if (!Regex.IsMatch(name, @"^[\w.-]+$")) throw new HttpError(404, "not found");
            using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("ui/" + name))
            {
                if (s == null) throw new HttpError(404, "not found");
                string mime;
                res.ContentType = Mime.TryGetValue(Path.GetExtension(name), out mime) ? mime : "application/octet-stream";
                res.Headers["X-Content-Type-Options"] = "nosniff";
                res.Headers["Cache-Control"] = "no-cache";
                res.ContentLength64 = s.Length;
                s.CopyTo(res.OutputStream);
            }
            res.Close();
        }

        // -------------------------------------------------------------- sse

        void Broadcast(string ev, string json) { BroadcastRaw(Utf8.GetBytes("event: " + ev + "\ndata: " + json + "\n\n")); }

        void BroadcastRaw(byte[] data)
        {
            lock (clients)
            {
                for (int i = clients.Count - 1; i >= 0; i--)
                {
                    try { clients[i].OutputStream.Write(data, 0, data.Length); clients[i].OutputStream.Flush(); }
                    catch { try { clients[i].Abort(); } catch { } clients.RemoveAt(i); }
                }
            }
        }
    }
}
