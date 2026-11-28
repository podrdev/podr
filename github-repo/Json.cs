// JSON helpers. State is kept as plain dictionaries and lists so it maps 1:1 to
// what the UI sends and receives.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Web.Script.Serialization;

namespace Podr
{
    using Dict = Dictionary<string, object>;

    public static class J
    {
        static JavaScriptSerializer New()
        {
            return new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 200 };
        }

        public static string Str(object o) { return New().Serialize(o); }

        public static object Parse(string s) { return Norm(New().DeserializeObject(s)); }

        public static Dict ParseObj(string s)
        {
            if (string.IsNullOrWhiteSpace(s)) return new Dict();
            var d = Parse(s) as Dict;
            if (d == null) throw new FormatException("expected a JSON object");
            return d;
        }

        // Arrays arrive as object[]; turn them into List<object> so they can grow.
        static object Norm(object o)
        {
            var d = o as Dict;
            if (d != null)
            {
                var r = new Dict();
                foreach (var kv in d) r[kv.Key] = Norm(kv.Value);
                return r;
            }
            if (o is string) return o;
            var e = o as IEnumerable;
            if (e != null)
            {
                var l = new List<object>();
                foreach (var x in e) l.Add(Norm(x));
                return l;
            }
            return o;
        }

        /// <summary>Build a dictionary from key, value, key, value...</summary>
        public static Dict Obj(params object[] kv)
        {
            var d = new Dict();
            for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
            return d;
        }

        public static bool Has(Dict d, string k) { return d != null && d.ContainsKey(k) && d[k] != null; }

        public static string S(Dict d, string k, string def = "")
        {
            return Has(d, k) ? Convert.ToString(d[k], System.Globalization.CultureInfo.InvariantCulture) : def;
        }

        public static long L(Dict d, string k, long def = 0)
        {
            if (!Has(d, k)) return def;
            try { return Convert.ToInt64(d[k], System.Globalization.CultureInfo.InvariantCulture); } catch { return def; }
        }

        public static bool B(Dict d, string k, bool def = false)
        {
            if (!Has(d, k)) return def;
            if (d[k] is bool) return (bool)d[k];
            return def;
        }

        /// <summary>Get a list, creating it if missing.</summary>
        public static List<object> A(Dict d, string k)
        {
            var l = Has(d, k) ? d[k] as List<object> : null;
            if (l == null) { l = new List<object>(); d[k] = l; }
            return l;
        }

        public static Dict O(Dict d, string k)
        {
            var o = Has(d, k) ? d[k] as Dict : null;
            if (o == null) { o = new Dict(); d[k] = o; }
            return o;
        }

        public static Dict Find(List<object> list, string id)
        {
            foreach (var x in list)
            {
                var d = x as Dict;
                if (d != null && S(d, "id") == id) return d;
            }
            return null;
        }

        public static long Now()
        {
            return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        }
    }
}
