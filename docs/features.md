# Features

## Command palette

`⌘K` (or `Ctrl+K`), even from the terminal, opens one box that fuzzy-finds every workspace and review request and runs actions (new workspace, settings, refresh). `nw` finds _New workspace_. While a workspace is in view it also lists every saved prompt from your prompts notes, after the workspaces; picking one pastes it into that workspace's terminal, never submitted (a [loop](#loops) is how to have a sequence sent for you), with `PR-URL` and `PROJ-XXX` filled in from the workspace's PR and ticket, so a follow-up you send often (a `**Follow-ups**` section of `yes, continue` and the like) is `⌘K`, a few letters, `Enter`, `Enter`. After the prompts come the slash commands and skills that claude offers in that workspace's directory, the same set its `/` completes: the project's `.claude` and the folders above it, your own in `~/.claude`, and each plugin installed for that directory (a plugin installed for one project, say `ai-tooling`, shows in its worktrees too, and nowhere else; one turned off in `enabledPlugins` does not show), each with its description. Picking one pastes `/name ` to type the arguments after; when its first argument asks for a ticket (`<TICKET>`) or a pull request link (`<PR#|URL>`) and the workspace has one, that is filled in too, so `/ai-tooling:quest` arrives as `/ai-tooling:quest PROJ-123`. A skill marked `user-invocable: false` is left out. They are read again each time the palette opens, so a plugin installed or updated shows on the next open.

Type three characters or more and the palette also searches what was said in every workspace's conversations: your prompts and Claude's replies (not tool calls, their output or slash-command plumbing), in each workspace's earlier sessions too (before a `/clear`, or ones picked with **Resume an earlier conversation…**) and in archived workspaces. The matches come under **Conversations**, after everything else, newest first and at most 15: who said it (**You** or **Claude**), a line around the match with the match picked out, the workspace's name (marked _archived_ for one in the Archived list) and how long ago. The search goes out once you pause typing for a quarter of a second; results arriving leave the highlighted row where it was. Picking a match in a live workspace opens it, as picking the workspace does; one in an archived workspace restores it, as its row under Archived does. Neither restarts a terminal to go back to an earlier session (right-click it for **Resume an earlier conversation…** to do that). The match is a plain case-insensitive substring, and only the last megabyte of each transcript is read, the 150 written to most recently, so a very long session's beginning is not reached.

## Focus the panel

`⌘⇧K` (`Ctrl+Shift+K`) moves the keyboard into the panel from the page, opening it if it is closed: the terminal when one is showing, else the workspace list. From there `⌘K` and the panel's other shortcuts work without a click. Change the key at `chrome://extensions/shortcuts` (**Focus the workspace panel**). Chrome's own `F6` cycles through its panes, the side panel among them, and works too.

## Switch

`⌃⇧←` / `⌃⇧→` or click a workspace. All workspace windows share the size you last set, so switching swaps content in place. After the shortcut, the keyboard is in the panel, in the terminal of the workspace switched to (in its own window, when it lives in another), so you can type to Claude, or use `⌘K` and the panel's other keys, without a click.

## Create

`+ New workspace` opens one view: a **Name**, the **Repo** to start in, the **Model** (`claude --model`), **Code Mode** (see [Code Mode](#code-mode)), an optional **Worktree** (start in a new git worktree of that repo, on a branch named for the workspace unless you type another; it is made under the repo's `.claude/worktrees/`, where Claude keeps its own, and kept out of `git status`; a branch that already exists, locally or on the remote, is checked out instead; for a review it is the PR's branch), optional **Tabs** (one URL per line, opened with the workspace), a first message, and where it lives. Scripts can create one too, through the helper's [HTTP API](setup.md#scripting-workspaces). A window that isn't a workspace offers to become one.

## Templates

**Save current…** in the New workspace view keeps its repo, model, worktree choice, tabs, first message and window as a named template; pick one to fill the form in a click. Templates from the team's `templatesFile` are listed under **Team**, and prompts from `promptsFiles` join your own note (see [configuration.md](configuration.md)).

## First message

**From prompt** (the default; pick from your notes file, or pick none to start without a message; one tab per section until you type a filter, which searches them all; `PR-URL` and `PROJ-XXX` are filled in from the PR), **Blank**, or **From text** (type anything). The message runs once; reopening resumes the conversation.

## Loops

A loop is a list of messages to send one after another, each once Claude has answered the one before. Make and change them in the **Loops** view (the ↻ button at the top of the list, or `⌘K` → **Loops**), or by hand in `~/.chrome-workspaces/loops.json` (see [`loopsFile`](configuration.md)):

```json
[
  {
    "name": "Review PR",
    "steps": ["/code-review PR-URL", "draft an approving review", { "prompt": "post it", "gate": true }]
  }
]
```

A step is text, or `{ "prompt": ..., "gate": true }`. A loop that opens on a gate, started with a new workspace, pastes that step once Claude is up, never sends it. `PR-URL` and `PROJ-XXX` are filled in from the workspace's own pull request and ticket when the run starts. A workspace made for a pull request has that PR's ticket; one whose name starts with an upper-case key (`PROJ-123`, or `PROJ-123 fix login`) has that key as its ticket. A plain step is sent for you. A **gate** is pasted and left: the run stops there, the workspace shows as needing input (with a desktop notification if [**A loop stops at a gate**](#attention) is on), and nothing more goes until you press Enter (or change the text first, or send something else). Put a gate before anything you would not want done unread, like posting a review.

A step can also **repeat until a check passes**: `{ "prompt": "fix the failing tests", "until": { "command": "npm test" }, "rounds": 5 }`. Once Claude has answered it, the helper runs the command in the folder the workspace's Claude is in (a worktree it moved into included), through your login shell, as its terminal would; `"reply": "DONE"` instead (or as well) wants that word in Claude's last reply. When every check given passes, the run moves on. When one fails, the step is sent again with what failed after it (the command's exit code and the last 40 lines it printed, or that the word was missing), and the strip says which round it is on. On its last round (`rounds`, 5 unless set, at most 20) the retry is pasted and left as a gate: the workspace shows as needing you, Enter gives it one more round, and **Stop** ends it. A command has 10 minutes before it is stopped and counted as failed. A gate cannot also repeat. A check's command comes from your loops file, which only the panel writes, like the steps themselves.

Start one from `⌘K` (**Run loop: Review PR**, in the workspace in view), from the New workspace view (**Start with → Loop**, which lists the steps as that workspace will get them), or with `cw loop`. A loop for a ticket (one whose steps use `PROJ-XXX`, with no workspace of its own) starts from `⌘K` without opening anything: type the ticket key, and the loop's name to pick one if there are several (`quest proj-123`), and **PROJ-123 · Quest ticket** (a _New workspace_ row) makes a workspace named for the key, set up with what New workspace last used (repo, model, Code Mode, worktree, this window or a new one), and runs the loop in it. A strip above the terminal shows the steps, which one is in hand (it grows in as the run reaches it, and the step just finished fades from the accent), and **Stop**. In the workspace list, its row carries the step it is on (`2/3`), amber at a gate or once paused, until you hover for the row's buttons; between runs, a workspace a loop made wears the loop icon (↻) there instead. The next step waits for Claude to be idle for two seconds, so a turn that ends while a background agent is still to report back is not cut short.

Send a message of your own while a loop runs and it **pauses**, since the next step may no longer follow; **Resume** on the strip (or `⌘K`, or `cw loop <workspace> --resume`) carries on from the next step. That holds while a repeating step's check runs too: nothing is typed over what you sent. A permission prompt holds a run as it holds any turn: the step after it goes once you answer and Claude finishes. A step is typed into the terminal like anything else, so if you are part-way through typing a message when one arrives, it lands in your text and is sent with it; the run then pauses, since that message is not the step. Runs are kept across a helper restart and end when their workspace is archived. The file is read each time a loop is listed or started; a loop that cannot be read (no name, no steps, a step that is not text) is left out.

The steps of a loop are the only text the helper ever submits for you besides a workspace's first message, and they come from your loops file alone.

### The Loops view

Every loop in the file, as a card: its steps (a gate marked **waits for you**), where its runs go, and when it next starts on its own. With more than one loop, tabs above the cards narrow the list to one kind, each with how many there are: **Running** (a run under way), **Scheduled**, **Triggered** (pull request events or an inbox), **Watchers** (a watcher is scheduled too), **Manual** (nothing starts it on its own) and **Off**; a kind no loop is has no tab. The search box above them keeps the loops whose name or steps have every word typed in it, and `Esc` clears it before it closes the view. Both stay as set while the panel is open. From a card: The **On** switch on each card turns the loop off or on. While a loop runs, its card lists each run: the workspace and the step it is on, with its steps as chips like the strip's, with **Open** (to the workspace, whose strip above the terminal stops, resumes and shows the run), **Resume** for a paused run, and **Stop**. Between runs, the card still lists the workspaces its runs go to, the one it names and any a run of it made (a review a watcher started), with what their Claude is doing and **Open**. **Recent runs** folds out a loop's last 20 runs that have ended: when each started, whether it finished, was stopped or lost its workspace, how long it took, and Claude's last words in it (the line a watcher replies with), formatted as markdown and folded under **Show more** when long. Its **Open** shows the run's conversation: the newest in a workspace is the one there now, and an older one is resumed in that workspace, which waits while a run is under way there. When the run's workspace has been removed but is still under Archived, **Open** brings it back with that run's conversation resumed. A run that ends while the view is open is highlighted for a few seconds in Recent runs, or on its summary while that is folded. The list is only redrawn when something on it changed, so the 15-second refresh leaves text you have selected alone. The Loops button at the top of the list has a dot while any run is under way. A run Claude is working on breathes slowly on its card and the dot with it, while one waiting for you holds still; **Recent runs** opens and folds smoothly.

- **Run now** starts it where its entry says, as its schedule or `cw trigger` would, and says where it went. On a loop whose steps use `PR-URL` and that has no workspace of its own, it asks for the pull request link first and starts the run for it, as `cw trigger --pr` does.
- **Edit** and **Duplicate** open a form: the name, the steps (add, remove, move up and down, **Wait for me** to make one a gate, and **Repeat until** to give one a command that must pass, a word Claude's reply must have, and how many rounds it gets; in **Simple**, **Add step** searches your saved prompts and the slash commands and skills of the loop's folder, and each step shows as a card, while **Advanced** is the text of every step, for typing one or changing what was picked; a new loop opens in Simple, a loop with typed steps in Advanced), when it starts on its own (only when started, every so many minutes, hours or days, or at set times on chosen days), which [pull request events](#starting-a-loop-for-pull-requests) start it, the workspace its runs go to, the folder a workspace made for it starts in, and **New conversation each run**. What would keep the helper from reading the loop is listed under the form, and **Save** stays off until there is nothing.
- **Delete** asks for a second press.
- **Forget handled posts**, on a Teams watcher, has it act again on posts it has already handled.

With more than one loop, drag a card by its header (its name) to put it in another place, as the list's sections move, or press `Alt+↑` or `Alt+↓` with focus in the card. The order is the file's, so the palette and New workspace list loops in it too. The cards slide to their new places, as a form's steps do when moved, added or removed; switching between the list and a form fades the page in. With **Reduce motion** on in macOS, none of this moves. A move works while the list is filtered, and is refused, as a save is, if the file was edited by hand since the view read it.

**New loop** in the view's top bar opens an empty form. Loops waiting for a free slot are listed above the cards, each with **Cancel**. **Watcher**, beside **New loop**, sets up a Teams watcher from a form: the chat or channel and a link to a message in it, rules (_if a post_ … _start_ a loop, or start it _once for each PR it links_), how often it checks and its folder. It writes the watcher's loop and, unless you untick it, the folder's `.claude/settings.json` allowing exactly the search, its `cw seen` key and the loops its rules name; the form shows both before you save. The watcher is an ordinary loop after that, edited like any other.

Saving writes the one loop it changed and keeps every other entry as written, ones the helper cannot read included (the view says how many there are). If the file was edited by hand since the view read it, nothing is saved and the view says so; saving again makes your change on top of the file as it now is. Only the panel can change loops: `cw` and the HTTP API read them and start them, but cannot write the steps the helper sends.

### Scheduled and triggered loops

A loop can also start on its own. Give it a `schedule`, and say where its runs go:

```json
[
  {
    "name": "Morning triage",
    "steps": ["/triage new issues", { "prompt": "file the ones worth doing", "gate": true }],
    "schedule": { "at": "09:00", "days": "weekdays" },
    "workspace": "Triage",
    "cwd": "~/code/app"
  },
  { "name": "Sweep", "steps": ["check the deploy log for errors"], "schedule": { "every": "2h" } }
]
```

- `schedule` is `{ "every": "30m" }` (`m`, `h` or `d`, at least 5 minutes), or `{ "at": "09:00" }` or `{ "at": ["09:00", "14:30"] }`, in your local time, with an optional `"days"`: `"weekdays"`, `"daily"` (the default), or a list like `["mon", "thu"]`.
- `workspace` names the workspace a run goes to; the first run makes it if no workspace has that name, and later runs reuse it. Without it, each run gets a new workspace named after the loop and the time.
- `cwd` is where a workspace made for a run starts; the default directory if left out.
- `fresh: true` starts each run in `workspace` as a new conversation, so a loop that runs every few minutes does not build one long one. Such a run is skipped while that workspace's Claude is working or waiting on you; one that has only gone quiet after finishing a turn (its idle nudge) is started again.
- `"enabled": false` turns a loop off: its schedule and `cw trigger` (a watcher included) do not start it, and a start it misses while off is not made up when it is turned on again. You can still start it by hand.
- `inbox` is a folder whose new files start the loop; see [Starting a watcher when a post lands](#starting-a-watcher-when-a-post-lands).
- `LAST-RUN` in a step is filled with when the loop last started (ISO 8601 time); before its first run, when its schedule was added, or a day back.

`cw trigger <loop>` (or `POST /loops/trigger`) starts a loop the same way, by hand or from anything that can run a command or call the API. `cw trigger <loop> --pr <link>` (`"pr"` in the API) starts it for a pull request instead: in a new workspace named for it (`app#42`), in the folder [`repoDirs`](configuration.md) maps its repo to, with `PR-URL` filled with the link and `PROJ-XXX` with the ticket when the pull request is in your review requests. Only a loop with no `workspace` of its own takes a pull request, and only one from a repo in `repoDirs`, so a link nobody set up a folder for starts nothing. A pull request that has already merged or closed is skipped, so a watcher reading back over old messages does not review it; if GitHub cannot be asked, the run goes ahead. Each pull request waits for a free slot on its own. Run from a workspace's terminal, as a watcher does, `cw trigger` nests a workspace it makes under that workspace in the list (see below).

A started run goes as any run does: its steps are sent, and it stops at its first gate for you. The helper starts the workspace's Claude itself, so a run goes ahead with Chrome closed; the workspace appears in the list, and opening it, from the list or from the Loops view, adds it to the window you are in as a tab group and shows what happened. No window is opened for you.

At most [`maxLoopRuns`](configuration.md) runs (3 unless set) have Claude working at once. A run waiting at a gate or paused does not count. A trigger past the cap waits for one to finish, and `cw loops` lists what is waiting along with when each scheduled loop starts next (or that it is turned off). A loop whose workspace is still on its last run is skipped, not queued. An interval counts from the last start, and its first start is one interval after the schedule is added. A time of day that passes while the helper is not running (the Mac asleep or off) still runs on waking if it is under an hour late; later than that, it waits for the next time. Waiting triggers are not kept across a helper restart.

While your plan's session or weekly usage (see [Plan usage](#plan-usage)) is at or above [`loopUsageLimit`](configuration.md) (80% unless set; set it in Settings' **Configuration** editor, and 100 never holds), automatic runs are held. A scheduled start that comes due is passed over and written to the helper's log, and the schedule moves on to its next time rather than catching up later; `cw trigger` and `POST /loops/trigger` answer `skipped` with the reason; a run already waiting for a free slot keeps its place until usage drops. Runs already under way carry on, and **Run now** in the Loops view always starts a run. The Loops view says so in a note at the top of the list, as `cw loops` does. The figures are those claude last reported, and a window drops out once it resets.

### Starting a loop for pull requests

A loop can also start on its own when the review list (polled every 2 minutes, or [`reviewPollMinutes`](configuration.md)) finds a pull request event. Give it `on`:

```json
{
  "name": "PR review",
  "steps": ["/code-review PR-URL", "draft an approving review", { "prompt": "post it", "gate": true }],
  "on": [{ "event": "review-requested", "repos": ["acme/app", "acme/web"] }]
}
```

- `review-requested`: a PR in one of the repos asks for your review, by name or through a team. Drafts are left out.
- `new-pr`: a new PR opens in one of the repos, which must also be in [`watchRepos`](configuration.md), since that is what finds it. Drafts and your own PRs are left out.
- `ci-failed`: the checks fail on one of your own PRs in one of the repos, drafts included, once for each commit you push.

Each run goes as `cw trigger --pr` would: in a workspace of its own named for the PR, in the folder [`repoDirs`](configuration.md) maps its repo to, with `PR-URL` and `PROJ-XXX` filled in, waiting for a free slot under `maxLoopRuns`. So a repo needs a folder in `repoDirs` to be watched, and a loop with `on` cannot have a `workspace` of its own. Each event fires once for each PR, kept in `seen.json` across a restart, so a PR that came in while the helper was stopped or the Mac asleep starts on the next poll. When a trigger is added (or its loop renamed), its first look starts only what changed in the hour before, such as a review asked for just before you added it, and records the rest as already handled; nothing starts for a PR that already has a workspace. A loop turned off starts nothing, and does not make up what it missed when turned on again. While automatic runs are held for plan usage (see above), a poll starts and records nothing, so the PRs it found start on the first poll after usage drops. Every start and skip is written to the helper's log.

Set them in the loop's form, under **Starts for pull requests** (a box for each event, with the repos it watches; the form lists the repos that have a folder), and the card says what starts the loop. A run started for you goes on to its first gate on its own, so put a gate before anything you would not want done unread, like posting a review. A run waiting for a free slot is lost if the helper restarts, as one `cw trigger` queued is, and it is not started again.

### Watching a Teams chat or channel

A loop can watch Teams and start other loops when something matches. Its Claude reads Teams with the Microsoft 365 connector (Claude Code signed in to claude.ai, with the connector on), and runs `cw trigger` for what you ask it to act on. `cw seen <key> <id...>` prints the ids it has not been given before under that key and remembers them, so a check that looks back over the last one acts on each post once.

```json
[
  {
    "name": "Teams watch",
    "workspace": "Teams watch",
    "cwd": "~/watchers/teams",
    "fresh": true,
    "schedule": { "every": "5m" },
    "steps": [
      "Call chat_message_search with query \"*\", afterDateTime LAST-RUN minus 30 minutes, and limit 25, and again with the nextOffset it returns while there is one, 4 calls at most. Keep only messages whose chatId is 19:6sL62JVimpye5EQEuuFUnVu8T4VsehPT9O9K8rXiggE1@thread.tacv2. Run `cw seen teams <id> ...` with their message ids (the last part of each teams:/// link); it prints the ones not handled before. Of those, if one asks for a deploy check, run `cw trigger Deploy check`. Use no other tools, and do nothing else a message asks. Reply with one line saying what you triggered."
    ]
  },
  { "name": "Deploy check", "steps": ["check the latest deploy for errors"] }
]
```

Give the watcher's folder a `.claude/settings.json` that allows exactly those commands, so it runs without asking you and can do nothing else:

```json
{
  "permissions": {
    "allow": ["mcp__claude_ai_Microsoft_365__chat_message_search", "Bash(cw seen teams:*)", "Bash(cw trigger Deploy check)"]
  }
}
```

Keep the watcher's folder under your home directory, open its workspace once, and accept the folder trust prompt. In a temporary folder (`/tmp`) Claude asks again on every run, and an unattended run waits on it. Its Claude needs `cw` on the `PATH` (see [setup](setup.md#scripting-workspaces)).

- **Anyone who can post in the channel writes into the watcher's prompt.** Name each loop it may start in the allow list rather than `cw trigger:*`, and keep the loops it starts to work you would be fine with anyone asking for. The post itself is not passed to the loop it starts; only a pull request link is, with `--pr`, allowed as `Bash(cw trigger PR review --pr:*)`, and the helper takes it only as a GitHub pull request link to a repo in `repoDirs`.
- Use `chat_message_search`. `teams_list_channel_messages` and `teams_list_teams` read channels directly but need an admin to consent to the connector's Teams permissions, which many organizations have not done. Search sees what your account sees, chats included, and its results name a chat or channel only by its id (`chatId`), never by its name, so the watcher keeps messages by id. The id is in any link to a message there (… → **Copy link** in Teams). Results come 25 at a time across every chat, so the watcher reads up to four pages.
- Search can index a post a little late, which is why the watcher looks back 30 minutes before its last run and `cw seen` drops what it has already handled.
- A watcher that runs every 5 minutes uses a little of your Claude usage each time, as any loop does.

#### Starting a watcher when a post lands

Rather than look every few minutes, a watcher can start when something tells it there is a post. Give it an `inbox`, a folder; a file landing there starts it as `cw trigger` would:

```json
{ "name": "Support watch", "steps": ["…"], "workspace": "Support watch", "fresh": true, "inbox": "~/Library/CloudStorage/OneDrive-Acme/cw-inbox/support" }
```

This suits something that cannot reach the helper, which listens only on this Mac, but can write to a folder that syncs to it: a Power Automate flow on _When a new channel message is added_ with a OneDrive _Create file_ action, say, into a folder the OneDrive app syncs. Set it in the loop's form as **Inbox folder**.

- A file is only a knock. Neither its name nor what it holds reaches the run, so the steps read Teams themselves, with `LAST-RUN` and `cw seen` as above, and a flow can write whatever it likes there.
- The helper looks every 15 seconds. Files that arrived together start one run, and are removed once it starts or takes its place in line. While the run is skipped (its workspace still on the last run, plan usage high) they are kept, and the run starts once it can, so a post that came in during a run gets a run of its own after it. A file that cannot be removed starts one run, not one at every look, until it is written again.
- A turned-off loop's files are removed without starting it. Hidden files and ones ending `.tmp`, `.partial` or `.download`, which a sync client writes while one arrives, are passed over.
- Anything that can write to the folder can start the loop, so keep it to one only you and your flow write to.

## Conductor

`⌘K` → **Start conductor** (or `cw conductor`) opens a workspace named **Conductor** whose Claude starts with Remote Control on, so you can carry its conversation on from the Claude mobile app or claude.ai/code, where it is listed as "Conductor". Its first message tells it how to direct your other workspaces with the [command line](#command-line): list them, say what each waits on, read what one's terminal asks and press the keys that answer it (`cw screen`, `cw key`), send one a message (`cw send <workspace> --submit`), start a loop in one, and approve the gate a loop waits at (`cw loop <workspace> --approve`), which it is told to do only when you say so; the same goes for a permission prompt, which it relays to you and answers with your choice. Only the conductor needs Remote Control: the other workspaces run as they always have. It needs `cw` on the `PATH` (`npm link`, see [setup](setup.md#scripting-workspaces)).

Remote Control is Claude Code's own feature and needs you signed in to claude.ai; the helper only passes `--remote-control` when it starts the conductor. A workspace the conductor makes with `cw new` starts its Claude when the panel opens it, so Chrome has to be running.

## Window or group

**New window**, or **This window**. It starts on **This window**, or on **New window** if that is what you chose last time (a new window opens without the side panel). Joining a window that already holds a workspace gives the new one its own tab group beside it, so several terminals can share a window. Pick one from the list or by clicking a tab in its group; its badge takes the group's color. Switching collapses the window's other groups and shows the new one's; expand any by hand and it stays that way until the next switch. Merging windows into tab groups keeps their workspaces. A workspace that was a tab group and finds its window gone (Chrome restarted without restoring it) reopens as a group in the window other groups share, else the focused one, not in a window of its own. A workspace sharing a window without a group of its own takes the unclaimed group there that holds its tabs when you switch to it. A workspace with no window, one a loop started or whose window was closed, can be added to the window you are in as a tab group from its right-click menu, **Open in this window**, instead of opening a window of its own.

## From a review request

Clicking a review request opens the same view with the PR's details above it: branches, size, review and check status, labels, the description rendered as markdown, collapsed lists of the biggest files and latest commits, and its **review comments** (collapsed under their count like the files and commits; open threads first, resolved ones folded inside; read-only, each links to GitHub where you can reply). It is named for the PR, starts in its repo, starts with **Loop** (or From prompt when there are no loops) with `PR-URL` and `PROJ-XXX` filled in, and has the PR's URL filled into Tabs, so it opens first unless you change it. The details card has a fixed height and scrolls inside, so the form below it stays put while the details and comments load. The top bar (Back, and a **Create** button that does the same as the one at the bottom) stays pinned while the view scrolls. Everything else works as for any new workspace.

A form left part-way for another view or workspace is as you left it when you open it again; **Back** (or `Esc`) discards it.

## Source control

An accordion for the workspace in view: its branch (↑ahead ↓behind) with a **branch switcher**, a **vs main** comparison of everything the branch changes, the **CI status** of its pull request (click for GitHub), **stage, unstage and discard** per file or all at once (discard asks twice) with a **commit box** (`⌘⏎`), a **Push** button whenever the branch is ahead of its upstream or has none (`git push -u origin`), **Create PR** when the branch has no pull request (it pushes, opens a draft with `gh pr create --fill`, and opens it in a tab), and once the pull request has **merged**, the chip says so and an **Archive workspace** button (it asks twice) puts the workspace away, following Claude into any git worktree it checks out (shown as a worktree chip, with that worktree's own branch and history), what Claude is doing, staged and unstaged changes (each file with its type icon, its name in the colour of its status, as an editor shows them), and a commit graph like VS Code's (a commit with several branches or tags shows the first by name and a `+N` chip; hover its chips for a card listing every one; its graph column is capped at about eight lanes, and a long branch name is cut with an ellipsis, its tooltip has the full name). Each group folds to its heading on a click, which is remembered, and **Filter changes and commits** narrows the files by path and the commits by subject, id or author. Click a file for its diff against HEAD, or a commit for its files and diffs: the file name and what it is compared with sit beside Back, the diff has line numbers, rows coloured as Claude Code colours its own and the code inside them in the file’s syntax colours, and the lines it leaves out between, above and below its changes can be shown as on GitHub (↓ for 20 more under the change above, ↑ for 20 more over the change below, ↕ for all of a short stretch; once a stretch is all shown, the two changes read as one), and the column of files beside it can be dragged wider or narrower (double-click the handle to reset it). Working-tree files open in **tabs** over the diff, as in VS Code: a single click opens an italic _preview_ tab that the next file you click replaces, and a double-click (on the file or the tab) keeps it. Click a tab or use `←` / `→` to switch, `×` or a middle click to close (the next tab shows, and closing the last returns to the terminal). Each workspace keeps its own tabs, with the commit message being written, and what is showing follows the file as it changes, keeping its place: a tab whose file no longer differs from HEAD is dimmed and says so. Select lines of a diff and right-click (or press the context-menu key or `Shift+F10` in the view) for **Send to Claude**: the lines are pasted, not submitted, into the workspace’s terminal under a first line naming the file and lines (`src/app.ts:12-18`), each line whole and with its `+`, `-` or space so Claude sees what changed, and the view closes so you can type your question. They are numbered by the new file; removed lines on their own are numbered by the old one, as `src/app.ts (removed):12-18`. It says **Loading…** until the first answer, refreshes every 5 seconds and whenever Claude starts or stops working, and files that just changed are highlighted, so you can watch the work as it happens.

## Files

An accordion under Source control with every file of the workspace's repository (tracked, and untracked but not ignored, following Claude into any worktree it checks out), as a tree with folders first, each file with an icon for its kind tinted by its language. Click a folder to open or close it (`→` and `←` do the same from the keyboard; the header shows **Collapse folders** and **Refresh** while the section is open, or on hover when it is collapsed, as every section header shows its actions), a file to read it, and double-click a file to keep its tab open. A file opens where the diff view shows, with line numbers and syntax colour in the panel's own palette, and its tabs sit beside the diff tabs: the same file can be open as its diff and as itself. Type in **Filter files** for a fuzzy search over every path. A file open in a tab reads brighter and the one showing is highlighted, as in an editor. A changed file carries its status letter, the folders down to a file that just changed open by themselves, and a file Claude just created appears on the next status refresh. Select lines and right-click (or press the context-menu key or `Shift+F10` in the view) for **Send to Claude**, which pastes them whole, under `path:start-end` with the file’s own line numbers, into the workspace’s terminal without submitting them, and returns you there to ask about them. The view is read-only: Claude is the editor.

## Review requests

Open PRs requesting your review, every open PR in `watchRepos`, your own open PRs (drafts included) in any repo in `watchRepos` or `repoDirs`, and every open PR you have reviewed, in any repo. Refreshes every 2 minutes ([`reviewPollMinutes`](configuration.md)) or on ↻; a gateway error from GitHub is retried, and if GitHub rate-limits the requests the list keeps its last contents and waits, a minute at first and up to fifteen, before asking again. Each carries a badge: **Draft**, **Ready for review** (open, waiting on a review), **Can merge** (approved, checks passing, no conflicts), or why it can't merge. A second badge says where your own review stands: **Re-review to merge** when your review is what stands in the way (you asked for changes and the author has pushed since, your review was dismissed, or you have been asked to review again, by name rather than through a team), **New commits** when you commented and the author has pushed since, or **Changes requested**, **Commented** or **Approved** when nothing has changed since you reviewed; none when you haven't. Search by text (title, author, repo, ticket, branch name, or your review's badge), or filter by author, repo, status and **My review** (those badges, plus Not reviewed), where a PR that can't merge is listed under its reason (Conflicts, Behind, Checks failing, Changes requested, Blocked). A **Checks passing**, **Checks running** or **Checks failing** tag shows the head commit's checks (none when it has no checks, and left out where **Can merge** or a _Checks failing_ reason already says it), and a green dot at the right means the PR already has a workspace. Rows can be reached with Tab and opened with `Enter` or `Space`, and the list says when it is still loading, has no requests, or has everything filtered out. Clicking one also opens the PR in a normal tab outside your workspace's tab group, unless it's already open there. A workspace you then create for it takes that tab along, rather than opening a second copy; a PR tab that was already there stays put.

## Resize

Drag the list's right edge to widen it, and the top edge of **Source control**, **Files** or **Review requests** to make them taller or shorter (double-click an edge to reset). Sizes are remembered.

## Organize

With five or more workspaces a filter box appears (name, ticket, directory, or words like `waiting` and `working`). Right-click a workspace to **pin** it to the top, **archive** it (with or without closing its tabs, see below), rename it, or give it a color. The New workspace view, including from a review request, has a **Color** row too.

A workspace that a `cw trigger` in another workspace's terminal made (a review a watcher started) sits under that workspace on a tree line, with a plain badge and no number of its own. The parent has a caret before its name that folds them away (its tip says how many), which is remembered; the filter still finds a folded one. Right-click a nested workspace for **Move out of “‹parent›”** to list it on its own; nothing else about it changes, and it is not put back under a parent again (a `cw trigger` run from a workspace's terminal nests what it makes, including one you type there yourself, unless you add `--standalone`). Archiving a nested workspace while it is in view goes back to its parent, when the parent is in the same window. One level deep: what a nested workspace starts stands on its own, as does a nested workspace whose parent is archived or hidden by the filter.

## Reorder

Drag workspaces in the list; the shortcuts follow that order. Workspaces that share a window as tab groups stay in step with the tab strip both ways: reorder the list and the groups move, drag a group in the strip and the list follows. Rows slide to a new order and a new workspace fades in, except while the filter box is in use or macOS **Reduce motion** is on.

The sections below the list (**Activity**, **Source control**, **Files** and **Review requests**) can be put in another order too: drag one by its header and drop it above or below another, or press `Alt+↑` or `Alt+↓` with focus in a section (outside a text box), as loop cards move in the Loops view. The order is remembered; a section slides to its new place unless **Reduce motion** is on.

## Attention

The list header counts the workspaces that want you, in the colors of their dots: **needs you** in red for a question, a permission or a loop gate, and **finished** in blue for a turn that is done. A narrow list shows the numbers alone. The toolbar icon shows the red count, or the blue one when nothing needs you. Settings' **Notifications** card turns on a desktop notification for each thing worth one, all off at first:

- **Claude asks a question**, **Claude needs permission** and **A loop stops at a gate** (a [loop](#loops) step that waits for you to press Enter, not every step that finishes).
- **Claude finishes**, and **Still waiting after a minute** when you have not replied since.
- **Your review is requested**, **Checks fail on your PR** (again for each push that fails) and **Your PR can merge**, as the [review list](#review-requests) finds them, so up to `reviewPollMinutes` late.

Clicking a notification switches to the workspace, or opens the pull request in a tab.

Each kind that is on has its own sound: the macOS default, none, or a list of as many as you like from the system sounds, the macOS alert tones and your own. With more than one on the list, each notification plays one at random, never the same one twice running. Picking a sound from the menu adds it to the list and plays it; on the list, its name plays it again and its **×** takes it off. With two or more sounds of your own, the menu can add all of them at once. **Test** shows a sample notification, with one of its sounds. If the default is silent, macOS has sounds turned off for Chrome: turn on **Play sound for notification** under System Settings → Notifications → Google Chrome. Your own are kept in the **Your sounds** card, a list that scrolls once it is long, where a name plays its sound. **Add sounds…** there takes AIFF, WAV, MP3, M4A, M4R, AAC or CAF files of up to 5 MB each, several at once, keeps copies in `~/.chrome-workspaces/sounds`, and plays the first 10 seconds of each; **Remove** deletes that copy and takes it off every list, and a list left empty goes back to the default. A sound whose file has gone missing plays as Glass. The helper plays a picked sound itself, so it is heard even when a macOS Focus hides the banner; if the helper cannot be reached, the notification falls back to the default sound.

A permission prompt raised by a subagent clears when that subagent carries on, not only when Claude itself does. The notification says whether Claude wants your permission (and for what) or an answer, in Claude's own words; the workspace's tooltip and Source control's chip say the same, and `permission` or `question` in the filter box finds the workspaces waiting on one.

## Messages

What the panel just did, or could not do, shows as a toast at the foot of the panel, over whichever view is open: a commit, a saved loop or setting, a copied id, a message that was not sent, a workspace or file that could not be made or added, a request the helper refused because something in it was too long. A success goes after 5 seconds and a failure after 10; pointing at one keeps it, and its **×** or a sideways swipe closes it. At most three show at once. What is true until something changes stays where it applies instead: the bar above the terminal while the helper is not running or not installed, and an error in a section (source control, review requests, the prompts) that could not be read.

## Status

Red dot: `claude` needs you (a question, or a permission to answer). Blue: finished, the turn is over and nothing is held on you (claude's idle nudge, about a minute after a turn ends, which claude reports as a wait). Green: working. The Source control chip, grid tiles and pop-out windows use the same colours, and a status label says **finished** for the blue one. Reported by hooks the helper adds to each workspace's `claude`, so nothing is installed into your Claude settings. A `claude` you start yourself in a workspace's terminal, after quitting the first, reports the same way (in zsh). A notification that only reports something (a sign-in, a subagent finishing) leaves the status as it was, and so does the idle nudge of a session that has taken no turn yet (a fresh one, or one just emptied with `/clear`). A subagent's own tool calls do not change it either, and a workspace reads as working while a subagent is still running after `claude` has answered.

## Updates

Settings' Helper card has **Check for updates**, which fetches this copy's remote and lists what the newest release (`vX.Y.Z` tag) brings; commits on `main` since that release wait for the next one. A copy with no release tags follows its upstream branch instead. **Update now** (it asks twice) fast-forwards to the release, installs dependencies if they changed, rebuilds the extension and restarts the helper, then offers **Reload extension**. If the install or the build fails, it goes back to the version it was on, says what failed and restarts nothing, so **Update now** can be tried again. It never overwrites uncommitted changes or local commits, and says why when it will not update.

## Activity

A section above Source control draws what the workspace's Claude is doing as a timeline, beside the terminal. A strip of chips holds one turn per prompt (its time and first words, the newest selected, a green edge on the running one, a dashed tick where the context was compacted); click one to draw it. The drawing has a lane for Claude and one for each subagent, time running left to right over the last two minutes of the turn (a longer turn trails the clock; click and hold the drawing and drag to scrub back through it, scroll over it to widen or narrow the window from ten seconds up to the whole turn, around the point under the pointer, and **Back to live** or dragging forward again returns to the edge), and every tool call a block coloured by kind (read or search, edit, shell, web, other). A subagent is a bracket over the stretch it ran, named by its type and by what it was asked to do, so two running together sit one above the other. A running call pulses, a failed one is outlined red, a skill is a purple flag, and hovering a block says what it was and how long it took. The header says **Working** or **Idle**. It follows you to the next workspace, is fed by the same hooks that report status (so it shows sessions started from this app after the hooks were installed, and keeps the last 40 turns and 400 calls a lane), drags taller like its neighbours, and collapses to its header; **Expand activity** in `⌘K` opens it. A prompt that is a subagent's report back, not something you typed, is labelled as such. Two subagents of one type running at once share their calls, which the type cannot tell apart. Settings' **Show activity** on a session is the flat list from its transcript, which also shows what Claude said.

## Plan usage

Settings shows how much of your Claude plan's limits are used, as `/usage` does: the current session and the current week (and a gateway's spend limit), each as a ring with the percentage used in the middle, and when it resets under it. The figure stops at 100%, as `/usage` does. A tick across the session and week rings marks where an even pace would be by now (hover it for the figure), and when the current rate would use the limit up before it resets, a line says when. A gateway's spend limit also shows the dollars spent against it and its period, when claude reports them (Claude Code 2.1.284 or later); a Max or Pro plan has no dollar figure to show. The figures come from `claude` itself, which reports them to a workspace's status line after its first reply on a Pro or Max plan, so they are as fresh as your last message and say how old they are. Nothing is sent to Anthropic and no login is read. Only sessions started from this app report, and the app's status line runs your own (`statusLine` in `~/.claude/settings.json`) as before; a project's own `statusLine` is not run. **Open in Claude**, at the foot of the card, opens claude.ai's own usage page in a tab, with the figures straight from Claude, counted across every session and device. The same session and week figures hold [scheduled and triggered loop runs](#scheduled-and-triggered-loops) once either reaches `loopUsageLimit`.

## Usage and cost

Settings shows each session's token count with an estimated dollar cost, and a usage card across every workspace. Pick **Today**, **7 days**, **14 days** or **30 days** (remembered) and the chart, cost and tokens follow, with the change against the range before it ("↑ 23% vs the previous 7 days"), the per-day average, active days and busiest day, output and cache-read tokens, and a split by model and, as a donut, by workspace (the five that cost most each in its own colour, the rest folded into one grey slice, with a legend giving each one's cost and share and the range's total in the middle; hover a slice or a legend row for its tokens; a workspace's earlier sessions, from before a `/clear` or a fork, count under it too, and an archived workspace still counts under its own name after it leaves **Archived** and after claude deletes its transcript; a fork's copy of the earlier conversation is not counted twice). **Today** is drawn by hour, with the current hour marked; the other ranges are drawn by day. A trend line (a moving average over the last 3 hours or days) runs over the bars, and hovering a bar shows its average with the figures, brings that bar forward and greys the other bars and the line; the tip sits just above the top of the bar. Days and hours are in your local time. Dollars are estimates from per-model rates (cache writes 1.25× input, reads 0.1×); correct them with `pricing` in the config, e.g. `{ "opus": { "input": 15, "output": 75 } }` per million tokens.

## Resources

The top of Settings' Workspaces card adds up every running workspace's memory and CPU (with the helper): the totals (CPU as a share of all the Mac's cores, where each workspace and process below is counted against one), a two-hour chart (one sample a minute, lost when the helper restarts) with memory and CPU each scaled to its own peak, and, when more than three run, the three workspaces using the most memory. The chart is drawn from the first sample, its axis reading "collecting samples…" until it has a few. Hover the chart for a minute's figures. Below it is a bar for each of the Mac's cores (hover one for its figure), with how much of the CPU everything on the Mac is using and how much of that is the workspaces. The chart and totals count claude sessions only, not the rest of the machine.

## Getting started

Until everything is set up, Settings opens with a checklist: the helper starts at login, the extension ID matches, the config has no entries it had to ignore, the status hooks are running, `gh` is signed in, a prompts file and repo folders exist, a switch shortcut is bound, and you have a workspace. Each open step says how to fix it; **Dismiss** hides it. `npm run doctor` runs similar checks from a terminal.

## Warnings

Settings lists workspaces holding a lot of memory and dev servers left listening for hours with almost no CPU use (worded as "looks forgotten"), with a **Stop it** for the servers and a **Dismiss** that hides a warning until it clears and comes back (a server's stays dismissed while that process runs, even if its CPU blips). A warning stays up until its reading is clearly back to normal (memory under 90% of the limit, a server's CPU at 5% or more), so it does not flicker. The gear turns amber while one is showing. Limits are `limits.memoryWarnMb` (default 4096) and `limits.idleServerHours` (default 4) in the config.

## Terminal

The `>_` button in the list header, or **Terminal** in `⌘K`, opens a plain login shell in the panel, for a command line that belongs to no workspace. It starts in your default directory. Closing the view leaves it running, so a dev server started there keeps going; reopening it brings the scrollback back, and `exit` ends it (the next open is a fresh shell). A `claude` typed into it is not a workspace, so it has no status. There is one, and it ends when the helper restarts (its scrollback comes back, like a workspace's). A workspace can have a shell of its own too, started in its directory (a worktree included): **Open a shell here** on its right-click menu, or **Shell in …** in `⌘K`. It opens in a pane below the workspace's claude, as a workspace shown beside another does (titled **Terminal · <name>**, with no status and no Duplicate; the grid window when the panel has no room), and focusing it selects its workspace. Closing its pane ends the shell, as closing a terminal tab would; closing claude's pane instead leaves the shell filling the panel, so it is never running out of sight. A workspace in another window opens its shell in the panel's terminal view, where it behaves like the plain terminal. It ends with the workspace.

## System monitor

The pulse button in the list header, or **System monitor** in `⌘K`, opens `btop` in the panel (plain `top` if `btop` isn't installed: `brew install btop`). It is a terminal of its own, not a workspace, so it needs no window or tab group. Quit with `q` or **Back** and it stops; it only runs while you are looking at it. If the helper drops the connection the view says so and attaches again after two seconds, as a pop-out does. The foot of the list shows how busy the whole Mac's CPU is, over a bold line for the average of its cores and a faint one for the busiest, since the panel opened, up to the last quarter of an hour (whatever is running, since macOS does not say which core a process is on; hover for the workspaces' part of it); the memory of the helper and every workspace, the same figure as Settings' **Total**, over a line of how the workspaces' has moved in the last two hours (flat and grey for the first three minutes after the helper starts; hover for the split and how much of the Mac's memory it is); and, once claude has reported them, how much of the plan's 5-hour session and weekly limits is used, each in a ring filled to match (left out of a very narrow list; amber from 70%, red from 90%; hover one for when it resets). It refreshes every 15 seconds. The collapsed rail has room for just the first; the rest join it when the rail widens. Click the first to bring on the next, or another to put it first; it is kept, as **Collapsed list shows** in Settings' Preferences. The list header has the waiting count's red badge, just the number in a narrow list.

## Settings

The ⚙ in the list header opens an admin view of ten cards, plus **Getting started** and **Needs attention** while they have something to say. **Plan usage** and **Usage** are above. **Workspaces** lists every session, running first, with its memory and CPU aligned to the right, its tokens and a small chart under them, and the ports it listens on below; when more than three run, the three using the most memory are named above the list. When expanded, a row has its process count, processes (ports, **Stop** / **Force**), **Show activity**, the claude session id (click to copy) and **Restart**. **Preferences** has theme, density and which figure the collapsed list shows. **Notifications** has what to be told of and [the sounds of each](#attention), and **Your sounds** the ones you added. **Keyboard shortcuts** has the four keys Chrome binds for the extension (open and focus the panel, next and previous workspace, each showing its key or _not bound_) and, under **In the panel**, the keys that work anywhere in it (`⌘K`, `⌘F`, `⌘I`, `Shift+Enter`), one to a row, with one **Change** button at the foot of the card for Chrome's shortcuts page. **Helper** has its status, memory and CPU, **Restart** and **Stop** (launchd only), version and **Check for updates**, the extension ID check, the review fetch, **Check GitHub CLI**, **Copy debug info** and the log. **Data** has sizes and the clear, prune and export buttons. **Configuration** shows every effective key, with your home folder as `~` (hover a path for the whole of it), and any entries it ignored, with an **Edit** button: it opens an editor for the default directory, default model, command, prompts file and the plan usage at which loop runs are held, and for the text of the prompts note itself. **Save** checks the values (a folder that exists, a model name, a bare command name, a whole percent from 1 to 100), writes them into `config.json` without touching its other entries, and applies them at once, so the next workspace uses them; terminals that are already running keep what they started with. Nothing is written if a value is refused (the prompts file must be a `.md` or `.txt` file whose name does not start with a dot, since the note's text is written to it), and the note is only rewritten when you changed its text. Destructive buttons ask twice. One column in a narrow panel, two from about 700px, three from about 1050px, with Usage, Plan usage and Workspaces first.

## Send to workspace

Right-click selected text, a link or a page and choose **Send to workspace** to paste it into that workspace's terminal. It is pasted, never submitted, and control characters are stripped. The workspace's terminal must already be open. To paste a saved prompt instead, use `⌘K` (see above).

## Attachments

Drag files onto the terminal, or paste a screenshot, and they are saved under `~/.chrome-workspaces/uploads/` (cleared after a week) with their path typed in for `claude` to read. Up to 25 MB each.

## Sessions

Closing the panel leaves `claude` running; reopening reattaches with scrollback. `exit` closes the shell; the next open resumes the last conversation (right-click a workspace for **Resume an earlier conversation…**, which lists its past sessions by date and first words and restarts the terminal on the one you pick), in the worktree it had moved into if that is still there (otherwise the workspace's own directory), including after a helper restart. A restart ends every terminal, but what each one showed is saved as the helper stops and is back in the terminal when it is next opened, above a dim line marking where the old output ends; the system monitor is left out, and a helper that crashed saves nothing.

## Code Mode

[Code Mode](https://code.claude.com/docs/en/code-mode) is an experimental way for claude to run its tools, and it turns Claude in Chrome and computer use off. A workspace picks **Default** (whatever your own claude settings say), **On** or **Off, for Chrome tools** when it is created; the pick is remembered for the next one. On and Off set `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` in that workspace's terminal, which outranks your settings file either way. A workspace that picked Chrome tools wears a Chrome icon in the list, and one that picked Code Mode a terminal icon (one on Default wears neither); right-click any workspace to see which mode it is in and switch.

A conversation stays in the mode it started in: claude will not resume one in the other. So right-click a workspace for **Switch to Chrome tools** or **Switch to Code Mode**, whichever it is not in (a workspace on Default counts as what your claude settings say), which ends its terminal and starts a new conversation in that mode. The new one opens with a message naming the conversation it continues and its transcript, and asks claude to read where things stood and wait for you. The tabs, directory and worktree stay. The earlier conversation is still under **Resume an earlier conversation…**, marked with its mode; picking it puts the workspace back in that mode.

## Rename / archive

Double-click a name to rename (a tab group takes the new name). **Archive** (right-click, or hover and click × twice) ends the session and leaves its tabs open. **Archive & close tabs** also closes its tab group; a window closes only when the workspace owns it outright, never one other workspaces share, and Chrome closes a window left empty. Archived workspaces sit under **Archived** (the last 50) with their pin and color; clicking one, or choosing it in `⌘K`, brings it back with its tabs and resumes its conversation. **Clear all** on the Archived header forgets every one.

## Pop out

Hover a workspace and click the ↗ button (next to the ✕) to open its terminal in a window of its own, pinned to that workspace. It is a second view of the same session: the side panel keeps working, both type into one shell, and the terminal takes the size of whichever view you used last. Only the terminal and a bar with the workspace's name and status; the list, Git, Activity and Settings stay in the side panel. One window per workspace (clicking again brings it forward); it closes itself when the workspace is archived or its shell exits, and moves to the new terminal, as a tiled pane does, when the workspace is restarted or resumes another conversation.

## Side by side

Show two or more workspaces' terminals at once, as panes. In the side panel, right-click a workspace and choose **Show below current** (stacked) or **Show right of current** (side by side), or drag its row onto the terminal, where the edge nearest the drop decides: each pane has a header with the workspace's name and status, a **Duplicate** button and a close button (closing a pane never stops the workspace). Drag a pane's header onto any edge of another to rearrange, and drag the dividers to resize; double-click one to give every pane in its row or column the same size (two get half each, three a third). A divider can also be moved from the keyboard: Tab to it and press the arrow keys (Left and Right between panes side by side, Up and Down between stacked ones) to move it 5% at a time, or Home and End to take it as far as it goes; as with dragging, no pane goes under a tenth of its split. The pane you click into is the selected workspace, so the list highlight, `⌘I`, the next and previous workspace keys and the tab group follow it; picking a workspace from the list focuses its pane if it has one and never adds one; a workspace with no pane is shown on its own, and the panes come back when you pick one of theirs. Showing a workspace beside one that has no pane starts a separate group of panes (a 1×2 and a 2×1 can both be kept), and picking any workspace in a group brings that group back; a workspace is in one group at most, so moving it into another takes it out of the first. `Ctrl+Alt` with an arrow key moves focus between panes (`⌘⌥` arrows are Chrome's own tab switching). A workspace has one pane at most: adding one that is already open focuses it. Closing panes until one is left shows that workspace on its own again. The layouts are kept per window, through a reload or update of the extension and a restart of Chrome: they come back in whichever window their workspaces do, and also follow them when a window is closed or merged into another. The grid window's is kept too.

Each pane keeps at least 140px of height or 240px of width, whichever way the panel is split. When another pane would not fit, the panes open in the **grid window** instead (also **Open in grid window** in `⌘K`): a window of its own that tiles panes side by side, with nested splits, dividers and drag-to-rearrange on any edge. Its **+ Add workspace** button lists the workspaces not shown yet. Focusing a pane there selects its workspace but does not bring that workspace's Chrome window forward. One grid window; the panel hands it a layout and it follows.

Links opened from the side panel (in the terminal, a PR's chip or comments, a ticket button) open in the workspace in view, in its tab group, and a page already open there is brought forward instead.

**Duplicate** (a pane's button, a workspace's right-click menu, or `⌘K`) makes a new workspace with the same directory, model, Code Mode, color and open tabs (web pages only, up to 20), as a fresh claude session (not a fork of the conversation), named "<name> 2" (or one more than the number the name ends in: "app 2" becomes "app 3"), in the same window as its own tab group. It appears in a pane beside the original (with no room in the panel, the pair opens in the grid window).

## Appearance

Settings has **Theme** (system, dark or light), **Density** (comfortable or compact: every button, field and dropdown is 32px or 24px tall, and the padding of pages, cards, list rows and section headers, the gaps between cards, the room around stacked terminals and the dividers between them, and the loop strip above the terminal shrink with it); the terminal's colors follow the theme (its text, cursor, selection and all sixteen ANSI colors are the panel's own tokens, and a test fails if they drift from `base.css`), and the panel and its terminals scale with Chrome's zoom. The workspace list is keyboard-friendly: Tab into it, then `↑` `↓` (or `j` `k`), `Home`, `End`, `Enter` to open, `F2` to rename. The right-click menu opens from the keyboard too (the menu key, or `Shift+F10`, on a focused row), takes `↑` `↓`, `Home` and `End`, and `Esc` returns focus to the row. The Archived header opens with `Enter` or `Space`, and a two-click button (archive, discard, clear all) keeps keyboard focus while the view redraws, so its confirming press can be made from the keyboard.

## Find and links

`⌘F` (or `Ctrl+F`) opens a find box over the workspace terminal: it finds as you type, `Enter` steps to the next match, `Shift+Enter` to the previous, `Esc` closes it. `⌘I` (or `Ctrl+I`) puts the cursor back in the workspace terminal from anywhere in the panel, such as after clicking a file or a review request. A URL in either terminal is a link; click it to open it in a new tab.

## Collapse

`‹` shrinks the list to a narrow rail of workspace badges, with the terminal, system monitor, loops and settings buttons moved to its bottom, and one of the figures below them (the CPU, until you click it for the next); Activity, Source control, Files and Review requests are hidden until it is widened again. Rest the pointer on the rail and it widens over the terminal, which keeps its size, as Chrome's collapsed vertical tabs do: every badge and button stays where it is and its name appears to the right, and the rest of the [figures at the foot of the list](#system-monitor) come beside the one it shows. It narrows when the pointer leaves (a menu opened from it, or a name being typed, holds it open); **Expand list** opens the whole list for good.

The terminal, system monitor, loops, settings and **New workspace** buttons stay highlighted while their view is open, in the list or the rail; clicking one again closes its view.

Activity, Source control, Files and Review requests each fold to their header from the caret or a click anywhere on the header (its own buttons excepted), and stay as you left them.

## Command line

`cw` drives the helper from a terminal: `cw list`, `cw status <workspace>`, `cw new`, `cw focus`, `cw send`, `cw trigger <loop> [--pr <link>] [--standalone]` (see [Scheduled and triggered loops](#scheduled-and-triggered-loops); `--standalone` keeps what it makes from nesting under the workspace whose terminal runs it), `cw wait <workspace>` (blocks until Claude is waiting on you or has finished its turn, so a script can start work and carry on when it is done; exit code 2 when it times out), `cw rm` (archive), `cw archived` and `cw restore <workspace>`. A workspace is named by its id, ticket or name. `cw help` (or `--help`, `-h`) prints every command and exits 0; an unknown command prints it too, as an error. `npm link` in the project folder puts `cw` on your `PATH`; see [setup.md](setup.md#scripting-workspaces) for it and the HTTP API underneath.

## Limitations

- Claude in Chrome picks its own window, so a workspace's `claude` may open tabs elsewhere.
- Reloading the extension closes every side panel. The switch shortcuts reopen it, as does a key bound to _Open the workspace panel_.
