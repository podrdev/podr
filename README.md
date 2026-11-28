<p align="center">
  <img src="assets/logo/icon.svg" width="80" height="80" alt="podr">
</p>

# podr

Run a few AI coding agents at once on Windows, and read what each one changed.

podr gives every task its own git worktree and branch, runs Claude Code, Codex, Gemini CLI
or any other command-line agent in it, and shows the result as a diff you can comment on
line by line. Your comments go back to the agent as the next prompt.

Website: https://podr.dev
<img width="1200" height="630" alt="image" src="https://github.com/user-attachments/assets/eadafd4f-6e94-49c4-9947-1e168dd5ea06" />


## Install

Open PowerShell and run:

```powershell
irm https://podr.dev/install | iex
```

From the old Command Prompt (cmd.exe):

```
powershell -c "irm https://podr.dev/install | iex"
```

Then start **podr** from the Start menu, or type `podr` in a terminal.

You need Windows 10 or 11 and [Git for Windows](https://git-scm.com/download/win)
(`winget install Git.Git`). Nothing else: no Node, no .NET download, no admin rights.

To remove it: `irm https://podr.dev/uninstall | iex`

### What the installer does

It downloads this repository, builds it with the C# compiler that is part of Windows
(.NET Framework 4.x), and copies two files to `%LOCALAPPDATA%\Programs\podr`:

- `podrw.exe` is the app. It opens the podr window and puts an icon in the system tray.
- `podr.exe` is the terminal command (`podr`, `podr diff`, `podr version`).

It also adds that folder to your user PATH and a shortcut to the Start menu.

## Features

- **One worktree per task.** Each workspace is a new branch `podr/<name>` in its own
  folder next to your repository. Agents can't edit the same files at the same time, and
  your main checkout stays clean.
- **Any CLI agent.** Claude Code, Codex and Gemini CLI are preset. Any other command
  works. The prompt is sent on stdin, or put where you write `{prompt}`.
- **Live output.** Agent output streams into the window as it runs.
- **Line comments and Send review.** Click a line number in the diff to leave a comment.
  Send review turns all comments into one prompt and runs the agent again.
- **Checkpoints.** A snapshot is saved before every run and before every restore. Compare
  any checkpoint with the current files, or restore it.
- **Run queue.** Queue several prompts for a workspace. They run one after another.
- **Commit drafts.** A first commit message written from the diff, locally.
- **Diff text.** Compare two files or two pasted texts. Split or unified view, word-level
  highlights, ignore whitespace or case, export a `.patch`.
- **Windows integration.** A native folder picker for adding repositories, "Open folder"
  and "Terminal" buttons for each workspace, a tray icon, and one running copy at a time.
- **`podr diff`.** The same diff in the terminal.

## Using it

1. Click **Add repository** and pick the folder of a git repository.
2. Create a workspace. Give the task a short name.
3. Pick an agent, write the prompt, click **Run agent**.
4. Open **Changes** to read the diff. Comment, send the review, or commit.

Closing the window quits podr. If agents are still running, podr stays in the tray until
they finish or you choose **Quit podr** from the tray icon.

### Agents

Agents run through `cmd.exe` in the workspace folder with no console window. Use the
non-interactive mode of your agent:

| Agent | Command | How the prompt is passed |
|---|---|---|
| Claude Code | `claude -p` | stdin |
| Codex | `codex exec -` | stdin |
| Gemini CLI | `gemini -p {prompt}` | `{prompt}` is replaced by the prompt, safely quoted |
| Anything else | your command | stdin, or `{prompt}` |

If the prompt is empty, stdin stays open and you can type into the process from the
window (the PowerShell preset works this way). Every run also gets the environment
variables `PODR_WORKSPACE` and `PODR_PROMPT`.

### Terminal diff

```powershell
podr diff old.txt new.txt               # colored, with word highlights
podr diff old.txt new.txt -s            # side by side
podr diff old.txt new.txt -u -o x.patch # write a UTF-8 patch file
podr diff a b -w -i -c 10               # ignore whitespace and case, 10 context lines
```

The exit code is 0 when the files match and 1 when they differ. Use `-o` rather than `>`:
Windows PowerShell 5.1 writes redirected output as UTF-16, which patch tools can't read.

### Keyboard

| Key | Action |
|---|---|
| `Ctrl K` | Command palette |
| `n` | New workspace |
| `d` | Diff text |
| `j` / `k` | Next / previous workspace |
| `1` to `5` | Agent, Changes, Checkpoints, Notes, Activity |
| `Ctrl Enter` | Run agent (in the prompt box) |

## Build from source

```
build.cmd
dist\podrw.exe
```

`build.cmd` uses `csc.exe` from `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319`, which is
on every Windows 10 and 11 PC. The code is C# 5 so that this compiler can build it.
Run `dist\podr.exe selftest` to check the diff engine.

```
build.cmd      builds dist\podr.exe and dist\podrw.exe
podr.ico       app icon at the repo root (needed by build.cmd)
favicon.svg    the same mark, embedded in the exe
assets/logo/   icon.svg, mark.svg, podr.ico, PNG sizes, wordmarks, logo-sheet
assets/shots/  social-card.png (1200×630)
Program.cs     entry point, app window, tray icon, podr diff, selftest
Server.cs      local HTTP API, live events, serves the UI from inside the exe
Git.cs         worktrees, diffs, checkpoints (calls git.exe)
Agents.cs      runs agents, keeps their output, per-workspace queue
Diff.cs        Myers diff, word diff, hunks, unified patches
Store.cs       state in %USERPROFILE%\.podr\state.json
Json.cs        JSON helpers
index.html, style.css, app.js, demo.js, diff.js, commitmsg.js, favicon.svg
               the interface, embedded into the exe when it is built
```

All files sit in one folder on purpose, so the project can be uploaded as plain files.

### How the window works

podr is a small local server plus a window. The server listens on `127.0.0.1` only (port
4747, or the next free one). The window is Microsoft Edge in app mode: no tabs, no address
bar, its own taskbar entry and its own profile in `%USERPROFILE%\.podr\window`. Edge is
part of Windows, so there is nothing extra to ship. If Edge is missing, podr uses Chrome,
or your default browser.

## Security

- The server only accepts connections from this PC (`127.0.0.1`).
- Every API call needs a random token that is created at each start. Requests from other
  websites are rejected.
- git is started with an argument list, never through a shell.
- A prompt passed through `{prompt}` can't run extra commands, even if it contains `&`
  or `|`.
- Agent commands are commands you typed. They run with your user account, like in your
  own terminal.

## Limits

- Windows 10 and 11 only.
- Agents get no terminal (TTY). Full-screen terminal apps need their headless mode.
- Checkpoints cover files git tracks. Brand-new untracked files aren't in a snapshot, and
  restoring doesn't delete files created after it.
- Untracked files over 512 KB are shown as binary in the diff.

## License

MIT. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).
