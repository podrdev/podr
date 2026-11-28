// Runs CLI agents as child processes (through cmd.exe, no console window), with a
// per-workspace queue. Output is kept in a ring buffer and pushed to the UI.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

namespace Podr
{
    using Dict = Dictionary<string, object>;

    public class Agent
    {
        public string Id, WorkspaceId, Command, Label, Prompt, Status;
        public int Pid;
        public long StartedAt, EndedAt, BytesOut;
        public int? ExitCode;
        public StringBuilder Output = new StringBuilder();
        public Process Proc;
        public bool StdinOpen;

        public Dict View()
        {
            return J.Obj("id", Id, "workspaceId", WorkspaceId, "command", Command, "label", Label, "prompt", Prompt,
                "status", Status, "pid", Pid, "startedAt", StartedAt, "endedAt", EndedAt == 0 ? null : (object)EndedAt,
                "exitCode", ExitCode.HasValue ? (object)ExitCode.Value : null, "bytesOut", BytesOut);
        }
    }

    public class AgentManager
    {
        const int BufferLimit = 256 * 1024; // chars kept per agent
        const int PromptEnvLimit = 30000;   // Windows caps one environment variable near 32k chars

        readonly Dictionary<string, Agent> agents = new Dictionary<string, Agent>();
        readonly Dictionary<string, List<object>> queues = new Dictionary<string, List<object>>();
        readonly object gate = Store.Lock;

        public Action<string, object> Emit = (ev, data) => { }; // "output" | "exit" | "notice"
        public Action Changed = () => { };

        public List<object> List()
        {
            lock (gate) { var l = new List<object>(); foreach (var a in agents.Values) l.Add(a.View()); return l; }
        }

        public Agent Get(string id) { lock (gate) { Agent a; return agents.TryGetValue(id, out a) ? a : null; } }

        public bool Running(string workspaceId)
        {
            lock (gate) { foreach (var a in agents.Values) if (a.WorkspaceId == workspaceId && a.Status == "running") return true; return false; }
        }

        public List<object> Queue(string workspaceId)
        {
            lock (gate)
            {
                List<object> q;
                if (!queues.TryGetValue(workspaceId, out q)) { q = new List<object>(); queues[workspaceId] = q; }
                return q;
            }
        }

        public List<object> Enqueue(Dict ws, Dict job)
        {
            string wid = J.S(ws, "id");
            bool startNow;
            List<object> q;
            lock (gate)
            {
                q = Queue(wid);
                q.Add(J.Obj("id", Store.Id("job"), "command", J.S(job, "command"), "prompt", J.S(job, "prompt"), "label", J.S(job, "label")));
                startNow = !Running(wid);
            }
            if (startNow) Next(ws); else Changed();
            return q;
        }

        public void Dequeue(string workspaceId, string jobId)
        {
            lock (gate) { Queue(workspaceId).RemoveAll(j => J.S((Dict)j, "id") == jobId); }
            Changed();
        }

        void Next(Dict ws)
        {
            Dict job = null;
            lock (gate)
            {
                // One queued job at a time: wait until nothing else runs in this workspace.
                var q = Queue(J.S(ws, "id"));
                if (q.Count > 0 && !Running(J.S(ws, "id"))) { job = (Dict)q[0]; q.RemoveAt(0); }
            }
            if (job == null) { Changed(); return; }
            try { Start(ws, job); }
            catch (Exception e) { Emit("notice", J.Obj("message", "Queued run failed to start: " + e.Message)); Changed(); }
        }

        public Dict Start(Dict ws, Dict job)
        {
            string command = J.S(job, "command").Trim(), prompt = J.S(job, "prompt");
            if (command.Length == 0) throw new HttpError(400, "command is required");
            string dir = J.S(ws, "dir");
            if (!Directory.Exists(dir)) throw new HttpError(404, "Workspace folder is missing: " + dir);

            bool placeholder = command.Contains("{prompt}");
            if (placeholder && prompt.Length > PromptEnvLimit)
                throw new HttpError(400, "Prompt is too long for {prompt} (" + prompt.Length + " characters). Use an agent that reads the prompt from stdin.");

            // With {prompt}, the text is inserted by cmd.exe delayed expansion (!VAR!),
            // which happens after the line is parsed. Characters like & | < > inside
            // the prompt therefore can never become extra commands.
            string line = placeholder ? command.Replace("{prompt}", "\"!PODR_PROMPT!\"") : command;
            var psi = new ProcessStartInfo(Environment.GetEnvironmentVariable("ComSpec") ?? "cmd.exe",
                "/d " + (placeholder ? "/v:on " : "") + "/s /c \"" + line + "\"")
            {
                WorkingDirectory = dir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            psi.EnvironmentVariables["PODR_WORKSPACE"] = J.S(ws, "name");
            psi.EnvironmentVariables["PODR_PROMPT"] = prompt.Length <= PromptEnvLimit ? prompt : "";
            psi.EnvironmentVariables["FORCE_COLOR"] = "0";
            psi.EnvironmentVariables["NO_COLOR"] = "1";

            var a = new Agent
            {
                Id = Store.Id("agent"), WorkspaceId = J.S(ws, "id"), Command = command, Label = J.S(job, "label"),
                Prompt = prompt, Status = "running", StartedAt = J.Now()
            };
            a.Proc = Process.Start(psi);
            a.Pid = a.Proc.Id;
            lock (gate) agents[a.Id] = a;

            var tOut = Pump(a, a.Proc.StandardOutput.BaseStream);
            var tErr = Pump(a, a.Proc.StandardError.BaseStream);

            if (prompt.Length > 0 && !placeholder)
            {
                // One-shot: headless agents read the prompt from stdin, then see EOF.
                var stdin = a.Proc.StandardInput.BaseStream;
                ThreadPool.QueueUserWorkItem(_ =>
                {
                    try
                    {
                        byte[] bytes = new UTF8Encoding(false).GetBytes(prompt.EndsWith("\n") ? prompt : prompt + "\n");
                        stdin.Write(bytes, 0, bytes.Length);
                        stdin.Flush();
                        stdin.Close();
                    }
                    catch (IOException) { }
                    catch (ObjectDisposedException) { }
                });
            }
            else a.StdinOpen = true;

            var waiter = new Thread(() =>
            {
                try { a.Proc.WaitForExit(); } catch { }
                tOut.Join(); tErr.Join();
                int code = -1;
                try { code = a.Proc.ExitCode; } catch { }
                lock (gate)
                {
                    a.Status = a.Status == "stopping" ? "stopped" : code == 0 ? "done" : "failed";
                    a.ExitCode = code;
                    a.EndedAt = J.Now();
                    a.StdinOpen = false;
                    try { a.Proc.Dispose(); } catch { }
                    a.Proc = null;
                    RecordUsage(a);
                }
                Emit("exit", a.View());
                Dict w;
                lock (gate) w = J.Find(J.A(Store.State, "workspaces"), a.WorkspaceId);
                if (w != null) Next(w); else Changed();
            });
            waiter.IsBackground = true;
            waiter.Start();

            Changed();
            return a.View();
        }

        Thread Pump(Agent a, Stream stream)
        {
            var t = new Thread(() =>
            {
                var buf = new byte[8192];
                var chars = new char[8192 + 8];
                var dec = Encoding.UTF8.GetDecoder();
                try
                {
                    int n;
                    while ((n = stream.Read(buf, 0, buf.Length)) > 0)
                    {
                        int c = dec.GetChars(buf, 0, n, chars, 0);
                        if (c == 0) continue;
                        string text = new string(chars, 0, c);
                        lock (gate)
                        {
                            a.BytesOut += n;
                            a.Output.Append(text);
                            if (a.Output.Length > BufferLimit) a.Output.Remove(0, a.Output.Length - BufferLimit);
                        }
                        Emit("output", J.Obj("agentId", a.Id, "chunk", text));
                    }
                }
                catch (IOException) { }
                catch (ObjectDisposedException) { }
            });
            t.IsBackground = true;
            t.Start();
            return t;
        }

        public void Input(string id, string text)
        {
            var a = Get(id);
            if (a == null || a.Proc == null || !a.StdinOpen) throw new HttpError(409, "This run is not accepting input.");
            try
            {
                byte[] bytes = new UTF8Encoding(false).GetBytes(text.EndsWith("\n") ? text : text + "\n");
                var s = a.Proc.StandardInput.BaseStream;
                s.Write(bytes, 0, bytes.Length);
                s.Flush();
            }
            catch (Exception) { throw new HttpError(409, "This run is not accepting input."); }
        }

        static void KillTree(int pid, bool wait)
        {
            try
            {
                var p = Process.Start(new ProcessStartInfo("taskkill", "/pid " + pid + " /T /F") { UseShellExecute = false, CreateNoWindow = true });
                if (wait && p != null) p.WaitForExit(5000);
            }
            catch { }
        }

        public void Stop(string id)
        {
            int pid;
            lock (gate)
            {
                Agent a;
                if (!agents.TryGetValue(id, out a) || a.Proc == null) return;
                a.Status = "stopping";
                pid = a.Pid;
            }
            KillTree(pid, false); // kills cmd.exe and the agent it started
        }

        public void Remove(string id)
        {
            Stop(id);
            lock (gate) agents.Remove(id);
            Changed();
        }

        /// <summary>Kill every running agent and wait, so none outlive podr.</summary>
        public void StopAll()
        {
            var pids = new List<int>();
            lock (gate)
            {
                queues.Clear();
                foreach (var a in agents.Values) if (a.Proc != null) { a.Status = "stopping"; pids.Add(a.Pid); }
            }
            foreach (var pid in pids) KillTree(pid, true);
        }

        void RecordUsage(Agent a)
        {
            var ws = J.Find(J.A(Store.State, "workspaces"), a.WorkspaceId);
            if (ws == null) return;
            var u = J.O(ws, "usage");
            u["runs"] = J.L(u, "runs") + 1;
            u["ms"] = J.L(u, "ms") + (a.EndedAt - a.StartedAt);
            u["bytesOut"] = J.L(u, "bytesOut") + a.BytesOut;
            var h = J.A(ws, "history");
            h.Insert(0, J.Obj("command", a.Command, "label", a.Label, "prompt", a.Prompt.Length > 500 ? a.Prompt.Substring(0, 500) : a.Prompt,
                "status", a.Status, "exitCode", a.ExitCode, "startedAt", a.StartedAt, "endedAt", a.EndedAt));
            if (h.Count > 50) h.RemoveRange(50, h.Count - 50);
            Store.Save();
        }
    }
}
