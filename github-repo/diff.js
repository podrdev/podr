/*
 * podr diff engine — used by the podr window (the C# twin is Diff.cs).
 * Myers O(ND) diff, word-level intra-line highlighting, unified patch
 * formatting and git patch parsing. No dependencies.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PodDiff = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_EDIT_DISTANCE = 8000;

  // ---------- core sequence diff ----------

  function myersCore(a, b, eq) {
    var n = a.length, m = b.length, i, j, ops = [];
    if (n === 0) { for (j = 0; j < m; j++) ops.push({ t: '+', b: j }); return ops; }
    if (m === 0) { for (i = 0; i < n; i++) ops.push({ t: '-', a: i }); return ops; }

    var max = n + m, off = max + 1;
    var v = new Int32Array(2 * max + 3);
    var trace = [];
    var found = false;

    for (var d = 0; d <= max; d++) {
      if (d > MAX_EDIT_DISTANCE) break;
      for (var k = -d; k <= d; k += 2) {
        var x;
        if (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) x = v[off + k + 1];
        else x = v[off + k - 1] + 1;
        var y = x - k;
        while (x < n && y < m && eq(a[x], b[y])) { x++; y++; }
        v[off + k] = x;
        if (x >= n && y >= m) { found = true; break; }
      }
      trace.push(v.slice(off - d, off + d + 1));
      if (found) break;
    }

    if (!found) {
      // Too different to diff cheaply: replace everything.
      for (i = 0; i < n; i++) ops.push({ t: '-', a: i });
      for (j = 0; j < m; j++) ops.push({ t: '+', b: j });
      return ops;
    }

    var cx = n, cy = m;
    for (var dd = trace.length - 1; dd > 0; dd--) {
      var prev = trace[dd - 1];
      var pd = dd - 1;
      var kk = cx - cy;
      var get = function (q) { return prev[q + pd]; };
      var prevK = (kk === -dd || (kk !== dd && get(kk - 1) < get(kk + 1))) ? kk + 1 : kk - 1;
      var prevX = get(prevK), prevY = prevX - prevK;
      while (cx > prevX && cy > prevY) { ops.push({ t: '=', a: cx - 1, b: cy - 1 }); cx--; cy--; }
      if (cx === prevX) { ops.push({ t: '+', b: cy - 1 }); cy--; }
      else { ops.push({ t: '-', a: cx - 1 }); cx--; }
    }
    while (cx > 0 && cy > 0) { ops.push({ t: '=', a: cx - 1, b: cy - 1 }); cx--; cy--; }
    return ops.reverse();
  }

  /** Diff two arrays. Returns ops: {t:'='|'-'|'+', a?, b?} with absolute indexes. */
  function diffSeq(a, b, eq) {
    eq = eq || function (x, y) { return x === y; };
    var start = 0;
    while (start < a.length && start < b.length && eq(a[start], b[start])) start++;
    var ea = a.length, eb = b.length;
    while (ea > start && eb > start && eq(a[ea - 1], b[eb - 1])) { ea--; eb--; }
    var ops = [], i;
    for (i = 0; i < start; i++) ops.push({ t: '=', a: i, b: i });
    var mid = myersCore(a.slice(start, ea), b.slice(start, eb), eq);
    for (i = 0; i < mid.length; i++) {
      var o = mid[i], c = { t: o.t };
      if (o.a !== undefined) c.a = o.a + start;
      if (o.b !== undefined) c.b = o.b + start;
      ops.push(c);
    }
    for (i = 0; i < a.length - ea; i++) ops.push({ t: '=', a: ea + i, b: eb + i });
    return ops;
  }

  // ---------- text / line diff ----------

  function splitLines(text) {
    if (text === '' || text == null) return [];
    var lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  function normalizer(opts) {
    opts = opts || {};
    return function (s) {
      if (opts.ignoreWhitespace) s = s.replace(/\s+/g, ' ').trim();
      if (opts.ignoreCase) s = s.toLowerCase();
      return s;
    };
  }

  /**
   * Line diff. Returns rows: {type:'equal'|'del'|'add', oldNo, newNo, text}
   */
  function diffLines(oldText, newText, opts) {
    var a = Array.isArray(oldText) ? oldText : splitLines(oldText);
    var b = Array.isArray(newText) ? newText : splitLines(newText);
    var norm = normalizer(opts);
    var na = a.map(norm), nb = b.map(norm);
    var ops = diffSeq(na, nb);
    return ops.map(function (o) {
      if (o.t === '=') return { type: 'equal', oldNo: o.a + 1, newNo: o.b + 1, text: b[o.b], oldText: a[o.a] };
      if (o.t === '-') return { type: 'del', oldNo: o.a + 1, newNo: null, text: a[o.a] };
      return { type: 'add', oldNo: null, newNo: o.b + 1, text: b[o.b] };
    });
  }

  function tokenize(s) { return s.match(/\s+|[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g) || []; }

  /** Word-level diff of two lines. Returns {left:[{t,text}], right:[{t,text}], similarity} */
  function diffWords(oldLine, newLine) {
    var a = tokenize(oldLine || ''), b = tokenize(newLine || '');
    var ops = diffSeq(a, b);
    var left = [], right = [], same = 0;
    function push(arr, t, text) {
      var last = arr[arr.length - 1];
      if (last && last.t === t) last.text += text; else arr.push({ t: t, text: text });
    }
    ops.forEach(function (o) {
      if (o.t === '=') { push(left, '=', a[o.a]); push(right, '=', b[o.b]); same += a[o.a].length; }
      else if (o.t === '-') push(left, '-', a[o.a]);
      else push(right, '+', b[o.b]);
    });
    var total = Math.max((oldLine || '').length, (newLine || '').length) || 1;
    return { left: left, right: right, similarity: same / total };
  }

  /**
   * Turn line rows into side-by-side pairs. Runs of deletions followed by
   * additions are paired so changed lines sit next to each other.
   * Returns [{left: row|null, right: row|null, words?}]
   */
  function toSideBySide(rows) {
    var out = [], i = 0;
    while (i < rows.length) {
      var r = rows[i];
      if (r.type === 'equal') { out.push({ left: r, right: r }); i++; continue; }
      var dels = [], adds = [];
      while (i < rows.length && rows[i].type === 'del') dels.push(rows[i++]);
      while (i < rows.length && rows[i].type === 'add') adds.push(rows[i++]);
      var n = Math.max(dels.length, adds.length);
      for (var j = 0; j < n; j++) {
        var pair = { left: dels[j] || null, right: adds[j] || null };
        if (pair.left && pair.right) {
          var w = diffWords(pair.left.text, pair.right.text);
          if (w.similarity >= 0.3) pair.words = w;
        }
        out.push(pair);
      }
    }
    return out;
  }

  /** Attach word highlights to a unified row list (del/add runs). */
  function withWordHighlights(rows) {
    var out = rows.map(function (r) { return Object.assign({}, r); });
    var i = 0;
    while (i < out.length) {
      if (out[i].type !== 'del') { i++; continue; }
      var ds = i; while (i < out.length && out[i].type === 'del') i++;
      var as = i; while (i < out.length && out[i].type === 'add') i++;
      var nd = as - ds, na = i - as;
      for (var j = 0; j < Math.min(nd, na); j++) {
        var w = diffWords(out[ds + j].text, out[as + j].text);
        if (w.similarity >= 0.3) { out[ds + j].words = w.left; out[as + j].words = w.right; }
      }
    }
    return out;
  }

  /** Group rows into hunks with `context` lines of surrounding context. */
  function toHunks(rows, context) {
    if (context == null) context = 3;
    var hunks = [], cur = null, lastChange = -Infinity;
    var changeIdx = [];
    rows.forEach(function (r, i) { if (r.type !== 'equal') changeIdx.push(i); });
    if (!changeIdx.length) return [];
    var ranges = [];
    changeIdx.forEach(function (ci) {
      var s = Math.max(0, ci - context), e = Math.min(rows.length - 1, ci + context);
      var last = ranges[ranges.length - 1];
      if (last && s <= last[1] + 1) last[1] = Math.max(last[1], e); else ranges.push([s, e]);
    });
    void cur; void lastChange;
    ranges.forEach(function (rg) {
      var slice = rows.slice(rg[0], rg[1] + 1);
      var oldStart = 0, newStart = 0, oldLines = 0, newLines = 0;
      // find starting line numbers
      for (var i = rg[0]; i >= 0; i--) { if (rows[i].oldNo) { oldStart = rows[i].oldNo + (i < rg[0] ? 1 : 0); break; } }
      for (i = rg[0]; i >= 0; i--) { if (rows[i].newNo) { newStart = rows[i].newNo + (i < rg[0] ? 1 : 0); break; } }
      if (!oldStart) oldStart = 1;
      if (!newStart) newStart = 1;
      slice.forEach(function (r) { if (r.type !== 'add') oldLines++; if (r.type !== 'del') newLines++; });
      if (oldLines === 0) oldStart = Math.max(0, oldStart - 1);
      if (newLines === 0) newStart = Math.max(0, newStart - 1);
      hunks.push({ oldStart: oldStart, oldLines: oldLines, newStart: newStart, newLines: newLines, rows: slice,
        header: '@@ -' + oldStart + ',' + oldLines + ' +' + newStart + ',' + newLines + ' @@' });
    });
    return hunks;
  }

  /** Produce a unified-diff patch string. */
  function formatUnified(rows, opts) {
    opts = opts || {};
    var hunks = toHunks(rows, opts.context == null ? 3 : opts.context);
    if (!hunks.length) return '';
    var out = ['--- ' + (opts.oldName || 'a'), '+++ ' + (opts.newName || 'b')];
    hunks.forEach(function (h) {
      out.push(h.header);
      h.rows.forEach(function (r) {
        out.push((r.type === 'equal' ? ' ' : r.type === 'del' ? '-' : '+') + r.text);
      });
    });
    return out.join('\n') + '\n';
  }

  function stats(rows) {
    var s = { additions: 0, deletions: 0, unchanged: 0 };
    rows.forEach(function (r) {
      if (r.type === 'add') s.additions++; else if (r.type === 'del') s.deletions++; else s.unchanged++;
    });
    s.changed = s.additions + s.deletions;
    var total = s.unchanged + Math.max(s.additions, s.deletions);
    s.similarity = total ? s.unchanged / total : 1;
    return s;
  }

  // ---------- git patch parsing ----------

  function unquotePath(p) {
    if (!p) return p;
    p = p.trim();
    if (p[0] === '"' && p[p.length - 1] === '"') p = p.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    return p;
  }

  function stripPrefix(p) {
    p = unquotePath(p);
    if (p === '/dev/null') return null;
    return p.replace(/^[ab]\//, '');
  }

  /**
   * Parse `git diff` / unified patch output.
   * Returns [{oldPath,newPath,path,status,binary,additions,deletions,hunks:[{header,rows}]}]
   */
  function parsePatch(text) {
    var lines = splitLines(text);
    var files = [], file = null, hunk = null, oldNo = 0, newNo = 0;
    function newFile() {
      file = { oldPath: null, newPath: null, path: null, status: 'modified', binary: false, additions: 0, deletions: 0, hunks: [] };
      files.push(file); hunk = null;
    }
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i], m;
      if (l.indexOf('diff --git ') === 0) {
        newFile();
        m = l.match(/^diff --git (\S+|"[^"]+") (\S+|"[^"]+")$/);
        if (m) { file.oldPath = stripPrefix(m[1]); file.newPath = stripPrefix(m[2]); }
        continue;
      }
      if (l.indexOf('--- ') === 0 && (!hunk || (lines[i + 1] || '').indexOf('+++ ') === 0)) {
        if (!file || file.hunks.length) newFile();
        file.oldPath = stripPrefix(l.slice(4).split('\t')[0]);
        if (file.oldPath === null) file.status = 'added';
        hunk = null; continue;
      }
      if (l.indexOf('+++ ') === 0 && file && !hunk) {
        file.newPath = stripPrefix(l.slice(4).split('\t')[0]);
        if (file.newPath === null) file.status = 'deleted';
        continue;
      }
      if (!file) continue;
      if (l.indexOf('new file mode') === 0) { file.status = 'added'; continue; }
      if (l.indexOf('deleted file mode') === 0) { file.status = 'deleted'; continue; }
      if (l.indexOf('rename from ') === 0) { file.status = 'renamed'; file.oldPath = l.slice(12); continue; }
      if (l.indexOf('rename to ') === 0) { file.status = 'renamed'; file.newPath = l.slice(10); continue; }
      if (l.indexOf('Binary files') === 0 || l.indexOf('GIT binary patch') === 0) { file.binary = true; continue; }
      m = l.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
      if (m) {
        oldNo = +m[1]; newNo = +m[3];
        hunk = { header: l, oldStart: oldNo, newStart: newNo, section: (m[5] || '').trim(), rows: [] };
        file.hunks.push(hunk); continue;
      }
      if (!hunk) continue;
      var c = l[0], body = l.slice(1);
      if (c === '+') { hunk.rows.push({ type: 'add', oldNo: null, newNo: newNo++, text: body }); file.additions++; }
      else if (c === '-') { hunk.rows.push({ type: 'del', oldNo: oldNo++, newNo: null, text: body }); file.deletions++; }
      else if (c === ' ' || l === '') { hunk.rows.push({ type: 'equal', oldNo: oldNo++, newNo: newNo++, text: body }); }
      // '\ No newline at end of file' and others are ignored
    }
    files.forEach(function (f) {
      f.path = f.newPath || f.oldPath || '(unknown)';
      if (f.status === 'modified' && f.oldPath && f.newPath && f.oldPath !== f.newPath) f.status = 'renamed';
    });
    return files;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  return {
    diffSeq: diffSeq,
    diffLines: diffLines,
    diffWords: diffWords,
    splitLines: splitLines,
    toSideBySide: toSideBySide,
    withWordHighlights: withWordHighlights,
    toHunks: toHunks,
    formatUnified: formatUnified,
    parsePatch: parsePatch,
    stats: stats,
    escapeHtml: escapeHtml
  };
});
