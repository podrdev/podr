// Wrappers around git.exe. Arguments are passed as a properly quoted argument
// list and never through a shell, so paths and branch names cannot inject.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace Podr
{
    using Dict = Dictionary<string, object>;

    public static class Git
    {
        const long UntrackedLimit = 512 * 1024; // bytes per untracked file shown in diffs

        /// <summary>Quote one argument the way CommandLineToArgvW expects.</summary>
        public static string Quote(string arg)
        {
            if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return arg;
            var sb = new StringBuilder("\"");
            for (int i = 0; ; i++)
            {
                int slashes = 0;
                while (i < arg.Length && arg[i] == '\\') { i++; slashes++; }
                if (i == arg.Length) { sb.Append('\\', slashes * 2); break; }
                if (arg[i] == '"') sb.Append('\\', slashes * 2 + 1).Append('"');
                else sb.Append('\\', slashes).Append(arg[i]);
            }
            return sb.Append('"').ToString();
        }

        public static string Run(string cwd, params string[] args)
        {
            if (!Directory.Exists(cwd)) throw new HttpError(404, "Folder not found: " + cwd);
            var parts = new List<string>();
            foreach (var a in args) parts.Add(Quote(a));
            var psi = new ProcessStartInfo("git", string.Join(" ", parts))
            {
                WorkingDirectory = cwd,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            psi.EnvironmentVariables["GIT_TERMINAL_PROMPT"] = "0";
            try
            {
                using (var p = Process.Start(psi))
                {
                    var err = new StringBuilder();
                    p.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (err) err.AppendLine(e.Data); };
                    p.BeginErrorReadLine();
                    string stdout = p.StandardOutput.ReadToEnd();
                    p.WaitForExit();
                    if (p.ExitCode != 0)
                    {
                        string msg = err.ToString().Trim();
                        throw new HttpError(500, msg.Length > 0 ? msg : "git failed (exit " + p.ExitCode + ")");
                    }
                    return stdout;
                }
            }
            catch (Win32Exception)
            {
                throw new HttpError(500, "Git was not found. Install Git for Windows (winget install Git.Git) and restart podr.");
            }
            catch (DirectoryNotFoundException)
            {
                throw new HttpError(404, "Folder not found: " + cwd);
            }
        }

        public static bool Available()
        {
            try { Run(Environment.CurrentDirectory, "--version"); return true; } catch { return false; }
        }

        public static string Toplevel(string dir)
        {
            if (!Directory.Exists(dir)) throw new HttpError(404, "Folder not found: " + dir);
            string top;
            try { top = Run(dir, "rev-parse", "--show-toplevel").Trim(); }
            catch (HttpError e)
            {
                if (e.Message.StartsWith("Git was not found")) throw;
                throw new HttpError(400, "That folder is not a git repository. Run \"git init\" in it first.");
            }
            return Path.GetFullPath(top);
        }

        public static string CurrentBranch(string dir) { return Run(dir, "rev-parse", "--abbrev-ref", "HEAD").Trim(); }
        public static string HeadSha(string dir) { return Run(dir, "rev-parse", "HEAD").Trim(); }

        public static string SafeName(string name)
        {
            string s = Regex.Replace((name ?? "").Trim().ToLowerInvariant(), "[^a-z0-9._-]+", "-").Trim('-', '.');
            if (s.Length > 60) s = s.Substring(0, 60).Trim('-', '.');
            return s.Length == 0 ? "workspace" : s;
        }

        /// <summary>Create a worktree on a new branch podr/&lt;name&gt; next to the repo.</summary>
        public static void AddWorktree(string repoPath, string name, string baseRef, out string dir, out string branch)
        {
            string slug = SafeName(name);
            string root = Path.Combine(Path.GetDirectoryName(repoPath) ?? repoPath, ".podr-worktrees", Path.GetFileName(repoPath));
            Directory.CreateDirectory(root);
            dir = Path.Combine(root, slug); branch = "podr/" + slug;
            int n = 1;
            while (Directory.Exists(dir) || BranchExists(repoPath, branch))
            {
                n++;
                dir = Path.Combine(root, slug + "-" + n); branch = "podr/" + slug + "-" + n;
            }
            if (string.IsNullOrEmpty(baseRef)) Run(repoPath, "worktree", "add", "-b", branch, dir);
            else Run(repoPath, "worktree", "add", "-b", branch, dir, baseRef);
        }

        static bool BranchExists(string repoPath, string branch)
        {
            try { Run(repoPath, "rev-parse", "--verify", "--quiet", "refs/heads/" + branch); return true; }
            catch { return false; }
        }

        public static void RemoveWorktree(string repoPath, string dir) { Run(repoPath, "worktree", "remove", "--force", dir); }

        public static Dict Status(string dir)
        {
            var lines = new List<string>(Run(dir, "status", "--porcelain=v1", "-b").Split(new[] { '\n' }, StringSplitOptions.RemoveEmptyEntries));
            string head = lines.Count > 0 ? lines[0] : "";
            var ahead = Regex.Match(head, @"ahead (\d+)");
            var behind = Regex.Match(head, @"behind (\d+)");
            return J.Obj(
                "branchLine", Regex.Replace(head, "^## ", ""),
                "ahead", ahead.Success ? int.Parse(ahead.Groups[1].Value) : 0,
                "behind", behind.Success ? int.Parse(behind.Groups[1].Value) : 0,
                "changed", Math.Max(0, lines.Count - 1));
        }

        static string UntrackedPatch(string dir)
        {
            var sb = new StringBuilder();
            foreach (var rel in Run(dir, "ls-files", "--others", "--exclude-standard", "-z").Split(new[] { '\0' }, StringSplitOptions.RemoveEmptyEntries))
            {
                string abs = Path.Combine(dir, rel.Replace('/', Path.DirectorySeparatorChar));
                string head = "diff --git a/" + rel + " b/" + rel + "\nnew file mode 100644\n";
                string binary = head + "Binary files /dev/null and b/" + rel + " differ\n";
                try
                {
                    var fi = new FileInfo(abs);
                    if (!fi.Exists) continue;
                    if (fi.Length > UntrackedLimit) { sb.Append(binary); continue; }
                    byte[] buf = File.ReadAllBytes(abs);
                    if (Array.IndexOf(buf, (byte)0) >= 0) { sb.Append(binary); continue; }
                    string[] lines = Diff.SplitLines(new UTF8Encoding(false).GetString(buf).TrimStart('﻿'));
                    sb.Append(head);
                    if (lines.Length == 0) continue;
                    sb.Append("--- /dev/null\n+++ b/").Append(rel).Append("\n@@ -0,0 +1,").Append(lines.Length).Append(" @@\n");
                    foreach (var l in lines) sb.Append('+').Append(l).Append('\n');
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            return sb.ToString();
        }

        /// <summary>
        /// Working-tree diff. against = "HEAD" for uncommitted changes, or any ref
        /// (the workspace's base branch) for everything the agent did.
        /// </summary>
        public static string DiffTree(string dir, string against)
        {
            string b = against;
            if (against != "HEAD")
            {
                try { b = Run(dir, "merge-base", against, "HEAD").Trim(); } catch { b = against; }
            }
            return Run(dir, "diff", "--no-color", "--no-ext-diff", "-M", b) + UntrackedPatch(dir);
        }

        public static string CommitAll(string dir, string message)
        {
            Run(dir, "add", "-A");
            Run(dir, "commit", "-m", message);
            return HeadSha(dir);
        }

        /// <summary>Snapshot the working tree without touching it. Returns a commit sha.</summary>
        public static string Snapshot(string dir, string refName)
        {
            string sha = Run(dir, "stash", "create", "podr checkpoint").Trim();
            if (sha.Length == 0) sha = HeadSha(dir);
            Run(dir, "update-ref", refName, sha);
            return sha;
        }

        /// <summary>Restore tracked file contents from a snapshot commit.</summary>
        public static void Restore(string dir, string sha) { Run(dir, "checkout", sha, "--", "."); }

        public static string DiffAgainstCommit(string dir, string sha) { return Run(dir, "diff", "--no-color", "--no-ext-diff", sha); }

        public static List<object> Log(string dir, int n)
        {
            var list = new List<object>();
            string o = Run(dir, "log", "-n" + n, "--pretty=format:%H%x1f%h%x1f%an%x1f%ar%x1f%s");
            foreach (var l in o.Split(new[] { '\n' }, StringSplitOptions.RemoveEmptyEntries))
            {
                var f = l.Split('\x1f');
                if (f.Length < 5) continue;
                list.Add(J.Obj("sha", f[0], "short", f[1], "author", f[2], "when", f[3], "subject", f[4]));
            }
            return list;
        }
    }

    public class HttpError : Exception
    {
        public int Status;
        public HttpError(int status, string message) : base(message) { Status = status; }
    }
}
