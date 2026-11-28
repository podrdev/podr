# Changelog

## 0.2.0 (2026-11-28)

podr is now a native Windows app.

- Rewritten in C#. No Node needed. Builds with the compiler that ships with Windows.
- Opens in its own window with a tray icon. Only one copy runs at a time; starting podr
  again opens another window on the running copy.
- One-line install: `irm https://podr.dev/install | iex`. Adds podr to the Start menu
  and to PATH. `irm https://podr.dev/uninstall | iex` removes it.
- Native folder picker for adding a repository.
- "Open folder" and "Terminal" buttons on every workspace.
- Closing the window quits podr, unless agents are still running.
- Fixed: a queued prompt could start while another run was still going in the same
  workspace.
- `{prompt}` can't inject commands, and stopping podr stops every agent it started.
- `podr selftest` replaces the old test suite.

## 0.1.0 (2026-11-27)

First version (Node.js). Worktrees per task, live agent output, line comments and Send
review, checkpoints, run queue, commit drafts, Diff text, `podr diff`.
