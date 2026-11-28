/*
 * In-browser demo backend. Used when the page is opened without the podr
 * server (e.g. on the website or straight from disk). Implements the same
 * routes as Server.cs against in-memory data, and simulates
 * agent output so the whole UI can be tried without installing anything.
 */
(function () {
  'use strict';

  var PATCH_LOGIN = [
    'diff --git a/src/auth/session.ts b/src/auth/session.ts',
    'index 3b1c2d0..9f8e7a1 100644',
    '--- a/src/auth/session.ts',
    '+++ b/src/auth/session.ts',
    '@@ -12,14 +12,19 @@ export interface Session {',
    '   expiresAt: number;',
    ' }',
    ' ',
    '-export function redirectAfterLogin(session: Session, next?: string) {',
    '-  if (next) {',
    '-    return next;',
    '+const SAFE_PATH = /^\\/(?!\\/)[\\w\\-./?=&%]*$/;',
    '+',
    '+export function redirectAfterLogin(session: Session, next?: string): string {',
    '+  // Only allow same-origin relative paths to avoid open redirects.',
    '+  if (next && SAFE_PATH.test(next)) {',
    '+    return next;',
    '   }',
    '-  return session.user.isAdmin ? "/admin" : "/home";',
    '+  return session.user.isAdmin ? "/admin" : "/dashboard";',
    ' }',
    ' ',
    ' export function isExpired(session: Session, now = Date.now()) {',
    '-  return session.expiresAt < now;',
    '+  return session.expiresAt <= now;',
    ' }',
    'diff --git a/src/auth/session.test.ts b/src/auth/session.test.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/src/auth/session.test.ts',
    '@@ -0,0 +1,16 @@',
    '+import { describe, it, expect } from "vitest";',
    '+import { redirectAfterLogin } from "./session";',
    '+',
    '+const user = { user: { isAdmin: false }, expiresAt: 0 } as any;',
    '+',
    '+describe("redirectAfterLogin", () => {',
    '+  it("keeps safe relative paths", () => {',
    '+    expect(redirectAfterLogin(user, "/settings?tab=2")).toBe("/settings?tab=2");',
    '+  });',
    '+',
    '+  it("rejects absolute and protocol-relative urls", () => {',
    '+    expect(redirectAfterLogin(user, "https://evil.example")).toBe("/dashboard");',
    '+    expect(redirectAfterLogin(user, "//evil.example")).toBe("/dashboard");',
    '+  });',
    '+});',
    '+',
    'diff --git a/README.md b/README.md',
    'index 1111111..2222222 100644',
    '--- a/README.md',
    '+++ b/README.md',
    '@@ -40,7 +40,7 @@ ## Auth',
    ' ',
    '-After login users land on `/home`.',
    '+After login users land on `/dashboard`, or on the `next` path if it is a safe relative URL.',
    ' ',
    ' ## Deploy',
    ''
  ].join('\n');

  var PATCH_DARK = [
    'diff --git a/src/styles/theme.css b/src/styles/theme.css',
    'index aaaaaaa..bbbbbbb 100644',
    '--- a/src/styles/theme.css',
    '+++ b/src/styles/theme.css',
    '@@ -1,6 +1,14 @@',
    ' :root {',
    '   --bg: #ffffff;',
    '   --fg: #111111;',
    '-  --muted: #888;',
    '+  --muted: #6b6b6b;',
    ' }',
    '+',
    '+@media (prefers-color-scheme: dark) {',
    '+  :root {',
    '+    --bg: #0d0d0d;',
    '+    --fg: #f2f2f2;',
    '+    --muted: #9a9a9a;',
    '+  }',
    '+}',
    ''
  ].join('\n');

  var AGENT_SCRIPT = [
    '› Reading src/styles/theme.css',
    '› Reading src/components/Header.tsx',
    '  Plan:',
    '   1. add a prefers-color-scheme block to theme.css',
    '   2. raise --muted contrast to pass WCAG AA',
    '   3. add a manual toggle in Header',
    '› Editing src/styles/theme.css (+9 −1)',
    '› Running: npm test -- theme',
    '  ✓ theme tokens resolve (12 ms)',
    '  ✓ contrast ratio ≥ 4.5 (3 ms)',
    '› Editing src/components/Header.tsx',
    '  Waiting on the toggle design — continuing with system preference only.',
    '✔ Done. 1 file changed. Review the diff in the Changes tab.'
  ];

  function now() { return Date.now(); }
  var seq = 0;
  function id(p) { return p + '_demo' + (++seq); }

  function create(emit) {
    var repo = { id: 'repo_demo', path: '~/code/acme-web', name: 'acme-web', defaultBase: 'main' };
    var ws1 = {
      id: 'ws_login', repoId: repo.id, name: 'fix-login-redirect', dir: '~/code/.podr-worktrees/acme-web/fix-login-redirect',
      branch: 'podr/fix-login-redirect', base: 'main', createdAt: now() - 3600e3, notes: 'Agent should also add a test for protocol-relative URLs.',
      comments: [], checkpoints: [{ id: 'cp_1', label: 'before: fix open redirect in login', sha: '4e1d9a7c', createdAt: now() - 3000e3 }],
      usage: { runs: 3, ms: 412000, bytesOut: 48211 }, history: [
        { command: 'claude -p', label: '', prompt: 'Fix the open redirect in redirectAfterLogin and add tests', status: 'done', exitCode: 0, startedAt: now() - 3000e3, endedAt: now() - 2800e3 },
        { command: 'claude -p', label: '', prompt: 'Rename /home to /dashboard everywhere', status: 'done', exitCode: 0, startedAt: now() - 2500e3, endedAt: now() - 2390e3 }
      ], patch: PATCH_LOGIN, basePatch: PATCH_LOGIN
    };
    var ws2 = {
      id: 'ws_dark', repoId: repo.id, name: 'add-dark-mode', dir: '~/code/.podr-worktrees/acme-web/add-dark-mode',
      branch: 'podr/add-dark-mode', base: 'main', createdAt: now() - 600e3, notes: '', comments: [], checkpoints: [],
      usage: { runs: 0, ms: 0, bytesOut: 0 }, history: [], patch: '', basePatch: '', pending: PATCH_DARK
    };
    var state = {
      repos: [repo], workspaces: [ws1, ws2], agents: [], queues: {}, outputs: {}, timers: {},
      presets: [
        { id: 'claude', label: 'Claude Code', command: 'claude -p' },
        { id: 'codex', label: 'Codex', command: 'codex exec -' },
        { id: 'gemini', label: 'Gemini CLI', command: 'gemini -p {prompt}' },
        { id: 'shell', label: 'Shell', command: 'powershell -NoLogo -Command -' }
      ]
    };

    function snapshot() {
      return JSON.parse(JSON.stringify({
        repos: state.repos,
        workspaces: state.workspaces.map(function (w) {
          var c = Object.assign({}, w); delete c.patch; delete c.basePatch; delete c.pending;
          c.queue = state.queues[w.id] || []; c.running = running(w.id); return c;
        }),
        agents: state.agents, presets: state.presets
      }));
    }
    function running(wid) { return state.agents.some(function (a) { return a.workspaceId === wid && a.status === 'running'; }); }
    function ws(wid) { var w = state.workspaces.find(function (x) { return x.id === wid; }); if (!w) throw err(404, 'workspace not found'); return w; }
    function err(s, m) { var e = new Error(m); e.status = s; return e; }
    function changed() { setTimeout(function () { emit('state', snapshot()); }, 0); }

    function startAgent(w, job) {
      var a = { id: id('agent'), workspaceId: w.id, command: job.command, label: job.label || '', prompt: job.prompt || '',
        status: 'running', pid: 4000 + seq, startedAt: now(), endedAt: null, exitCode: null, bytesOut: 0 };
      state.agents.push(a); state.outputs[a.id] = '';
      var lines = AGENT_SCRIPT.slice();
      if (job.prompt) lines.unshift('$ ' + job.command + '  ‹ ' + job.prompt.split('\n')[0].slice(0, 80));
      var i = 0;
      function tick() {
        if (a.status !== 'running') return;
        if (i < lines.length) {
          var chunk = lines[i++] + '\n';
          state.outputs[a.id] += chunk; a.bytesOut += chunk.length;
          emit('output', { agentId: a.id, chunk: chunk });
          state.timers[a.id] = setTimeout(tick, 350 + Math.random() * 500);
        } else finish(a, 0);
      }
      state.timers[a.id] = setTimeout(tick, 300);
      changed();
      return a;
    }

    function finish(a, code, stopped) {
      a.status = stopped ? 'stopped' : code === 0 ? 'done' : 'failed';
      a.exitCode = code; a.endedAt = now();
      var w = state.workspaces.find(function (x) { return x.id === a.workspaceId; });
      if (w) {
        if (!stopped && w.pending) { w.patch = w.pending; w.basePatch = w.pending; w.pending = ''; }
        w.usage.runs++; w.usage.ms += a.endedAt - a.startedAt; w.usage.bytesOut += a.bytesOut;
        w.history.unshift({ command: a.command, label: a.label, prompt: a.prompt, status: a.status, exitCode: code, startedAt: a.startedAt, endedAt: a.endedAt });
        var q = state.queues[w.id] || [];
        var next = q.shift();
        if (next) setTimeout(function () { startAgent(w, next); }, 400);
      }
      emit('exit', Object.assign({}, a));
      changed();
    }

    function checkpoint(w, label) {
      var c = { id: id('cp'), label: String(label).slice(0, 120), sha: Math.random().toString(16).slice(2, 10), createdAt: now(), patch: w.patch };
      w.checkpoints.unshift(c); return c;
    }

    var routes = [
      ['GET', /^\/api\/health$/, function () { return { ok: true, name: 'podr', version: 'demo' }; }],
      ['GET', /^\/api\/state$/, function () { return snapshot(); }],
      ['POST', /^\/api\/repos$/, function (m, b) {
        var r = { id: id('repo'), path: b.path, name: String(b.path).split(/[\\/]/).filter(Boolean).pop() || 'repo', defaultBase: 'main' };
        state.repos.push(r); changed(); return r;
      }],
      ['POST', /^\/api\/workspaces$/, function (m, b) {
        var slug = String(b.name || 'task').toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
        var r = state.repos.find(function (x) { return x.id === b.repoId; }) || repo;
        var w = { id: id('ws'), repoId: r.id, name: b.name || 'task', dir: '~/code/.podr-worktrees/' + r.name + '/' + slug, branch: 'podr/' + slug,
          base: b.base || 'main', createdAt: now(), notes: '', comments: [], checkpoints: [], usage: { runs: 0, ms: 0, bytesOut: 0 }, history: [],
          patch: '', basePatch: '', pending: PATCH_DARK.replace(/theme\.css/g, slug + '.css') };
        state.workspaces.push(w); changed(); return w;
      }],
      ['DELETE', /^\/api\/workspaces\/([\w-]+)$/, function (m) {
        state.workspaces = state.workspaces.filter(function (x) { return x.id !== m[1]; }); changed(); return { ok: true };
      }],
      ['PATCH', /^\/api\/workspaces\/([\w-]+)$/, function (m, b) {
        var w = ws(m[1]); ['name', 'notes', 'color', 'pinned'].forEach(function (k) { if (b[k] !== undefined) w[k] = b[k]; }); return w;
      }],
      ['GET', /^\/api\/workspaces\/([\w-]+)\/status$/, function (m) {
        ws(m[1]);
        return { branchLine: 'podr/… ahead 2', ahead: 2, behind: 0, changed: 3, log: [
          { sha: 'a', short: '9f8e7a1', author: 'you', when: '20 minutes ago', subject: 'fix(auth): block open redirects' },
          { sha: 'b', short: '3b1c2d0', author: 'you', when: '2 days ago', subject: 'chore: bump deps' }] };
      }],
      ['GET', /^\/api\/workspaces\/([\w-]+)\/diff$/, function (m, b, url) {
        var w = ws(m[1]); var against = url.searchParams.get('against') === 'base' ? 'base' : 'HEAD';
        return { patch: against === 'base' ? w.basePatch : w.patch, against: against };
      }],
      ['POST', /^\/api\/workspaces\/([\w-]+)\/commit$/, function (m, b) {
        var w = ws(m[1]); if (!b.message) throw err(400, 'message is required');
        w.patch = ''; return { sha: Math.random().toString(16).slice(2, 42) };
      }],
      ['POST', /^\/api\/workspaces\/([\w-]+)\/checkpoints$/, function (m, b) { return checkpoint(ws(m[1]), b.label || 'checkpoint'); }],
      ['GET', /^\/api\/workspaces\/([\w-]+)\/checkpoints\/([\w-]+)\/diff$/, function (m) {
        var w = ws(m[1]); var c = w.checkpoints.find(function (x) { return x.id === m[2]; });
        if (!c) throw err(404, 'checkpoint not found');
        return { patch: c.patch === undefined ? w.patch : (c.patch === w.patch ? '' : w.patch) };
      }],
      ['POST', /^\/api\/workspaces\/([\w-]+)\/checkpoints\/([\w-]+)\/restore$/, function (m) {
        var w = ws(m[1]); var c = w.checkpoints.find(function (x) { return x.id === m[2]; });
        if (!c) throw err(404, 'checkpoint not found');
        var safety = checkpoint(w, 'before restore of "' + c.label + '"');
        if (c.patch !== undefined) w.patch = c.patch;
        return { ok: true, safety: safety };
      }],
      ['DELETE', /^\/api\/workspaces\/([\w-]+)\/checkpoints\/([\w-]+)$/, function (m) {
        var w = ws(m[1]); w.checkpoints = w.checkpoints.filter(function (x) { return x.id !== m[2]; }); return { ok: true };
      }],
      ['POST', /^\/api\/workspaces\/([\w-]+)\/comments$/, function (m, b) {
        var w = ws(m[1]); var c = { id: id('c'), file: b.file, line: b.line, side: b.side, code: b.code || '', text: b.text, createdAt: now() };
        w.comments.push(c); return c;
      }],
      ['DELETE', /^\/api\/workspaces\/([\w-]+)\/comments(?:\/([\w-]+))?$/, function (m) {
        var w = ws(m[1]); w.comments = m[2] ? w.comments.filter(function (c) { return c.id !== m[2]; }) : []; return { ok: true };
      }],
      ['POST', /^\/api\/workspaces\/([\w-]+)\/run$/, function (m, b) {
        var w = ws(m[1]);
        if (b.checkpoint !== false) checkpoint(w, 'before: ' + String(b.label || b.prompt || b.command || 'run').slice(0, 60));
        if (b.queue && running(w.id)) {
          (state.queues[w.id] = state.queues[w.id] || []).push({ id: id('job'), command: b.command, prompt: b.prompt || '', label: b.label || '' });
          changed(); return { queue: state.queues[w.id] };
        }
        return startAgent(w, b);
      }],
      ['DELETE', /^\/api\/workspaces\/([\w-]+)\/queue\/([\w-]+)$/, function (m) {
        state.queues[m[1]] = (state.queues[m[1]] || []).filter(function (j) { return j.id !== m[2]; }); changed(); return { ok: true };
      }],
      ['GET', /^\/api\/agents\/([\w-]+)\/output$/, function (m) { return { output: state.outputs[m[1]] || '' }; }],
      ['POST', /^\/api\/agents\/([\w-]+)\/input$/, function (m, b) {
        var chunk = '› ' + b.text + '\n  (demo) noted.\n'; state.outputs[m[1]] = (state.outputs[m[1]] || '') + chunk;
        emit('output', { agentId: m[1], chunk: chunk }); return { ok: true };
      }],
      ['POST', /^\/api\/agents\/([\w-]+)\/stop$/, function (m) {
        var a = state.agents.find(function (x) { return x.id === m[1]; });
        if (a && a.status === 'running') { clearTimeout(state.timers[a.id]); finish(a, null, true); }
        return { ok: true };
      }],
      ['DELETE', /^\/api\/agents\/([\w-]+)$/, function (m) {
        state.agents = state.agents.filter(function (x) { return x.id !== m[1]; }); changed(); return { ok: true };
      }],
      ['PUT', /^\/api\/presets$/, function (m, b) { state.presets = b.presets; return state.presets; }]
    ];

    return {
      call: function (method, path, body) {
        return new Promise(function (resolve, reject) {
          setTimeout(function () {
            try {
              var url = new URL(path, 'http://demo');
              var r = routes.find(function (x) { return x[0] === method && x[1].test(url.pathname); });
              if (!r) throw err(404, 'no such route');
              resolve(JSON.parse(JSON.stringify(r[2](url.pathname.match(r[1]), body || {}, url))));
              changed();
            } catch (e) { reject(e); }
          }, 60);
        });
      }
    };
  }

  window.PodDemo = { create: create };
})();
