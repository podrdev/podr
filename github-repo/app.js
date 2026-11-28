/* podr web UI — vanilla JS, no build step. */
(function () {
  'use strict';

  var D = window.PodDiff, C = window.PodCommit;
  var esc = D.escapeHtml;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); };

  // ------------------------------------------------------------------ api
  var api = {
    token: null, demo: false, backend: null,
    init: function () {
      var m = location.hash.match(/token=([a-f0-9]+)/);
      if (m) { sessionStorage.setItem('podr.token', m[1]); history.replaceState(null, '', location.pathname); }
      this.token = sessionStorage.getItem('podr.token');
      var self = this;
      var forceDemo = /[?&]demo\b/.test(location.search) || location.protocol === 'file:';
      if (forceDemo || !this.token) return Promise.resolve(this.startDemo());
      return this.call('GET', '/api/health').then(function () { self.listen(); }, function () { self.startDemo(); });
    },
    startDemo: function () {
      this.demo = true;
      this.backend = window.PodDemo.create(function (ev, data) { onEvent(ev, data); });
      $('#demoBadge').hidden = false;
    },
    call: function (method, path, body) {
      if (this.demo) return this.backend.call(method, path, body);
      return fetch(path, {
        method: method,
        headers: { 'content-type': 'application/json', 'x-podr-token': this.token || '' },
        body: body ? JSON.stringify(body) : undefined
      }).then(function (r) {
        return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.statusText); return j; });
      });
    },
    listen: function () {
      var es = new EventSource('/api/events?token=' + encodeURIComponent(this.token));
      ['state', 'output', 'exit'].forEach(function (ev) {
        es.addEventListener(ev, function (e) { onEvent(ev, JSON.parse(e.data)); });
      });
      es.addEventListener('notice', function (e) { toast(JSON.parse(e.data).message, true); });
      var lost = false;
      es.onopen = function () { lost = false; };
      es.onerror = function () { if (!lost) toast('Lost connection to podr. Reopen it from the Start menu.', true); lost = true; };
    }
  };

  // ---------------------------------------------------------------- state
  var S = {
    data: { repos: [], workspaces: [], agents: [], presets: [] },
    view: localStorage.getItem('podr.view') || 'difftext',
    tab: 'agent',
    outputs: {},           // agentId -> text
    diff: { against: 'HEAD', mode: localStorage.getItem('podr.diffMode') || 'split', wrap: true, file: null, files: [], patch: '', commenting: null },
    dt: { mode: localStorage.getItem('podr.dtMode') || 'split', ws: false, ic: false, context: 3 },
    seenExit: {}
  };

  function currentWs() { return S.data.workspaces.find(function (w) { return w.id === S.view; }); }

  function onEvent(ev, data) {
    if (ev === 'state') {
      S.data = data;
      renderSidebar();
      if (S.view !== 'difftext' && !currentWs()) setView('difftext');
      else refreshLive();
    } else if (ev === 'output') {
      S.outputs[data.agentId] = (S.outputs[data.agentId] || '') + data.chunk;
      var pre = document.querySelector('[data-term="' + data.agentId + '"]');
      if (pre) {
        var stick = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
        pre.textContent = S.outputs[data.agentId];
        if (stick) pre.scrollTop = pre.scrollHeight;
      }
    } else if (ev === 'exit') {
      if (S.seenExit[data.id]) return; S.seenExit[data.id] = 1;
      var w = S.data.workspaces.find(function (x) { return x.id === data.workspaceId; });
      var msg = (w ? w.name : 'agent') + ': ' + data.status;
      toast(msg, data.status === 'failed');
      if (document.hidden && window.Notification && Notification.permission === 'granted') new Notification('podr', { body: msg });
      if (S.view === data.workspaceId && S.tab === 'changes') loadDiff();
    }
  }

  // ------------------------------------------------------------- helpers
  function toast(msg, isErr) {
    var t = document.createElement('div');
    t.className = 'toast' + (isErr ? ' err' : '');
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(function () { t.remove(); }, 3200);
  }
  function fail(e) { toast(e.message || String(e), true); }
  function ago(ts) {
    var s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return s + 's ago'; if (s < 3600) return Math.round(s / 60) + 'm ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago'; return Math.round(s / 86400) + 'd ago';
  }
  function dur(ms) {
    var s = Math.round(ms / 1000); if (s < 60) return s + 's';
    var m = Math.floor(s / 60); if (m < 60) return m + 'm ' + (s % 60) + 's';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }
  function bytes(n) { return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
  function download(name, text) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = name; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  function copy(text) {
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error('Clipboard unavailable')))
      .then(function () { toast('Copied'); }, fail);
  }

  /** Small form dialog. fields: [{name,label,value,type,options,placeholder}] */
  function ask(title, fields, okLabel) {
    return new Promise(function (resolve) {
      var dlg = $('#dialog'), form = $('#dialogForm');
      form.innerHTML = '<h3>' + esc(title) + '</h3>' + fields.map(function (f) {
        var input;
        if (f.type === 'select') input = '<select name="' + f.name + '">' + f.options.map(function (o) {
          return '<option value="' + esc(o.value) + '"' + (o.value === f.value ? ' selected' : '') + '>' + esc(o.label) + '</option>';
        }).join('') + '</select>';
        else if (f.type === 'textarea') input = '<textarea name="' + f.name + '" rows="4" placeholder="' + esc(f.placeholder || '') + '">' + esc(f.value || '') + '</textarea>';
        else input = '<input name="' + f.name + '" value="' + esc(f.value || '') + '" placeholder="' + esc(f.placeholder || '') + '">';
        return '<label class="field">' + esc(f.label) + input + '</label>';
      }).join('') + '<div class="actions"><button class="btn primary" value="ok">' + esc(okLabel || 'OK') + '</button><button class="btn ghost" value="cancel" formnovalidate>Cancel</button></div>';
      dlg.onclose = function () {
        if (dlg.returnValue !== 'ok') return resolve(null);
        var out = {}; fields.forEach(function (f) { out[f.name] = form.elements[f.name].value; });
        resolve(out);
      };
      dlg.returnValue = '';
      dlg.showModal();
      var first = form.querySelector('input,textarea,select'); if (first) first.focus();
    });
  }
  function confirmAsk(title, okLabel) {
    return ask(title, [], okLabel || 'Confirm').then(function (r) { return !!r; });
  }

  // ------------------------------------------------------------- sidebar
  function wsStatus(w) {
    if (w.running) return 'running';
    var last = (w.history || [])[0];
    return last ? (last.status === 'done' ? 'done' : last.status === 'failed' ? 'failed' : '') : '';
  }
  function renderSidebar() {
    var list = S.data.workspaces.slice().sort(function (a, b) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.createdAt - a.createdAt; });
    $('#wsList').innerHTML = list.length ? list.map(function (w) {
      var q = (w.queue || []).length;
      return '<li><button class="ws-item' + (S.view === w.id ? ' active' : '') + '" data-ws="' + w.id + '">' +
        '<span class="status ' + wsStatus(w) + '"></span><span class="name">' + esc(w.name) + '</span>' +
        (q ? '<span class="meta">+' + q + '</span>' : '') + '</button></li>';
    }).join('') : '<li class="muted" style="padding:6px 8px;font-size:13px">No workspaces yet</li>';
    $$('.nav-item').forEach(function (b) { b.classList.toggle('active', b.dataset.view === S.view); });
  }

  function setView(v, tab) {
    S.view = v; if (tab) S.tab = tab;
    localStorage.setItem('podr.view', v);
    S.diff.file = null; S.diff.commenting = null;
    renderSidebar(); renderMain();
  }

  // ---------------------------------------------------------------- main
  function renderMain() {
    if (S.view === 'difftext') return renderDiffText();
    var w = currentWs();
    if (!w) return renderEmpty();
    renderWorkspace(w);
  }

  function renderEmpty() {
    $('#main').innerHTML = '<div class="empty"><h2>No workspace selected</h2><p>Add a git repository, then create a workspace. Each workspace is its own git worktree and branch, so agents never step on each other.</p>' +
      '<div class="actions"><button class="btn" data-act="add-repo">Add repository</button><button class="btn primary" data-act="new-ws">New workspace</button></div></div>';
  }

  function renderWorkspace(w) {
    var repo = S.data.repos.find(function (r) { return r.id === w.repoId; }) || {};
    var agentsHere = S.data.agents.filter(function (a) { return a.workspaceId === w.id; });
    var tabs = [['agent', 'Agent', agentsHere.length], ['changes', 'Changes', null], ['checkpoints', 'Checkpoints', (w.checkpoints || []).length],
      ['notes', 'Notes', null], ['history', 'Activity', (w.history || []).length]];
    $('#main').innerHTML =
      '<div class="head"><h1><span class="status ' + wsStatus(w) + '"></span>' + esc(w.name) +
      '<span class="grow"></span></h1>' +
      '<div class="sub"><span>' + esc(repo.name || '') + '</span><span>⎇ ' + esc(w.branch) + '</span><span>from ' + esc(w.base) + '</span><span title="' + esc(w.dir) + '">' + esc(w.dir) + '</span></div>' +
      '<div class="tabs">' + tabs.map(function (t) {
        return '<button class="tab' + (S.tab === t[0] ? ' active' : '') + '" data-tab="' + t[0] + '">' + t[1] + (t[2] ? '<span class="count">' + t[2] + '</span>' : '') + '</button>';
      }).join('') + '<span style="flex:1"></span>' + (api.demo ? '' : '<button class="btn ghost sm" data-act="open-folder">Open folder</button><button class="btn ghost sm" data-act="open-terminal">Terminal</button>') + '<button class="btn ghost sm" data-act="pin">' + (w.pinned ? 'Unpin' : 'Pin') + '</button><button class="btn ghost sm danger" data-act="delete-ws">Delete</button></div></div>' +
      '<div class="body" id="tabBody"></div>';
    renderTab(w);
  }

  function renderTab(w) {
    var body = $('#tabBody');
    body.className = 'body';
    if (S.tab === 'agent') renderAgentTab(w, body);
    else if (S.tab === 'changes') { body.className = 'body flush'; renderChangesShell(w, body); loadDiff(); }
    else if (S.tab === 'checkpoints') renderCheckpoints(w, body);
    else if (S.tab === 'notes') renderNotes(w, body);
    else renderHistory(w, body);
  }

  // Called on every server state push: update only what is cheap & safe.
  function refreshLive() {
    var w = currentWs();
    if (!w) return;
    var focused = document.activeElement;
    var typing = focused && /INPUT|TEXTAREA|SELECT/.test(focused.tagName) && $('#main').contains(focused);
    if (S.tab === 'agent' && !typing) { renderWorkspace(w); return; }
    // otherwise refresh just header status dot
    var dot = $('.head h1 .status'); if (dot) dot.className = 'status ' + wsStatus(w);
  }

  // --------------------------------------------------------------- agent tab
  function renderAgentTab(w, body) {
    var presets = S.data.presets || [];
    var saved = JSON.parse(localStorage.getItem('podr.run.' + w.id) || '{}');
    var cmd = saved.command || (presets[0] && presets[0].command) || '';
    var agents = S.data.agents.filter(function (a) { return a.workspaceId === w.id; }).sort(function (a, b) { return b.startedAt - a.startedAt; });
    var queue = w.queue || [];

    body.innerHTML =
      '<div class="stack">' +
      '<div class="card run-box">' +
      '<div class="row"><select id="presetSel">' + presets.map(function (p) {
        return '<option value="' + esc(p.command) + '"' + (p.command === cmd ? ' selected' : '') + '>' + esc(p.label) + '</option>';
      }).join('') + '<option value="">Custom…</option></select>' +
      '<input id="cmdInput" class="mono" value="' + esc(cmd) + '" placeholder="Command, e.g. claude -p"></div>' +
      '<textarea id="promptInput" rows="4" placeholder="What should the agent do? (sent on stdin, or as {prompt})">' + esc(saved.prompt || '') + '</textarea>' +
      '<div class="toolbar"><label class="check"><input type="checkbox" id="cpCheck" checked> Checkpoint first</label><span class="grow"></span>' +
      '<span class="muted" style="font-size:12px">Ctrl+Enter to run</span>' +
      '<button class="btn" data-act="queue">Add to queue</button><button class="btn primary" data-act="run">Run agent</button></div>' +
      '</div>' +
      (queue.length ? '<div class="section-title">Queue</div><div class="card">' + queue.map(function (j, i) {
        return '<div class="queue-item"><span class="mono muted">' + (i + 1) + '</span><span class="q">' + esc(j.prompt || j.command) + '</span><span class="pill">' + esc(j.command) + '</span>' +
          '<button class="btn ghost sm" data-act="dequeue" data-id="' + j.id + '">Remove</button></div>';
      }).join('') + '</div>' : '') +
      (agents.length ? '<div class="section-title">Runs</div>' : '') +
      agents.map(function (a) {
        var live = a.status === 'running';
        return '<div class="card agent"><div class="agent-head"><span class="pill ' + a.status + '">' + a.status + '</span>' +
          '<span class="cmd" title="' + esc(a.prompt) + '">' + esc(a.command) + (a.prompt ? ' <span class="muted">‹ ' + esc(a.prompt.split('\n')[0].slice(0, 90)) + '</span>' : '') + '</span>' +
          '<span class="muted mono" style="font-size:12px"' + (live ? ' data-started="' + a.startedAt + '"' : '') + '>' + (live ? dur(Date.now() - a.startedAt) : dur((a.endedAt || Date.now()) - a.startedAt)) + '</span>' +
          (live ? '<button class="btn sm danger" data-act="stop" data-id="' + a.id + '">Stop</button>' : '<button class="btn ghost sm" data-act="dismiss" data-id="' + a.id + '">Dismiss</button>') +
          '</div><pre class="term" data-term="' + a.id + '"></pre>' +
          (live && !a.prompt ? '<div class="agent-input"><input data-input="' + a.id + '" class="mono" placeholder="Send input to the process…"><button class="btn sm" data-act="send" data-id="' + a.id + '">Send</button></div>' : '') +
          '</div>';
      }).join('') +
      (!agents.length && !queue.length ? '<p class="muted" style="font-size:13px">Nothing has run here yet. Pick an agent, describe the task, and run it. Output streams in live; changes show up under <b>Changes</b>.</p>' : '') +
      '</div>';

    agents.forEach(function (a) {
      var pre = body.querySelector('[data-term="' + a.id + '"]');
      if (S.outputs[a.id] != null) { pre.textContent = S.outputs[a.id]; pre.scrollTop = pre.scrollHeight; }
      else api.call('GET', '/api/agents/' + a.id + '/output').then(function (r) {
        S.outputs[a.id] = r.output; pre.textContent = r.output; pre.scrollTop = pre.scrollHeight;
      }, function () {});
    });

    var save = function () { localStorage.setItem('podr.run.' + w.id, JSON.stringify({ command: $('#cmdInput').value, prompt: $('#promptInput').value })); };
    $('#presetSel').onchange = function (e) { if (e.target.value) $('#cmdInput').value = e.target.value; else $('#cmdInput').focus(); save(); };
    $('#cmdInput').oninput = save; $('#promptInput').oninput = save;
    $('#promptInput').onkeydown = function (e) { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); runAgent(w, false); } };
  }

  function runAgent(w, queue, overridePrompt) {
    var command = overridePrompt != null ? (JSON.parse(localStorage.getItem('podr.run.' + w.id) || '{}').command || (S.data.presets[0] || {}).command) : $('#cmdInput').value.trim();
    var prompt = overridePrompt != null ? overridePrompt : $('#promptInput').value;
    if (!command) return toast('Enter a command first', true);
    var cp = $('#cpCheck') ? $('#cpCheck').checked : true;
    return api.call('POST', '/api/workspaces/' + w.id + '/run', { command: command, prompt: prompt, queue: queue || w.running, checkpoint: cp })
      .then(function () {
        toast(queue || w.running ? 'Queued' : 'Agent started');
        if (overridePrompt == null) { $('#promptInput').value = ''; localStorage.setItem('podr.run.' + w.id, JSON.stringify({ command: command, prompt: '' })); }
      }, fail);
  }

  // -------------------------------------------------------------- changes
  function renderChangesShell(w, body) {
    body.innerHTML = '<div class="changes"><div class="files" id="fileList"></div><div class="diff-pane" id="diffPane">' +
      '<div class="diff-tools toolbar">' +
      '<div class="seg" id="againstSeg"><button data-v="HEAD">Uncommitted</button><button data-v="base">All vs ' + esc(w.base) + '</button></div>' +
      '<div class="seg" id="modeSeg"><button data-v="split">Split</button><button data-v="unified">Unified</button></div>' +
      '<label class="check"><input type="checkbox" id="wrapCheck"' + (S.diff.wrap ? ' checked' : '') + '> Wrap</label>' +
      '<span class="grow"></span><span id="diffStats" class="mono" style="font-size:12.5px"></span>' +
      '<button class="btn sm" data-act="send-review" id="reviewBtn">Send review</button>' +
      '<button class="btn sm" data-act="export-patch">.patch</button>' +
      '<button class="btn sm primary" data-act="commit">Commit…</button>' +
      '</div><div id="diffBody"><div class="diff-empty">Loading…</div></div></div></div>';
    $$('#againstSeg button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === S.diff.against); });
    $$('#modeSeg button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === S.diff.mode); });
  }

  function loadDiff() {
    var w = currentWs(); if (!w || S.tab !== 'changes') return;
    api.call('GET', '/api/workspaces/' + w.id + '/diff?against=' + (S.diff.against === 'base' ? 'base' : 'HEAD')).then(function (r) {
      S.diff.patch = r.patch || '';
      S.diff.files = D.parsePatch(S.diff.patch);
      if (S.diff.file && !S.diff.files.some(function (f) { return f.path === S.diff.file; })) S.diff.file = null;
      paintDiff();
    }, function (e) { var b = $('#diffBody'); if (b) b.innerHTML = '<div class="diff-empty">' + esc(e.message) + '</div>'; });
  }

  function paintDiff() {
    var w = currentWs(); if (!w || !$('#diffBody')) return;
    var files = S.diff.files, add = 0, del = 0;
    files.forEach(function (f) { add += f.additions; del += f.deletions; });
    var nComments = (w.comments || []).length;
    $('#diffStats').innerHTML = files.length ? files.length + ' files <span class="stat-add">+' + add + '</span> <span class="stat-del">−' + del + '</span>' : '';
    $('#reviewBtn').textContent = 'Send review' + (nComments ? ' (' + nComments + ')' : '');
    $('#reviewBtn').disabled = !nComments;

    $('#fileList').innerHTML = files.length ? files.map(function (f) {
      var s = { added: 'A', deleted: 'D', renamed: 'R' }[f.status] || 'M';
      var cc = (w.comments || []).filter(function (c) { return c.file === f.path; }).length;
      return '<div class="file-item' + (S.diff.file === f.path ? ' active' : '') + '" data-file="' + esc(f.path) + '"><span class="s ' + f.status + '">' + s + '</span>' +
        '<span class="p" title="' + esc(f.path) + '">&lrm;' + esc(f.path) + '</span>' + (cc ? '<span class="pill">' + cc + '</span>' : '') + '</div>';
    }).join('') : '<div class="muted" style="padding:8px;font-size:13px">No changes</div>';

    var shown = S.diff.file ? files.filter(function (f) { return f.path === S.diff.file; }) : files;
    $('#diffBody').innerHTML = shown.length ? shown.map(function (f) { return renderFileBlock(f, w); }).join('') :
      '<div class="diff-empty">' + (S.diff.against === 'HEAD' ? 'Working tree is clean. Switch to “All vs ' + esc(w.base) + '” to see committed work.' : 'No differences from ' + esc(w.base) + '.') + '</div>';
  }

  function renderFileBlock(f, w) {
    var comments = (w || {}).comments ? w.comments.filter(function (c) { return c.file === f.path; }) : [];
    var head = '<div class="file-title"><span class="s ' + f.status + '">' + ({ added: 'A', deleted: 'D', renamed: 'R' }[f.status] || 'M') + '</span>' +
      '<span class="p">' + (f.status === 'renamed' && f.oldPath !== f.newPath ? esc(f.oldPath) + ' → ' : '') + esc(f.path) + '</span>' +
      '<span class="stat-add">+' + f.additions + '</span><span class="stat-del">−' + f.deletions + '</span></div>';
    if (f.binary) return '<div class="file-block">' + head + '<div class="binary">Binary file not shown</div></div>';
    var rows = '';
    f.hunks.forEach(function (h) {
      rows += renderRows(h.rows, S.diff.mode, { file: f.path, comments: comments, header: h.header, commentable: !!w });
    });
    return '<div class="file-block">' + head + '<table class="diff ' + S.diff.mode + (S.diff.wrap ? '' : ' nowrap') + '">' + colgroup(S.diff.mode) + rows + '</table></div>';
  }

  function colgroup(mode) {
    return mode === 'split'
      ? '<colgroup><col style="width:52px"><col style="width:18px"><col><col style="width:52px"><col style="width:18px"><col></colgroup>'
      : '<colgroup><col style="width:52px"><col style="width:52px"><col style="width:18px"><col></colgroup>';
  }

  function wordsHtml(parts, cls) {
    return parts.map(function (p) { return p.t === '=' ? esc(p.text) : '<span class="' + cls + '">' + esc(p.text) + '</span>'; }).join('');
  }

  /** Render rows (one hunk, or the whole thing) to <tr>s. */
  function renderRows(rows, mode, o) {
    o = o || {};
    var out = '';
    var span = mode === 'split' ? 6 : 4;
    if (o.header) out += '<tr class="hunk"><td colspan="' + span + '">' + esc(o.header) + '</td></tr>';
    var commentRows = function (side, line) {
      var html = '';
      (o.comments || []).forEach(function (c) {
        if (c.side === side && c.line === line) html += '<tr class="comment"><td colspan="' + span + '"><div class="comment-box"><span class="t">💬 ' + esc(c.text) + '</span><button class="btn ghost sm" data-act="del-comment" data-id="' + c.id + '">Delete</button></div></td></tr>';
      });
      var cm = S.diff.commenting;
      if (cm && cm.file === o.file && cm.side === side && cm.line === line) {
        html += '<tr class="comment"><td colspan="' + span + '"><div class="comment-box"><input class="t" id="commentInput" placeholder="Note for the agent on this line… (Enter to save, Esc to cancel)"><button class="btn sm primary" data-act="save-comment">Save</button></div></td></tr>';
      }
      return html;
    };
    // `target` lets context lines on the old side anchor comments to the new line.
    var ln = function (n, side, cls, code, target) {
      if (!n) return '<td class="ln ' + cls + '"></td>';
      var tl = target ? target.line : n, ts = target ? target.side : side;
      return '<td class="ln ' + cls + '"' + (o.commentable ? ' data-line="' + tl + '" data-side="' + ts + '" data-file="' + esc(o.file || '') + '" data-code="' + esc((code || '').slice(0, 300)) + '" title="Comment on this line"' : '') + '>' + n + '</td>';
    };

    if (mode === 'split') {
      D.toSideBySide(rows).forEach(function (p) {
        var L = p.left, R = p.right, lc, rc, lt, rt;
        if (L && R && L.type === 'equal') {
          out += '<tr>' + ln(L.oldNo, 'old', '', L.text, { line: R.newNo, side: 'new' }) + '<td class="sign"></td><td>' + esc(L.oldText != null ? L.oldText : L.text) + '</td>' + ln(R.newNo, 'new', '', R.text) + '<td class="sign"></td><td>' + esc(R.text) + '</td></tr>';
          out += commentRows('new', R.newNo);
          return;
        }
        lc = L ? 'del' : 'blank'; rc = R ? 'add' : 'blank';
        lt = L ? (p.words ? wordsHtml(p.words.left, 'w-del') : esc(L.text)) : '';
        rt = R ? (p.words ? wordsHtml(p.words.right, 'w-add') : esc(R.text)) : '';
        out += '<tr>' + (L ? ln(L.oldNo, 'old', 'del', L.text) + '<td class="sign del">−</td>' : '<td class="blank"></td><td class="blank"></td>') + '<td class="' + lc + '">' + lt + '</td>' +
          (R ? ln(R.newNo, 'new', 'add', R.text) + '<td class="sign add">+</td>' : '<td class="blank"></td><td class="blank"></td>') + '<td class="' + rc + '">' + rt + '</td></tr>';
        if (L) out += commentRows('old', L.oldNo);
        if (R) out += commentRows('new', R.newNo);
      });
    } else {
      D.withWordHighlights(rows).forEach(function (r) {
        var cls = r.type === 'add' ? 'add' : r.type === 'del' ? 'del' : '';
        var text = r.words ? wordsHtml(r.words, r.type === 'add' ? 'w-add' : 'w-del') : esc(r.type === 'equal' && r.oldText != null ? r.text : r.text);
        out += '<tr>' + ln(r.oldNo, 'old', cls, r.text, r.type === 'equal' ? { line: r.newNo, side: 'new' } : null) + ln(r.type === 'del' ? null : r.newNo, 'new', cls, r.text) +
          '<td class="sign ' + cls + '">' + (r.type === 'add' ? '+' : r.type === 'del' ? '−' : '') + '</td><td class="' + cls + '">' + text + '</td></tr>';
        out += commentRows(r.type === 'del' ? 'old' : 'new', r.type === 'del' ? r.oldNo : r.newNo);
      });
    }
    return out;
  }

  function buildReview(w) {
    var byFile = {};
    (w.comments || []).forEach(function (c) { (byFile[c.file] = byFile[c.file] || []).push(c); });
    var parts = ['Please address these review comments on your changes in this workspace:', ''];
    Object.keys(byFile).forEach(function (f) {
      parts.push('## ' + f);
      byFile[f].sort(function (a, b) { return a.line - b.line; }).forEach(function (c) {
        parts.push('- line ' + c.line + (c.side === 'old' ? ' (removed line)' : '') + (c.code ? ': `' + c.code.trim().slice(0, 120) + '`' : ''));
        parts.push('  ' + c.text);
      });
      parts.push('');
    });
    return parts.join('\n');
  }

  // ----------------------------------------------------------- checkpoints
  function renderCheckpoints(w, body) {
    var cps = w.checkpoints || [];
    body.innerHTML = '<div class="stack"><div class="toolbar"><p class="muted grow" style="margin:0;font-size:13px">Checkpoints snapshot the working tree without touching it. podr makes one automatically before every agent run and before every restore.</p>' +
      '<button class="btn primary" data-act="new-cp">Create checkpoint</button></div>' +
      (cps.length ? '<div class="card">' + cps.map(function (c) {
        return '<div class="list-row"><div class="main-col"><div class="t">' + esc(c.label) + '</div><div class="d">' + esc(String(c.sha).slice(0, 8)) + ' · ' + ago(c.createdAt) + '</div></div>' +
          '<button class="btn sm" data-act="cp-diff" data-id="' + c.id + '">Compare</button>' +
          '<button class="btn sm" data-act="cp-restore" data-id="' + c.id + '">Restore</button>' +
          '<button class="btn ghost sm danger" data-act="cp-del" data-id="' + c.id + '">Delete</button></div>';
      }).join('') + '</div>' : '<p class="muted">No checkpoints yet.</p>') +
      '<div id="cpDiff"></div></div>';
  }

  // ----------------------------------------------------------------- notes
  function renderNotes(w, body) {
    body.innerHTML = '<div class="stack"><p class="muted" style="margin:0;font-size:13px">Scratchpad for this workspace. Saved automatically. Use “Send as prompt” to hand it to the agent.</p>' +
      '<textarea id="notesInput" rows="18" placeholder="Context, decisions, TODOs…">' + esc(w.notes || '') + '</textarea>' +
      '<div class="toolbar"><span class="muted grow" id="notesState" style="font-size:12px"></span><button class="btn" data-act="notes-prompt">Send as prompt</button></div></div>';
    var t;
    $('#notesInput').oninput = function (e) {
      clearTimeout(t); $('#notesState').textContent = 'Saving…';
      t = setTimeout(function () {
        api.call('PATCH', '/api/workspaces/' + w.id, { notes: e.target.value }).then(function () { w.notes = e.target.value; $('#notesState').textContent = 'Saved'; }, fail);
      }, 500);
    };
  }

  // --------------------------------------------------------------- history
  function renderHistory(w, body) {
    var u = w.usage || { runs: 0, ms: 0, bytesOut: 0 };
    var h = w.history || [];
    var ok = h.filter(function (x) { return x.status === 'done'; }).length;
    body.innerHTML = '<div class="stack"><div class="metrics">' +
      metric(u.runs, 'agent runs') + metric(dur(u.ms), 'agent time') + metric(h.length ? Math.round(ok / h.length * 100) + '%' : '—', 'success rate') + metric(bytes(u.bytesOut), 'output') +
      '</div><div class="section-title">Recent runs</div>' +
      (h.length ? '<div class="card">' + h.map(function (x, i) {
        return '<div class="list-row"><span class="pill ' + x.status + '">' + x.status + '</span><div class="main-col"><div class="t">' + esc(x.prompt || x.command) + '</div>' +
          '<div class="d">' + esc(x.command) + ' · ' + ago(x.startedAt) + ' · ' + dur((x.endedAt || x.startedAt) - x.startedAt) + '</div></div>' +
          (x.prompt ? '<button class="btn ghost sm" data-act="rerun" data-i="' + i + '">Run again</button>' : '') + '</div>';
      }).join('') + '</div>' : '<p class="muted">No runs yet.</p>') + '</div>';
  }
  function metric(v, k) { return '<div class="card metric"><div class="v">' + esc(String(v)) + '</div><div class="k">' + k + '</div></div>'; }

  // ------------------------------------------------------------- diff text
  var DT_SAMPLE_A = 'The quick brown fox\njumps over the lazy dog.\n\nPack my box with\nfive dozen liquor jugs.\nHow vexingly quick daft zebras jump!\n';
  var DT_SAMPLE_B = 'The quick red fox\njumps over the lazy dog.\n\nPack my box with\nsix dozen liquor jugs.\nSphinx of black quartz, judge my vow.\nHow vexingly quick daft zebras jump!\n';

  function renderDiffText() {
    var a = localStorage.getItem('podr.dt.a'), b = localStorage.getItem('podr.dt.b');
    if (a == null && b == null) { a = DT_SAMPLE_A; b = DT_SAMPLE_B; }
    var o = S.dt;
    $('#main').innerHTML =
      '<div class="head"><h1>Diff text</h1><div class="sub"><span>Paste, type, or drop two files. Nothing leaves your machine.</span></div><div class="tabs"></div></div>' +
      '<div class="body"><div class="stack">' +
      '<div class="dt-inputs">' + dtInput('a', 'Original', a) + dtInput('b', 'Changed', b) + '</div>' +
      '<div class="toolbar">' +
      '<div class="seg" id="dtModeSeg"><button data-v="split">Split</button><button data-v="unified">Unified</button></div>' +
      '<label class="check"><input type="checkbox" id="dtWs"' + (o.ws ? ' checked' : '') + '> Ignore whitespace</label>' +
      '<label class="check"><input type="checkbox" id="dtIc"' + (o.ic ? ' checked' : '') + '> Ignore case</label>' +
      '<label class="check">Context <select id="dtCtx" style="width:auto;padding:2px 6px">' + [0, 3, 10, 'all'].map(function (c) {
        return '<option value="' + c + '"' + (String(o.context) === String(c) ? ' selected' : '') + '>' + c + '</option>';
      }).join('') + '</select></label>' +
      '<span class="grow"></span>' +
      '<button class="btn sm ghost" data-act="dt-swap">Swap</button><button class="btn sm ghost" data-act="dt-clear">Clear</button>' +
      '<button class="btn sm" data-act="dt-copy">Copy patch</button><button class="btn sm" data-act="dt-download">Download .patch</button>' +
      '</div><div class="dt-stats" id="dtStats"></div><div id="dtOut"></div></div></div>';
    $$('#dtModeSeg button').forEach(function (btn) { btn.classList.toggle('on', btn.dataset.v === o.mode); });
    ['a', 'b'].forEach(function (k) {
      var ta = $('#dt-' + k), box = ta.parentNode;
      ta.oninput = function () { localStorage.setItem('podr.dt.' + k, ta.value); scheduleDt(); };
      box.ondragover = function (e) { e.preventDefault(); box.classList.add('drag'); };
      box.ondragleave = function () { box.classList.remove('drag'); };
      box.ondrop = function (e) {
        e.preventDefault(); box.classList.remove('drag');
        var f = e.dataTransfer.files[0]; if (f) readInto(f, k);
      };
      $('#file-' + k).onchange = function (e) { if (e.target.files[0]) readInto(e.target.files[0], k); };
    });
    $('#dtWs').onchange = function (e) { o.ws = e.target.checked; computeDt(); };
    $('#dtIc').onchange = function (e) { o.ic = e.target.checked; computeDt(); };
    $('#dtCtx').onchange = function (e) { o.context = e.target.value === 'all' ? 'all' : +e.target.value; computeDt(); };
    computeDt();
  }
  function dtInput(k, label, v) {
    return '<div class="dt-input"><div class="bar"><span id="name-' + k + '">' + label + '</span><label class="link">Open file…<input type="file" id="file-' + k + '" hidden></label></div>' +
      '<textarea id="dt-' + k + '" spellcheck="false" placeholder="' + label + ' text">' + esc(v || '') + '</textarea></div>';
  }
  function readInto(file, k) {
    if (file.size > 5 * 1024 * 1024) return toast('File is larger than 5 MB', true);
    file.text().then(function (t) {
      $('#dt-' + k).value = t; localStorage.setItem('podr.dt.' + k, t);
      $('#name-' + k).textContent = file.name; S.dt['name' + k] = file.name; computeDt();
    }, fail);
  }
  var dtTimer;
  function scheduleDt() { clearTimeout(dtTimer); dtTimer = setTimeout(computeDt, 160); }
  function computeDt() {
    var a = $('#dt-a').value, b = $('#dt-b').value, o = S.dt;
    var rows = D.diffLines(a, b, { ignoreWhitespace: o.ws, ignoreCase: o.ic });
    var st = D.stats(rows);
    S.dt.rows = rows;
    $('#dtStats').innerHTML = st.changed
      ? '<span class="stat-add">+' + st.additions + '</span><span class="stat-del">−' + st.deletions + '</span><span class="muted">' + st.unchanged + ' unchanged</span>' +
        '<span class="sim" title="similarity"><i style="width:' + Math.round(st.similarity * 100) + '%"></i></span><span class="muted">' + Math.round(st.similarity * 100) + '% similar</span>'
      : (a || b ? '<span class="muted">No differences' + (o.ws || o.ic ? ' (with current ignore options)' : '') + '</span>' : '');
    if (!st.changed) { $('#dtOut').innerHTML = ''; return; }
    var ctx = o.context === 'all' ? Infinity : o.context;
    var html = '';
    if (ctx === Infinity) html = renderRows(rows, o.mode, {});
    else D.toHunks(rows, ctx).forEach(function (h) { html += renderRows(h.rows, o.mode, { header: h.header }); });
    $('#dtOut').innerHTML = '<div class="file-block" style="margin:0"><table class="diff ' + o.mode + '">' + colgroup(o.mode) + html + '</table></div>';
  }
  function dtPatch() {
    return D.formatUnified(S.dt.rows || [], { oldName: 'a/' + (S.dt.namea || 'original.txt'), newName: 'b/' + (S.dt.nameb || 'changed.txt') });
  }

  // -------------------------------------------------------------- palette
  function commands() {
    var list = [
      { label: 'Diff text', hint: 'tool', run: function () { setView('difftext'); } },
      { label: 'New workspace', hint: 'N', run: newWorkspace },
      { label: 'Add repository', run: addRepo },
      { label: 'Toggle theme', run: toggleTheme },
      { label: 'Enable desktop notifications', run: function () { if (window.Notification) Notification.requestPermission(); } }
    ];
    var w = currentWs();
    if (w) {
      list.push({ label: 'Go to Agent', hint: '1', run: function () { setView(w.id, 'agent'); } });
      list.push({ label: 'Go to Changes', hint: '2', run: function () { setView(w.id, 'changes'); } });
      list.push({ label: 'Go to Checkpoints', hint: '3', run: function () { setView(w.id, 'checkpoints'); } });
      list.push({ label: 'Go to Notes', hint: '4', run: function () { setView(w.id, 'notes'); } });
      list.push({ label: 'Create checkpoint', run: function () { newCheckpoint(w); } });
      list.push({ label: 'Draft commit message', run: function () { setView(w.id, 'changes'); setTimeout(function () { act('commit'); }, 300); } });
    }
    S.data.workspaces.forEach(function (x) { list.push({ label: 'Open ' + x.name, hint: 'workspace', run: function () { setView(x.id, S.tab); } }); });
    return list;
  }
  var pal = { items: [], sel: 0 };
  function openPalette() {
    $('#palette').hidden = false; $('#paletteInput').value = ''; filterPalette(); $('#paletteInput').focus();
  }
  function closePalette() { $('#palette').hidden = true; }
  function fuzzy(q, s) {
    q = q.toLowerCase(); s = s.toLowerCase(); var i = 0;
    for (var j = 0; j < s.length && i < q.length; j++) if (s[j] === q[i]) i++;
    return i === q.length;
  }
  function filterPalette() {
    var q = $('#paletteInput').value.trim();
    pal.items = commands().filter(function (c) { return !q || fuzzy(q, c.label); });
    pal.sel = 0; paintPalette();
  }
  function paintPalette() {
    $('#paletteList').innerHTML = pal.items.map(function (c, i) {
      return '<li class="' + (i === pal.sel ? 'on' : '') + '" data-i="' + i + '"><span>' + esc(c.label) + '</span><span class="hint">' + esc(c.hint || '') + '</span></li>';
    }).join('') || '<li>No matches</li>';
  }

  // -------------------------------------------------------------- actions
  function addRepo() {
    if (!api.demo) {
      // The app shows a native Windows folder picker.
      return api.call('POST', '/api/pick-folder').then(function (r) {
        if (!r.path) return;
        return api.call('POST', '/api/repos', { path: r.path }).then(function (repo) { toast('Added ' + repo.name); return refresh().then(newWorkspace); });
      }).catch(fail);
    }
    ask('Add repository', [{ name: 'path', label: 'Path to a local git repository', placeholder: api.demo ? '~/code/my-app' : 'C:\\code\\my-app or ~/code/my-app' }], 'Add').then(function (r) {
      if (!r || !r.path.trim()) return;
      api.call('POST', '/api/repos', { path: r.path.trim() }).then(function (repo) { toast('Added ' + repo.name); newWorkspace(); }, fail);
    });
  }
  function newWorkspace() {
    if (!S.data.repos.length) return addRepo();
    ask('New workspace', [
      { name: 'repoId', label: 'Repository', type: 'select', value: S.data.repos[0].id, options: S.data.repos.map(function (r) { return { value: r.id, label: r.name }; }) },
      { name: 'name', label: 'Task name (becomes the branch podr/<name>)', placeholder: 'fix-login-redirect' },
      { name: 'base', label: 'Base branch or ref', value: S.data.repos[0].defaultBase || 'main' }
    ], 'Create').then(function (r) {
      if (!r) return;
      api.call('POST', '/api/workspaces', { repoId: r.repoId, name: r.name.trim() || 'task', base: r.base.trim() }).then(function (w) {
        toast('Workspace ready'); setView(w.id, 'agent');
      }, fail);
    });
  }
  function newCheckpoint(w) {
    ask('Create checkpoint', [{ name: 'label', label: 'Label', placeholder: 'working login flow' }], 'Create').then(function (r) {
      if (!r) return;
      api.call('POST', '/api/workspaces/' + w.id + '/checkpoints', { label: r.label || 'checkpoint' }).then(function () { toast('Checkpoint saved'); refresh(); }, fail);
    });
  }
  function toggleTheme() {
    var cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    var next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next; localStorage.setItem('podr.theme', next);
  }
  function refresh() { return api.call('GET', '/api/state').then(function (d) { onEvent('state', d); renderMain(); }); }

  function act(name, el) {
    var w = currentWs(), id = el && el.dataset.id;
    switch (name) {
      case 'add-repo': return addRepo();
      case 'new-ws': return newWorkspace();
      case 'run': return runAgent(w, false);
      case 'queue': return runAgent(w, true);
      case 'stop': return api.call('POST', '/api/agents/' + id + '/stop').catch(fail);
      case 'dismiss': return api.call('DELETE', '/api/agents/' + id).catch(fail);
      case 'dequeue': return api.call('DELETE', '/api/workspaces/' + w.id + '/queue/' + id).catch(fail);
      case 'send': {
        var inp = $('[data-input="' + id + '"]');
        return api.call('POST', '/api/agents/' + id + '/input', { text: inp.value }).then(function () { inp.value = ''; }, fail);
      }
      case 'open-folder': return api.call('POST', '/api/workspaces/' + w.id + '/open', { target: 'explorer' }).catch(fail);
      case 'open-terminal': return api.call('POST', '/api/workspaces/' + w.id + '/open', { target: 'terminal' }).catch(fail);
      case 'pin': return api.call('PATCH', '/api/workspaces/' + w.id, { pinned: !w.pinned }).then(refresh, fail);
      case 'delete-ws':
        return confirmAsk('Delete “' + w.name + '”? Its worktree folder is removed; the branch ' + w.branch + ' is kept.', 'Delete').then(function (ok) {
          if (ok) api.call('DELETE', '/api/workspaces/' + w.id).then(function () { setView('difftext'); }, fail);
        });
      case 'export-patch': return download(w.name + '.patch', S.diff.patch || '');
      case 'commit': {
        var d = C.draft(S.diff.files);
        if (!S.diff.files.length) return toast('Nothing to commit', true);
        return ask('Commit all changes in ' + w.name, [{ name: 'message', label: 'Message (drafted from the diff — edit freely)', type: 'textarea', value: d.message }], 'Commit').then(function (r) {
          if (!r || !r.message.trim()) return;
          api.call('POST', '/api/workspaces/' + w.id + '/commit', { message: r.message }).then(function (x) { toast('Committed ' + String(x.sha).slice(0, 7)); loadDiff(); }, fail);
        });
      }
      case 'send-review': {
        var text = buildReview(w);
        return ask('Send review to agent', [{ name: 'prompt', label: 'Prompt (runs a new agent pass; queued if one is running)', type: 'textarea', value: text }], 'Send').then(function (r) {
          if (!r) return;
          runAgent(w, false, r.prompt).then(function () {
            return api.call('DELETE', '/api/workspaces/' + w.id + '/comments');
          }).then(function () { w.comments = []; setView(w.id, 'agent'); });
        });
      }
      case 'save-comment': return saveComment();
      case 'del-comment':
        return api.call('DELETE', '/api/workspaces/' + w.id + '/comments/' + id).then(function () {
          w.comments = w.comments.filter(function (c) { return c.id !== id; }); paintDiff();
        }, fail);
      case 'new-cp': return newCheckpoint(w);
      case 'cp-diff':
        return api.call('GET', '/api/workspaces/' + w.id + '/checkpoints/' + id + '/diff').then(function (r) {
          var files = D.parsePatch(r.patch);
          $('#cpDiff').innerHTML = '<div class="section-title" style="margin:10px 0 0">Checkpoint → now</div>' +
            (files.length ? files.map(function (f) { return renderFileBlock(f, null); }).join('').replace(/file-block/g, 'file-block" style="margin:12px 0') : '<p class="muted">No differences since this checkpoint.</p>');
        }, fail);
      case 'cp-restore':
        return confirmAsk('Restore this checkpoint? Current changes are checkpointed first, so you can undo.', 'Restore').then(function (ok) {
          if (ok) api.call('POST', '/api/workspaces/' + w.id + '/checkpoints/' + id + '/restore').then(function () { toast('Restored'); refresh(); }, fail);
        });
      case 'cp-del': return api.call('DELETE', '/api/workspaces/' + w.id + '/checkpoints/' + id).then(refresh, fail);
      case 'notes-prompt': return runAgent(w, false, $('#notesInput').value).then(function () { setView(w.id, 'agent'); });
      case 'rerun': return runAgent(w, false, w.history[+el.dataset.i].prompt);
      case 'dt-swap': {
        var a = $('#dt-a').value; $('#dt-a').value = $('#dt-b').value; $('#dt-b').value = a;
        localStorage.setItem('podr.dt.a', $('#dt-a').value); localStorage.setItem('podr.dt.b', $('#dt-b').value);
        var na = S.dt.namea; S.dt.namea = S.dt.nameb; S.dt.nameb = na;
        $('#name-a').textContent = S.dt.namea || 'Original'; $('#name-b').textContent = S.dt.nameb || 'Changed';
        return computeDt();
      }
      case 'dt-clear':
        $('#dt-a').value = ''; $('#dt-b').value = ''; localStorage.setItem('podr.dt.a', ''); localStorage.setItem('podr.dt.b', '');
        S.dt.namea = S.dt.nameb = null; $('#name-a').textContent = 'Original'; $('#name-b').textContent = 'Changed';
        return computeDt();
      case 'dt-copy': return S.dt.rows && D.stats(S.dt.rows).changed ? copy(dtPatch()) : toast('No differences to copy', true);
      case 'dt-download': return S.dt.rows && D.stats(S.dt.rows).changed ? download('diff.patch', dtPatch()) : toast('No differences to export', true);
    }
  }

  function saveComment() {
    var w = currentWs(), cm = S.diff.commenting, inp = $('#commentInput');
    if (!cm || !inp || !inp.value.trim()) { S.diff.commenting = null; return paintDiff(); }
    api.call('POST', '/api/workspaces/' + w.id + '/comments', { file: cm.file, line: cm.line, side: cm.side, code: cm.code, text: inp.value.trim() }).then(function (c) {
      w.comments = (w.comments || []).concat([c]); S.diff.commenting = null; paintDiff();
    }, fail);
  }

  // --------------------------------------------------------------- events
  document.addEventListener('click', function (e) {
    var t = e.target;
    var el;
    if ((el = t.closest('[data-ws]'))) return setView(el.dataset.ws, S.tab);
    if ((el = t.closest('[data-view]'))) return setView(el.dataset.view);
    if ((el = t.closest('[data-tab]'))) { S.tab = el.dataset.tab; return renderMain(); }
    if ((el = t.closest('[data-act]'))) { e.preventDefault(); return act(el.dataset.act, el); }
    if ((el = t.closest('#againstSeg button'))) { S.diff.against = el.dataset.v; renderChangesShell(currentWs(), $('#tabBody')); return loadDiff(); }
    if ((el = t.closest('#modeSeg button'))) { S.diff.mode = el.dataset.v; localStorage.setItem('podr.diffMode', el.dataset.v); $$('#modeSeg button').forEach(function (b) { b.classList.toggle('on', b === el); }); return paintDiff(); }
    if ((el = t.closest('#dtModeSeg button'))) { S.dt.mode = el.dataset.v; localStorage.setItem('podr.dtMode', el.dataset.v); $$('#dtModeSeg button').forEach(function (b) { b.classList.toggle('on', b === el); }); return computeDt(); }
    if ((el = t.closest('.file-item'))) { S.diff.file = S.diff.file === el.dataset.file ? null : el.dataset.file; return paintDiff(); }
    if ((el = t.closest('td.ln[data-line]'))) {
      S.diff.commenting = { file: el.dataset.file, line: +el.dataset.line, side: el.dataset.side, code: el.dataset.code };
      paintDiff(); var ci = $('#commentInput'); if (ci) ci.focus(); return;
    }
    if ((el = t.closest('#paletteList li[data-i]'))) { var c = pal.items[+el.dataset.i]; closePalette(); if (c) c.run(); return; }
    if (t.id === 'palette') closePalette();
  });
  document.addEventListener('change', function (e) {
    if (e.target.id === 'wrapCheck') { S.diff.wrap = e.target.checked; paintDiff(); }
  });
  document.addEventListener('keydown', function (e) {
    var inField = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName);
    if (e.ctrlKey && e.key.toLowerCase() === 'k') { e.preventDefault(); return $('#palette').hidden ? openPalette() : closePalette(); }
    if (!$('#palette').hidden) {
      if (e.key === 'Escape') return closePalette();
      if (e.key === 'ArrowDown') { e.preventDefault(); pal.sel = Math.min(pal.items.length - 1, pal.sel + 1); return paintPalette(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); pal.sel = Math.max(0, pal.sel - 1); return paintPalette(); }
      if (e.key === 'Enter') { e.preventDefault(); var c = pal.items[pal.sel]; closePalette(); if (c) c.run(); }
      return;
    }
    if (e.target.id === 'commentInput') {
      if (e.key === 'Enter') { e.preventDefault(); return saveComment(); }
      if (e.key === 'Escape') { S.diff.commenting = null; return paintDiff(); }
    }
    if (e.target.dataset && e.target.dataset.input && e.key === 'Enter') { e.preventDefault(); return act('send', { dataset: { id: e.target.dataset.input } }); }
    if (inField || e.ctrlKey || e.altKey) return;
    var w = currentWs();
    if (e.key === 'n') { e.preventDefault(); newWorkspace(); }
    else if (e.key === 'd') setView('difftext');
    else if (w && '12345'.indexOf(e.key) >= 0) { S.tab = ['agent', 'changes', 'checkpoints', 'notes', 'history'][+e.key - 1]; renderMain(); }
    else if (e.key === 'j' || e.key === 'k') {
      var ids = $$('.ws-item').map(function (b) { return b.dataset.ws; });
      if (!ids.length) return;
      var i = ids.indexOf(S.view); i = e.key === 'j' ? Math.min(ids.length - 1, i + 1) : Math.max(0, i - 1);
      setView(ids[i < 0 ? 0 : i], S.tab);
    }
  });
  $('#paletteInput').addEventListener('input', filterPalette);
  $('#newWsBtn').onclick = newWorkspace;
  $('#addRepoBtn').onclick = addRepo;
  $('#paletteBtn').onclick = openPalette;
  $('#themeBtn').onclick = toggleTheme;

  // tick durations of running agents once a second
  setInterval(function () {
    $$('[data-started]').forEach(function (el) { el.textContent = dur(Date.now() - +el.dataset.started); });
  }, 1000);

  api.init().then(function () {
    return api.call('GET', '/api/state');
  }).then(function (d) {
    S.data = d;
    if (S.view !== 'difftext' && !currentWs()) S.view = api.demo ? 'ws_login' : 'difftext';
    // Demo deep links (used by the website): ?demo&view=<workspace id|difftext>&tab=<tab>
    var qs = new URLSearchParams(location.search);
    if (api.demo && qs.get('view')) {
      S.view = qs.get('view') === 'difftext' || S.data.workspaces.some(function (x) { return x.id === qs.get('view'); }) ? qs.get('view') : S.view;
      if (/^(agent|changes|checkpoints|notes|history)$/.test(qs.get('tab') || '')) S.tab = qs.get('tab');
    }
    renderSidebar(); renderMain();
  }).catch(fail);
})();
