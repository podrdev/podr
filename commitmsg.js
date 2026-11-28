/*
 * Offline commit-message drafter. Works from parsed patch files
 * (see PodDiff.parsePatch). No network, no model — just heuristics that
 * produce a Conventional Commits style subject and a file summary body.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PodCommit = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function kindOf(path) {
    var p = path.toLowerCase();
    if (/(^|\/)(test|tests|__tests__|spec)\//.test(p) || /\.(test|spec)\.[a-z]+$/.test(p)) return 'test';
    if (/\.(md|mdx|txt|rst)$/.test(p) || /(^|\/)docs?\//.test(p)) return 'docs';
    if (/(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|cargo\.toml|go\.mod|requirements\.txt)$/.test(p)) return 'build';
    if (/(^|\/)\.github\//.test(p) || /\.ya?ml$/.test(p) && /ci|workflow/.test(p)) return 'ci';
    if (/\.(css|scss|less)$/.test(p)) return 'style';
    return 'code';
  }

  function commonScope(paths) {
    var parts = paths.map(function (p) { return p.split('/'); });
    if (!parts.length) return '';
    var scope = [];
    for (var i = 0; i < parts[0].length - 1; i++) {
      var seg = parts[0][i];
      if (parts.every(function (pp) { return pp.length - 1 > i && pp[i] === seg; })) scope.push(seg); else break;
    }
    var s = scope.filter(function (x) { return !/^(src|lib|app|packages)$/.test(x); });
    return s.length ? s[s.length - 1] : '';
  }

  function baseName(p) { return p.split('/').pop(); }

  function draft(files) {
    files = (files || []).filter(function (f) { return f && f.path; });
    if (!files.length) return { subject: 'chore: no changes', body: '' };

    var kinds = {}, add = 0, del = 0;
    files.forEach(function (f) {
      var k = kindOf(f.path); kinds[k] = (kinds[k] || 0) + 1;
      add += f.additions || 0; del += f.deletions || 0;
    });
    var kindList = Object.keys(kinds);
    var type;
    if (kindList.length === 1 && kindList[0] !== 'code') type = kindList[0] === 'style' ? 'style' : kindList[0];
    else if (files.every(function (f) { return f.status === 'added'; })) type = 'feat';
    else if (del > add * 2 && add < 20) type = 'refactor';
    else if (add + del < 12) type = 'fix';
    else type = 'feat';

    var verb;
    if (files.every(function (f) { return f.status === 'added'; })) verb = 'add';
    else if (files.every(function (f) { return f.status === 'deleted'; })) verb = 'remove';
    else if (files.every(function (f) { return f.status === 'renamed'; })) verb = 'rename';
    else verb = 'update';

    var what;
    if (files.length === 1) what = baseName(files[0].path);
    else if (files.length <= 3) what = files.map(function (f) { return baseName(f.path); }).join(', ');
    else what = files.length + ' files';

    var scope = commonScope(files.map(function (f) { return f.path; }));
    var subject = type + (scope ? '(' + scope + ')' : '') + ': ' + verb + ' ' + what;
    if (subject.length > 72) subject = subject.slice(0, 69) + '...';

    var body = files.map(function (f) {
      var tag = { added: 'A', deleted: 'D', renamed: 'R', modified: 'M' }[f.status] || 'M';
      return '- ' + tag + ' ' + f.path + ' (+' + (f.additions || 0) + ' -' + (f.deletions || 0) + ')';
    }).join('\n');

    return { subject: subject, body: body, message: subject + '\n\n' + body };
  }

  return { draft: draft, kindOf: kindOf };
});
