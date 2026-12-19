# Chrome Workspaces

[![ci](https://github.com/PrecisionWeaver/chrome-workspaces/actions/workflows/ci.yml/badge.svg)](https://github.com/PrecisionWeaver/chrome-workspaces/actions/workflows/ci.yml)
[![Dependabot Updates](https://github.com/PrecisionWeaver/chrome-workspaces/actions/workflows/dependabot/dependabot-updates/badge.svg)](https://github.com/PrecisionWeaver/chrome-workspaces/actions/workflows/dependabot/dependabot-updates)

A Claude terminal for every Chrome window or tab group, docked in Chrome's side panel, with the repository's files, source control, pull-request review and scheduled loops built in.

Each workspace is a regular Chrome window, or a tab group inside one, with your profile, logins, extensions, and DevTools, paired with a terminal running `claude`. Keep a task's tabs in its window or group and switch between workspaces with `⌃⇧←` / `⌃⇧→`.

![The Chrome Workspaces side panel: the workspace list, Source control and Review requests beside a workspace's claude terminal, with the web page on the right](docs/images/panel.png)

## Highlights

- **A terminal per workspace**: closing the panel leaves `claude` running; reopening reattaches, and `exit` resumes the last conversation.
- **The code beside the terminal**: the repository's files as a tree, each opening read-only with line numbers and syntax colour, and diffs drawn as Claude Code draws them, with the file's syntax colours in the rows.
- **Source control built in**: branch, staged and unstaged changes, a commit graph, CI status and a commit box, following Claude into any git worktree.
- **Pull-request review**: open and requested PRs in a list; one click starts a workspace in the PR's repo with its details alongside.
- **Loops**: a list of prompts sent one after another, picked from your saved prompts and slash commands, run by hand, on a schedule, from `cw trigger`, when a file lands in an inbox folder, or when a post in a Teams chat asks for it, with a gate before anything you want to read first.
- **Several at once**: show workspaces' terminals side by side as panes, or tiled in a grid window of their own, and pop any terminal out into its own window.
- **Conductor**: a workspace with Remote Control on, so you can direct the others from the Claude mobile app or claude.ai/code.
- **Command palette** (`⌘K`), templates, status dots, desktop notifications, and an admin view with usage cost and process control.

All of it is in [docs/features.md](docs/features.md).

## Quick start

Requires macOS, Google Chrome, Node 24+ and Claude Code. `gh` is optional, for review requests.

```bash
git clone https://github.com/PrecisionWeaver/chrome-workspaces.git
cd chrome-workspaces
npm install
npm run install-app -- --default-cwd ~/code --repo-root ~/code
```

The helper and extension run from the clone; there is no separate download. That sets up, builds and starts the helper, then lists the Chrome steps: set the side panel to the left (`chrome://settings/appearance`; an extension can't choose its side), load `extension/dist` as an unpacked extension, and click the toolbar icon. `npm run doctor` checks an install; `npm run uninstall` removes one. [docs/setup.md](docs/setup.md) has the details, and the HTTP API for scripting workspaces.

## Documentation

| Doc                                                            | Contents                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------- |
| [docs/setup.md](docs/setup.md)                                 | Install, troubleshoot, run the helper, script workspaces, uninstall |
| [docs/features.md](docs/features.md)                           | Everything the panel does, and its limitations                      |
| [docs/configuration.md](docs/configuration.md)                 | `config.json` fields                                                |
| [docs/privacy.md](docs/privacy.md)                             | What leaves your machine, and what is kept                          |
| [docs/architecture.md](docs/architecture.md)                   | How the pieces fit, layout, security model                          |
| [docs/development.md](docs/development.md)                     | Commands, workflow, conventions                                     |
| [docs/releasing.md](docs/releasing.md)                         | Cutting a release                                                   |
| [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) | Contributing, and reporting a vulnerability                         |

## License

[MIT](LICENSE)
