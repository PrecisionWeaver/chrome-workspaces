# Privacy

Chrome Workspaces runs on your Mac and has no server of its own. It sends nothing anywhere except as listed here.

## What leaves your machine

| What                                                                                   | When                                                                                                                                                                                            | Where to                                    |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `gh` searches and queries for pull requests, their details, review comments and checks | Every 2 minutes (`reviewPollMinutes`), on ↻, when you open a PR or a workspace's source control, and for the [quick replies](features.md#quick-replies) as a turn ends and each minute after it | GitHub, as the account `gh` is signed in to |
| `git fetch` of this app's own repository                                               | When you press **Check for updates**                                                                                                                                                            | This copy's `origin`                        |

Opening a Jira ticket, a PR or a workspace's tabs is ordinary browsing in Chrome. `claude` itself talks to Anthropic as it always does; this app only starts it.

## What it reads on your machine

- The session files its own hook writes to `~/.chrome-workspaces/sessions/` (a status file, and an event log holding each prompt and a one-line summary of each tool call, never a tool's whole input or output), and the Claude Code transcripts they point to, for status, activity, token counts and costs. The transcripts are read, never written or copied.
- Claude Code's prompt history, `~/.claude/history.jsonl`, to learn which reply usually comes next for the [quick replies](features.md#quick-replies). It is read, never written, and what is learned is kept in memory only.
- Git repositories that workspaces are in, and the folders in `repoRoots`.
- Your prompts file.

## What it keeps

Everything is under `~/.chrome-workspaces/`: the config, the workspace list, one small status file and one event log per Claude session (both pruned after a month), recently closed workspaces, terminal scrollback (in memory while the helper runs; when it stops, each running terminal's is written to `scrollback/`, readable only by you, and deleted again when that terminal is next opened or its workspace archived, or after a month), files you drop into a terminal (deleted after a week), and the helper's log. The panel's own preferences live in Chrome's extension storage. `npm run uninstall -- --purge` deletes the folder.

## Who can reach the helper

Only this Mac: the helper listens on `127.0.0.1`. Its WebSockets accept only this extension, and its HTTP API needs the token in `~/.chrome-workspaces/token` (readable only by you). See [architecture.md](architecture.md#security-model).
