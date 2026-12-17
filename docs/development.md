# Development

## Commands

```bash
npm test                  # vitest, ~1,500 tests: real git repos and pty sessions, and a fake chrome.* with happy-dom for the extension
npm run test:coverage     # the same, with a coverage floor (vitest.config.ts); CI runs this
npm run typecheck         # tsc --noEmit, covers shared, helper, extension, scripts
npm run format            # Biome formatter
npm run check             # Biome format and lint (CI); `npm run lint` for lint alone
npm run doctor            # checks the local install end to end
npm run build:extension   # esbuild into extension/dist; reload the extension at chrome://extensions
npm run helper            # run in the foreground (stop the agent first)
npm run agent:restart     # restart the launchd helper; ends every open terminal
```

Run `format`, `check`, `typecheck`, `test:coverage` and `build:extension` before committing. Extension-only changes need a reload in Chrome and no helper restart; helper changes need `agent:restart`.

## Workflow

- Work on a feature branch (`feat/...`, `fix/...`, `chore/...`), open a pull request, and merge it on GitHub once CI passes. Do not commit on `main`, and do not push to it: it takes changes only through a merged pull request, release commits included ([releasing.md](releasing.md)). A repository ruleset enforces this: `main` needs a pull request whose `check` job (ci.yml) passed, merges by squash only, and refuses force-pushes and deletion. Merged branches are deleted on GitHub automatically.
- Commit when asked; push and merge when asked. Delete merged branches once the user agrees.
- Fill in the pull request template. **What and why** says what changed and the problem it solves, problem first. **Screenshots** is the visual proof: every change a person can see, in the panel at side-panel width (about 400px), light and dark, with a before beside the after when something moved or was restyled. Take them from the real extension, or from the view's real markup and `panel.css` rendered at that width, and say which. Show placeholder data (`acme/app`, `PROJ-123`), never real repos, tickets, chats or people: the repository is public. `npm run pr-screenshots -- <pr-number> <image>...` commits the images to the `pr-screenshots` branch, in a folder for the pull request, without touching your checkout, and prints the Markdown to paste; the links name that commit, so a later upload never changes an older description. A change with nothing to see says so in one line.
- `.github/workflows/ci.yml` runs the Biome check, typecheck, tests with coverage and the build on Linux (GitHub's macOS runners are scarce, and nothing here needs one: launchd and `plutil` are mocked or skipped off macOS, so run `npm run test:coverage` on your Mac too before committing), on every pull request and every push to `main`; a newer push to a branch cancels its older run, never one on `main`; `release.yml`, also on Linux, runs the same checks again when a merge to `main` has a version that is not tagged yet, before it tags the release. CodeQL (GitHub's default setup, configured in the repository settings rather than a workflow file) also scans every pull request, and Dependabot opens security fixes as soon as an advisory lands, besides its monthly updates.
- To release, see [releasing.md](releasing.md).

## Conventions

- Add or change a message in `shared/protocol/protocol.ts` first (the data it carries goes in the file beside it for its domain: `workspace.ts`, `system.ts`, `git.ts`, `pull-requests.ts`); both sides then type-check against it. Validate incoming control messages in `helper/src/control/messages.ts` (`isControlToHelper`, `isAdminAction`); `messages.test.ts` holds one valid sample of every message, typed so that a new one does not compile until it has a sample, and fails until the validator accepts it.
- Folders group code by purpose (the table in [architecture.md](architecture.md)). A new module goes in the folder for what it is for; in `shared/`, pick the bucket it belongs to and use `lib/` only for code with no domain of its own. No `index.ts` barrels: import the file.
- Every module has its test beside it, `foo.ts` and `foo.test.ts`. Put pure logic in `shared/` or a small module with its own test, not inside `panel.ts` or `control/hub.ts`. Helpers that tests share go in `helper/testing/` or `extension/testing/`, never beside source.
- Helper tests use real temp git repos and the `helper/testing/harness.ts` / `wait-for.ts` utilities; prefer those to mocks.
- Extension tests call `installChrome()` from `extension/testing/chrome-mock.ts`, an in-memory `chrome.tabs`, `tabGroups`, `windows`, `storage` and the events and smaller APIs the code uses. It keeps real state, so assert on the resulting tabs and groups, not on calls, and fire events with `fake.events.*.emit`. Tests of views start the file with `// @vitest-environment happy-dom`, load the shipped markup with `loadPanelHtml()` (so ids match `panel.html`), and call `isolateDocumentListeners()` because views never remove their `document` listeners. xterm and `app/helper-client` are replaced with `vi.mock`. Fixtures are in `extension/testing/fixtures.ts`, and `git-fixtures.ts` beside it mounts the git pane for its tests. Extend the fake when code uses an API it lacks. It models Chrome's behaviour only as far as a test needed, so a pass is not a substitute for trying it in Chrome.
- UI: reuse the shared styles (`.section-header`, `.icon-btn`, the `select` rule, the top-bar button rule). Colours come from CSS variables so the light theme works. Keep icon sizes and header buttons identical across sections.
- Comments say why, not what. Match the surrounding style.

## Gotchas

- macOS sed is BSD sed; prefer small Python or Node edits for multi-line changes.
- `docs/features.md` and `docs/configuration.md` document every feature and config key; update them with the feature. The README stays high level.
- Most UI can only be verified in Chrome. Say so when it was not looked at.
- Never put real company, ticket or user names in tests or fixtures (`acme/app`, `PROJ-123`, `/Users/me`).
