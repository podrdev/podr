// Diff engine for the `podr diff` command and for untracked files.
// Myers O(ND) line diff, word-level highlights, hunks and unified patches.
// The UI has the same engine in JavaScript (ui/diff.js).
using System;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;

namespace Podr
{
    public class Op { public char T; public int A = -1, B = -1; }
    public class Part { public char T; public string Text; }
    public class Row
    {
        public string Type;            // "equal", "del" or "add"
        public int OldNo, NewNo;       // 0 = none
        public string Text, OldText;
        public List<Part> Words;
    }
    public class Pair { public Row Left, Right; public List<Part> WL, WR; }
    public class Hunk
    {
        public int OldStart, OldLines, NewStart, NewLines;
        public List<Row> Rows = new List<Row>();
        public string Header;
    }
    public class DiffStats { public int Additions, Deletions, Unchanged; public double Similarity; public int Changed { get { return Additions + Deletions; } } }

    public static class Diff
    {
        const int MaxEditDistance = 8000;
        static readonly Regex TokenRx = new Regex(@"\s+|[A-Za-z0-9_]+|[^\sA-Za-z0-9_]", RegexOptions.Compiled);
        static readonly Regex WsRx = new Regex(@"\s+", RegexOptions.Compiled);

        static List<Op> Core(string[] a, int ao, int n, string[] b, int bo, int m)
        {
            var ops = new List<Op>();
            if (n == 0) { for (int j = 0; j < m; j++) ops.Add(new Op { T = '+', B = bo + j }); return ops; }
            if (m == 0) { for (int i = 0; i < n; i++) ops.Add(new Op { T = '-', A = ao + i }); return ops; }

            int max = n + m, off = max + 1;
            var v = new int[2 * max + 3];
            var trace = new List<int[]>();
            bool found = false;

            for (int d = 0; d <= max; d++)
            {
                if (d > MaxEditDistance) break;
                for (int k = -d; k <= d; k += 2)
                {
                    int x;
                    if (k == -d || (k != d && v[off + k - 1] < v[off + k + 1])) x = v[off + k + 1];
                    else x = v[off + k - 1] + 1;
                    int y = x - k;
                    while (x < n && y < m && a[ao + x] == b[bo + y]) { x++; y++; }
                    v[off + k] = x;
                    if (x >= n && y >= m) { found = true; break; }
                }
                var snap = new int[2 * d + 1];
                Array.Copy(v, off - d, snap, 0, 2 * d + 1);
                trace.Add(snap);
                if (found) break;
            }

            if (!found)
            {
                // Too different to diff cheaply: replace everything.
                for (int i = 0; i < n; i++) ops.Add(new Op { T = '-', A = ao + i });
                for (int j = 0; j < m; j++) ops.Add(new Op { T = '+', B = bo + j });
                return ops;
            }

            int cx = n, cy = m;
            for (int dd = trace.Count - 1; dd > 0; dd--)
            {
                var prev = trace[dd - 1];
                int pd = dd - 1, kk = cx - cy;
                int prevK = (kk == -dd || (kk != dd && prev[kk - 1 + pd] < prev[kk + 1 + pd])) ? kk + 1 : kk - 1;
                int prevX = prev[prevK + pd], prevY = prevX - prevK;
                while (cx > prevX && cy > prevY) { ops.Add(new Op { T = '=', A = ao + cx - 1, B = bo + cy - 1 }); cx--; cy--; }
                if (cx == prevX) { ops.Add(new Op { T = '+', B = bo + cy - 1 }); cy--; }
                else { ops.Add(new Op { T = '-', A = ao + cx - 1 }); cx--; }
            }
            while (cx > 0 && cy > 0) { ops.Add(new Op { T = '=', A = ao + cx - 1, B = bo + cy - 1 }); cx--; cy--; }
            ops.Reverse();
            return ops;
        }

        /// <summary>Diff two string arrays. Indexes in the result are absolute.</summary>
        public static List<Op> Seq(string[] a, string[] b)
        {
            int start = 0;
            while (start < a.Length && start < b.Length && a[start] == b[start]) start++;
            int ea = a.Length, eb = b.Length;
            while (ea > start && eb > start && a[ea - 1] == b[eb - 1]) { ea--; eb--; }
            var ops = new List<Op>();
            for (int i = 0; i < start; i++) ops.Add(new Op { T = '=', A = i, B = i });
            ops.AddRange(Core(a, start, ea - start, b, start, eb - start));
            for (int i = 0; i < a.Length - ea; i++) ops.Add(new Op { T = '=', A = ea + i, B = eb + i });
            return ops;
        }

        public static string[] SplitLines(string text)
        {
            if (string.IsNullOrEmpty(text)) return new string[0];
            var lines = new List<string>(text.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n'));
            if (lines[lines.Count - 1] == "") lines.RemoveAt(lines.Count - 1);
            return lines.ToArray();
        }

        public static List<Row> Lines(string oldText, string newText, bool ignoreWhitespace = false, bool ignoreCase = false)
        {
            string[] a = SplitLines(oldText), b = SplitLines(newText);
            string[] na = a, nb = b;
            if (ignoreWhitespace || ignoreCase)
            {
                Func<string, string> norm = s =>
                {
                    if (ignoreWhitespace) s = WsRx.Replace(s, " ").Trim();
                    if (ignoreCase) s = s.ToLowerInvariant();
                    return s;
                };
                na = Array.ConvertAll(a, x => norm(x));
                nb = Array.ConvertAll(b, x => norm(x));
            }
            var rows = new List<Row>();
            foreach (var o in Seq(na, nb))
            {
                if (o.T == '=') rows.Add(new Row { Type = "equal", OldNo = o.A + 1, NewNo = o.B + 1, Text = b[o.B], OldText = a[o.A] });
                else if (o.T == '-') rows.Add(new Row { Type = "del", OldNo = o.A + 1, Text = a[o.A] });
                else rows.Add(new Row { Type = "add", NewNo = o.B + 1, Text = b[o.B] });
            }
            return rows;
        }

        static string[] Tokenize(string s)
        {
            var ms = TokenRx.Matches(s ?? "");
            var r = new string[ms.Count];
            for (int i = 0; i < ms.Count; i++) r[i] = ms[i].Value;
            return r;
        }

        static void Push(List<Part> list, char t, string text)
        {
            if (list.Count > 0 && list[list.Count - 1].T == t) list[list.Count - 1].Text += text;
            else list.Add(new Part { T = t, Text = text });
        }

        /// <summary>Word-level diff of two lines. Returns similarity 0..1.</summary>
        public static double Words(string oldLine, string newLine, out List<Part> left, out List<Part> right)
        {
            string[] a = Tokenize(oldLine), b = Tokenize(newLine);
            left = new List<Part>(); right = new List<Part>();
            int same = 0;
            foreach (var o in Seq(a, b))
            {
                if (o.T == '=') { Push(left, '=', a[o.A]); Push(right, '=', b[o.B]); same += a[o.A].Length; }
                else if (o.T == '-') Push(left, '-', a[o.A]);
                else Push(right, '+', b[o.B]);
            }
            int total = Math.Max((oldLine ?? "").Length, (newLine ?? "").Length);
            return total == 0 ? 1 : (double)same / total;
        }

        /// <summary>Pair deletions with the additions that follow them.</summary>
        public static List<Pair> SideBySide(List<Row> rows)
        {
            var res = new List<Pair>();
            int i = 0;
            while (i < rows.Count)
            {
                var r = rows[i];
                if (r.Type == "equal") { res.Add(new Pair { Left = r, Right = r }); i++; continue; }
                var dels = new List<Row>(); var adds = new List<Row>();
                while (i < rows.Count && rows[i].Type == "del") dels.Add(rows[i++]);
                while (i < rows.Count && rows[i].Type == "add") adds.Add(rows[i++]);
                int n = Math.Max(dels.Count, adds.Count);
                for (int j = 0; j < n; j++)
                {
                    var p = new Pair { Left = j < dels.Count ? dels[j] : null, Right = j < adds.Count ? adds[j] : null };
                    if (p.Left != null && p.Right != null)
                    {
                        List<Part> l, rr;
                        if (Words(p.Left.Text, p.Right.Text, out l, out rr) >= 0.3) { p.WL = l; p.WR = rr; }
                    }
                    res.Add(p);
                }
            }
            return res;
        }

        /// <summary>Attach word highlights to del/add runs (for unified output).</summary>
        public static void AddWordHighlights(List<Row> rows)
        {
            int i = 0;
            while (i < rows.Count)
            {
                if (rows[i].Type != "del") { i++; continue; }
                int ds = i; while (i < rows.Count && rows[i].Type == "del") i++;
                int asx = i; while (i < rows.Count && rows[i].Type == "add") i++;
                int n = Math.Min(asx - ds, i - asx);
                for (int j = 0; j < n; j++)
                {
                    List<Part> l, r;
                    if (Words(rows[ds + j].Text, rows[asx + j].Text, out l, out r) >= 0.3) { rows[ds + j].Words = l; rows[asx + j].Words = r; }
                }
            }
        }

        public static List<Hunk> Hunks(List<Row> rows, int context = 3)
        {
            var hunks = new List<Hunk>();
            var ranges = new List<int[]>();
            for (int i = 0; i < rows.Count; i++)
            {
                if (rows[i].Type == "equal") continue;
                int s = Math.Max(0, i - context), e = Math.Min(rows.Count - 1, i + context);
                if (ranges.Count > 0 && s <= ranges[ranges.Count - 1][1] + 1) ranges[ranges.Count - 1][1] = Math.Max(ranges[ranges.Count - 1][1], e);
                else ranges.Add(new[] { s, e });
            }
            int oldSeen = 0, newSeen = 0, pos = 0; // last old/new line numbers before the current range
            foreach (var rg in ranges)
            {
                for (; pos < rg[0]; pos++) { if (rows[pos].OldNo > 0) oldSeen = rows[pos].OldNo; if (rows[pos].NewNo > 0) newSeen = rows[pos].NewNo; }
                var h = new Hunk();
                int firstOld = 0, firstNew = 0;
                for (int i = rg[0]; i <= rg[1]; i++)
                {
                    var r = rows[i];
                    h.Rows.Add(r);
                    if (r.Type != "add") { h.OldLines++; if (firstOld == 0) firstOld = r.OldNo; }
                    if (r.Type != "del") { h.NewLines++; if (firstNew == 0) firstNew = r.NewNo; }
                }
                h.OldStart = h.OldLines > 0 ? firstOld : oldSeen;
                h.NewStart = h.NewLines > 0 ? firstNew : newSeen;
                h.Header = "@@ -" + h.OldStart + "," + h.OldLines + " +" + h.NewStart + "," + h.NewLines + " @@";
                hunks.Add(h);
            }
            return hunks;
        }

        public static string Unified(List<Row> rows, string oldName, string newName, int context = 3)
        {
            var hunks = Hunks(rows, context);
            if (hunks.Count == 0) return "";
            var sb = new StringBuilder();
            sb.Append("--- ").Append(oldName).Append('\n').Append("+++ ").Append(newName).Append('\n');
            foreach (var h in hunks)
            {
                sb.Append(h.Header).Append('\n');
                foreach (var r in h.Rows)
                    sb.Append(r.Type == "equal" ? ' ' : r.Type == "del" ? '-' : '+').Append(r.Text).Append('\n');
            }
            return sb.ToString();
        }

        public static DiffStats Stats(List<Row> rows)
        {
            var s = new DiffStats();
            foreach (var r in rows)
            {
                if (r.Type == "add") s.Additions++; else if (r.Type == "del") s.Deletions++; else s.Unchanged++;
            }
            int total = s.Unchanged + Math.Max(s.Additions, s.Deletions);
            s.Similarity = total == 0 ? 1 : (double)s.Unchanged / total;
            return s;
        }
    }
}
