import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { PLAN_USAGE_FILE } from '../../shared/usage/plan-usage';
import { loopHold } from '../../shared/usage/loop-hold';
import { SAMPLE_INTERVAL_MS } from './store/resource-history';
import { activityFile, readActivity } from './claude/activity';
import { createAdmin } from './admin/admin';
import { defaultIsManaged, defaultRunShell, defaultSpawnDetached } from './admin/shell';
import { createApi } from './transport/api';
import { readConfigEdit, saveConfigEdit } from './platform/config-edit';
import { DATA_DIR, expandHome, folderAt, HOST, isDirectory, loadConfig, SESSIONS_DIR, PORT, SCROLLBACK_LIMIT } from './platform/config';
import { ControlHub } from './control/hub';
import {
  listWorkspaceSessions,
  interruptedSince,
  readSessionStatus,
  lastReply,
  lastTranscriptCwd,
  pruneSessions,
  sameStatuses,
  watchSessionStatus,
  type WorkspaceSession,
} from './claude/session-status';
import { writeHooksFile } from './claude/hooks-config';
import { writeZshStartupFiles } from './claude/shell-init';
import { readPlanUsage } from './claude/plan-usage';
import { GH_BRANCH_PR, GH_PR_CREATE, GH_PR_DETAILS, GH_PR_THREADS, GH_VIEWER, PR_THREADS_QUERY } from './git/pr-details';
import { readAllPrompts } from './store/prompts';
import { ReplyHistory } from './claude/reply-history';
import { readSlashCommands } from './claude/slash-commands';
import { readTemplatesFile } from './store/templates-file';
import { readLoopsFile } from './store/loops-file';
import { LoopEngine } from './loops/engine';
import { createRunStatus, RESUME_WAIT_MS } from './loops/run-status';
import { LoopHistoryStore } from './loops/history-store';
import { trimReply } from '../../shared/workspaces/loop-history';
import { createGitService } from './git/git';
import type { ReviewSource } from '../../shared/protocol/pull-requests';
import { createGh, newPullRequestUrl } from './git/gh';
import { codeModeDefault } from './claude/code-mode-default';
import { cachedFor, ConversationSearch, conversationSources } from './claude/conversation-search';
import { startSession, type StartSessionDeps } from './pty/start-session';
import { BY_HAND, LoopScheduler } from './loops/scheduler';
import { AutoTrigger, BY_PULL_REQUEST } from './loops/auto-trigger';
import { BY_INBOX, InboxTrigger } from './loops/inbox-trigger';
import { runCheck } from './loops/check-command';
import { prRunWorkspace } from './git/pr-workspace';
import { SeenStore } from './store/seen-store';
import { describeTrigger, moveLoopEntry, readLoopsState, saveLoopEntry, writeWatcherSettings } from './loops/loops-editor';
import { HistoryStore } from './store/history';
import { listRepos } from './git/repos';
import { GH_REVIEW_REQUESTS, ghOwnPrs, ghReviewedPrs, ghWatchedPrs } from './git/review-queries';
import { ReviewsPoller } from './git/reviews';
import { startServer } from './transport/server';
import { SessionManager } from './pty/session';
import { ScrollbackStore } from './pty/scrollback-store';
import { loadOrCreateToken } from './platform/token';
import { WorkspaceStore } from './store/workspace-store';
import { stampConsole } from './platform/log';
import { createSounds } from './platform/sound';
import { rotateLog } from './platform/log-rotation';
import { pruneUploads } from './transport/uploads';
import { errorMessage } from '../../shared/protocol/errors';

stampConsole();
// A crash's stack trace follows unstamped, so this line says when it happened.
process.on('uncaughtExceptionMonitor', (error) => console.error(`crashed: ${errorMessage(error)}`));
// A promise nobody caught would otherwise end the helper, and every terminal with it, over one failed request.
process.on('unhandledRejection', (reason) => console.error(`unhandled: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`));

const config = loadConfig();
const CONFIG_FILE = join(DATA_DIR, 'config.json');
const shell = process.env.SHELL ?? '/bin/zsh';
pruneUploads(join(DATA_DIR, 'uploads'));
const LOG_FILE = join(DATA_DIR, 'helper.log');
rotateLog(LOG_FILE);
// The agent can run for weeks, so the log is checked as well as at start.
setInterval(() => rotateLog(LOG_FILE), 60 * 60_000).unref();
// The folder exists before the first hook runs, so its changes can be watched from the start.
mkdirSync(SESSIONS_DIR, { recursive: true, mode: 0o700 });
pruneSessions(SESSIONS_DIR);
// Pruned daily too, for the same reason as the log; a longer list also slows every status read.
setInterval(
  () => {
    pruneSessions(SESSIONS_DIR);
    pruneUploads(join(DATA_DIR, 'uploads'));
  },
  24 * 60 * 60_000,
).unref();
const hooksFile = writeHooksFile(DATA_DIR);
// A claude started by hand in a workspace's shell gets the hooks through these.
const zshDir = hooksFile ? writeZshStartupFiles(DATA_DIR) : null;
if (!hooksFile) console.warn('status hooks are off: hooks/session-state.ts is missing or Node is older than 22.18');
const store = new WorkspaceStore(join(DATA_DIR, 'workspaces.json'));
// What each terminal showed when the helper last stopped, so a restart does not empty them.
const savedScrollback = new ScrollbackStore(join(DATA_DIR, 'scrollback'));
savedScrollback.prune();
const sessions = new SessionManager(SCROLLBACK_LIMIT, savedScrollback);
const auth = { token: loadOrCreateToken(DATA_DIR), allowedOrigins: [`chrome-extension://${config.extensionId}`] };

const readSessions = (): Map<string, WorkspaceSession> => readSessionStatus(SESSIONS_DIR, new Map(store.list().map((ws) => [ws.id, ws.cwd])));
let sessionState: Map<string, WorkspaceSession> = readSessions();
// Status as loops read it, and a loop waiting on the person read as needing input everywhere a status is.
const runStatus = createRunStatus({ session: (id) => sessionState.get(id), run: (id) => loops.get(id), workspaceIds: () => store.list().map((ws) => ws.id) });
/** The events of a workspace's current conversation, folded into turns. */
const activityOf = (id: string) => {
  const session = sessionState.get(id);
  return session ? readActivity(activityFile(SESSIONS_DIR, session.claudeSessionId)) : null;
};
// Set once the scheduler exists; the engine reports changes to it from then on.
let scheduleRuns: LoopScheduler | undefined;
const loopHistory = new LoopHistoryStore(join(DATA_DIR, 'loop-history.json'), console.log);
const loops = new LoopEngine({
  file: join(DATA_DIR, 'loop-runs.json'),
  loops: () => readLoopsFile(config.loopsFile),
  workspace: (id) => store.get(id),
  status: (id) => runStatus.hookStatus(id),
  activity: activityOf,
  error: (id) => sessionState.get(id)?.error ?? null,
  claudeStartedAt: (id) => sessionState.get(id)?.startedAt ?? null,
  stoppedByHand: (id, since) => interruptedSince(sessionState.get(id)?.transcriptPath ?? null, since),
  terminal: (id) => sessions.get(id),
  // A repeating step's check runs where its claude is (a worktree it moved into, say), as its terminal would run it.
  runCommand: (id, command) => runCheck(shell, command, workingDir(id) ?? store.get(id)?.cwd ?? config.defaultCwd),
  reply: (id, since) => {
    const transcript = sessionState.get(id)?.transcriptPath;
    return transcript ? lastReply(transcript, since) : null;
  },
  onChange: () => {
    control.broadcastLoops();
    // A run ending makes room for one a trigger queued.
    scheduleRuns?.check();
  },
  lastRun: (name) => scheduleRuns?.lastRun(name) ?? null,
  onStart: (name, at) => scheduleRuns?.recordStart(name, at),
  onEnd: (id, run, outcome) => {
    const startedAt = run.startedAt ?? run.sentAt;
    const session = sessionState.get(id);
    loopHistory.add({
      loop: run.loop,
      workspaceId: id,
      workspace: store.get(id)?.name ?? null,
      sessionId: session?.claudeSessionId ?? null,
      startedAt,
      endedAt: new Date().toISOString(),
      outcome,
      reply: trimReply(session?.transcriptPath ? lastReply(session.transcriptPath, startedAt) : null),
    });
    if (outcome === 'finished') control.send({ type: 'loopFinished', id, loop: run.loop });
  },
  log: console.log,
});
const { statuses, waiting } = runStatus;

const gh = createGh(shell);
// Your own PRs are searched in every repo you have configured, watched or not.
const ownRepos = [...new Set([...config.watchRepos, ...Object.keys(config.repoDirs)])];
// Each search with what it finds, which the loop triggers read from a PR's `found`.
const reviewSearches: [string, ReviewSource][] = [
  [GH_REVIEW_REQUESTS, 'requested'],
  ...(config.watchRepos.length ? [[ghWatchedPrs(config.watchRepos), 'watched'] as [string, ReviewSource]] : []),
  ...(ownRepos.length ? [[ghOwnPrs(ownRepos), 'own'] as [string, ReviewSource]] : []),
];
// gh exits non-zero when GraphQL reports an error for any PR, but its stdout still holds the rest.
const ghMergeStates = (query: string) => gh('gh api graphql -f query="$CW_QUERY"', { env: { CW_QUERY: query }, keepStdout: true });
const reviews = new ReviewsPoller(() => Promise.all(reviewSearches.map(([search]) => gh(search))), ghMergeStates, undefined, {
  // PRs you reviewed no longer match a review request, so they are looked for separately, in every repo.
  fetchReviewed: async () => [await gh(ghReviewedPrs)],
  sources: reviewSearches.map(([, source]) => source),
});
const prompts = () => readAllPrompts([config.promptsFile, ...config.promptsFiles]);
const templates = () => readTemplatesFile(config.templatesFile);
const prDetails = (url: string) => gh(GH_PR_DETAILS, { env: { CW_PR_URL: url } });

/** Where a workspace's claude last was: the worktree it moved into, else where it started. */
function workingDir(id: string): string | null {
  const session = sessionState.get(id);
  return (session?.transcriptPath && lastTranscriptCwd(session.transcriptPath)) || session?.cwd || null;
}

const sounds = createSounds({ dir: join(DATA_DIR, 'sounds') });

const admin = createAdmin({
  sounds,
  planUsage: () => readPlanUsage(join(DATA_DIR, PLAN_USAGE_FILE)),
  sessions,
  store,
  config,
  paths: {
    dataDir: DATA_DIR,
    uploadDir: join(DATA_DIR, 'uploads'),
    logFile: LOG_FILE,
    configFile: CONFIG_FILE,
    workspacesFile: join(DATA_DIR, 'workspaces.json'),
    hooksFile,
  },
  port: PORT,
  repoDir: resolve(import.meta.dirname, '..', '..'),
  commit: (() => {
    try {
      return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', timeout: 3000 }).trim();
    } catch {
      return null;
    }
  })(),
  // As the list reads them, so Settings says the same: a loop's gate needs you, and a turn that is over is finished.
  status: (id) => ({ status: statuses()[id] ?? null, waiting: waiting()[id] ?? null, claudeSessionId: sessionState.get(id)?.claudeSessionId ?? null }),
  transcript: (id) => sessionState.get(id)?.transcriptPath ?? null,
  // An archived workspace's transcript, for counting into the usage ledger if it was never counted while live.
  archived: () =>
    history.list().flatMap((entry) => {
      const transcript = entry.workspaceId ? sessionState.get(entry.workspaceId)?.transcriptPath : null;
      return entry.workspaceId && transcript ? [{ id: entry.workspaceId, name: entry.name, transcript }] : [];
    }),
  runShell: defaultRunShell(shell),
  spawnDetached: defaultSpawnDetached,
  isManaged: defaultIsManaged,
});
// Memory and CPU trends need readings between snapshots, which are only taken while Settings is open.
// A failing sample also stops the usage ledger from being kept current, so it is logged, not swallowed.
setInterval(() => void admin.sample().catch((error) => console.error(`sample failed: ${errorMessage(error)}`)), SAMPLE_INTERVAL_MS).unref();

const history = new HistoryStore(join(DATA_DIR, 'history.json'));
const conversationSearch = new ConversationSearch();
// Working out every workspace's transcripts reads the sessions folder; typing a query asks again on each pause, so the
// list is kept a little while (a conversation started meanwhile shows within that).
const searchSources = cachedFor(() => conversationSources(SESSIONS_DIR, store.list(), history.list()), 15_000);
// Workspaces an older version had archived are history now.
store.moveArchived((ws) => history.record(ws, ws.resume));
const branchPr = (cwd: string) => gh(GH_BRANCH_PR, { cwd, stderrAs: 'message' });

const createPr = async (cwd: string) =>
  newPullRequestUrl(await gh(GH_PR_CREATE, { cwd, timeoutMs: 60_000, maxBufferBytes: 1024 * 1024, stderrAs: 'last-line' }));

// gh exits non-zero when GraphQL reports an error but still prints the answer; the parser reads the message from it.
const prThreads = ({ owner, repo, number }: { owner: string; repo: string; number: string }) =>
  gh(GH_PR_THREADS, { env: { CW_QUERY: PR_THREADS_QUERY, CW_OWNER: owner, CW_REPO: repo, CW_NUMBER: number }, keepStdout: true, stderrAs: 'message' });

const git = createGitService();

// An earlier conversation picked for a workspace, used by its next start alone.
const resumeOverride = new Map<string, string>();
// Workspaces whose next start is a new conversation: one switched between Code Mode on and off.
const freshStart = new Set<string>();
const seen = new SeenStore(join(DATA_DIR, 'seen.json'), console.log);
const replyHistory = new ReplyHistory(join(homedir(), '.claude', 'history.jsonl'), console.log);
const control = new ControlHub({
  store,
  sessions,
  // A getter, so a save from Settings reaches the next workspace.
  get defaultCwd() {
    return config.defaultCwd;
  },
  statuses,
  waiting,
  reviews,
  prompts,
  loops,
  slashCommands: (cwd) => readSlashCommands(cwd, join(homedir(), '.claude')),
  usualReplies: (sessionId, id) =>
    replyHistory.after(sessionId, (since) => {
      const transcript = sessionState.get(id)?.transcriptPath;
      return transcript ? lastReply(transcript, since) : null;
    }),
  replyWording: (said) => replyHistory.wording(said),
  templates,
  prDetails,
  prThreads,
  branchPr,
  viewer: async () => (await gh(GH_VIEWER, { stderrAs: 'message' })).trim(),
  createPr,
  repoDirs: config.repoDirs,
  repos: () => listRepos(config.repoRoots),
  git,
  admin,
  loopsEditor: {
    read: () => ({
      path: config.loopsFile,
      ...readLoopsState(config.loopsFile),
      next: scheduler.upcoming(),
      queued: scheduler.queued(),
      history: loopHistory.all(),
      repos: Object.entries(config.repoDirs).flatMap(([repo, dir]) => (isDirectory(dir) ? [repo] : [])),
      held: scheduler.held(),
    }),
    save: (previous, entry, version) => saveLoopEntry(config.loopsFile, previous, entry, version),
    move: (name, before, version) => moveLoopEntry(config.loopsFile, name, before, version),
    trigger: (name, pr) => {
      try {
        return describeTrigger(name, scheduler.trigger(name, BY_HAND, pr ?? null));
      } catch (error) {
        return { ok: false, message: errorMessage(error) };
      }
    },
    cancel: (name) => (scheduler.cancel(name) ? { ok: true, message: `"${name}" no longer waits.` } : { ok: false, message: `"${name}" was not waiting.` }),
    forgetSeen: (key) =>
      seen.forget(key)
        ? { ok: true, message: 'Forgot the posts it handled; its next check acts on what it finds.' }
        : { ok: true, message: 'It had no handled posts to forget.' },
    writeWatcherSettings: (cwd, key, names, prNames) => {
      try {
        return writeWatcherSettings(
          expandHome(cwd),
          key,
          names,
          readLoopsFile(config.loopsFile).map((loop) => loop.name),
          prNames,
        );
      } catch (error) {
        return { ok: false, message: errorMessage(error) };
      }
    },
  },
  configEdit: {
    read: () => readConfigEdit(CONFIG_FILE, config),
    save: (values, promptsText) => saveConfigEdit(CONFIG_FILE, config, values, promptsText),
  },
  history,
  resumeId: (id) => sessionState.get(id)?.claudeSessionId ?? store.get(id)?.resume ?? null,
  pastSessions: (id) => listWorkspaceSessions(SESSIONS_DIR, id, store.get(id)?.cwd ?? null),
  resumeWith: (id, sessionId) => {
    freshStart.delete(id);
    resumeOverride.set(id, sessionId);
    sessions.remove(id);
  },
  startFresh: (id) => {
    resumeOverride.delete(id);
    freshStart.add(id);
    sessions.remove(id);
  },
  transcriptPath: (id) => sessionState.get(id)?.transcriptPath ?? null,
  codeModeDefault: () => codeModeDefault(join(homedir(), '.claude', 'settings.json')),
  workingDir,
  activity: activityOf,
  searchConversations: (query) => conversationSearch.search(query, searchSources()),
  playSound: (sound) => sounds.play(sound),
});
reviews.onChange(() => control.broadcastState());
// An archived workspace takes its run with it.
store.onChange(() => loops.check());
// Runs kept from before a restart are looked at once everything they read is in place.
loops.check();
reviews.start(config.reviewPollMinutes * 60_000);
const stopWatching = watchSessionStatus(SESSIONS_DIR, () => {
  const previous = sessionState;
  sessionState = readSessions();
  // A turn ending is what moves a loop on. Before the state goes out, so an error a loop will wait out is not told as one for the person.
  loops.check();
  // Every tool call touches the folder, but `state` only carries each status and what it waits on.
  if (!sameStatuses(previous, sessionState)) control.broadcastState();
  control.pushActivity();
  for (const [id, { browserAt, compactedAt }] of sessionState) {
    const before = previous.get(id);
    if (browserAt !== null && browserAt !== before?.browserAt) control.send({ type: 'browser', id, at: browserAt });
    // Only of a session that was already being read, so a helper that starts does not tell of a compaction long past.
    if (before && compactedAt !== null && compactedAt !== before.compactedAt) control.send({ type: 'compacted', id, at: compactedAt });
  }
});

// Built for each start, so settings saved since (the default model, say) apply to it.
const sessionDeps = (): StartSessionDeps => ({
  shell,
  defaultCwd: config.defaultCwd,
  home: homedir(),
  defaultModel: config.defaultModel,
  claudeCommand: config.claudeCommand,
  claudeArgs: config.claudeArgs,
  hooksFile,
  binDir: resolve(import.meta.dirname, '..', '..', 'bin', 'shims'),
  zshDir,
  store,
  sessions,
  resumeOverride,
  freshStart,
  claudeSessionId: (workspaceId) => sessionState.get(workspaceId)?.claudeSessionId ?? null,
  workingDir,
  log: console.log,
});
/** Starts the terminal asked for; a loop run there waits for its claude to be up. */
function startTerminal(id: string): ReturnType<typeof startSession> {
  if (loops.get(id)) {
    runStatus.markResuming(id);
    // Nothing else would look again at a run whose claude never reports its start.
    setTimeout(() => loops.check(), RESUME_WAIT_MS + 1000).unref();
  }
  return startSession(id, sessionDeps());
}
/** Starts a workspace's claude when nothing is running it, for a loop run with no panel open. */
function launch(id: string): void {
  const running = sessions.get(id);
  if (running && !running.exited) return;
  if (running) sessions.remove(id);
  startTerminal(id);
}
/** Why scheduled and triggered loop runs wait for plan usage to drop; read each time, so a limit saved from Settings applies at once. */
const loopHeld = () => loopHold(readPlanUsage(join(DATA_DIR, PLAN_USAGE_FILE)), config.loopUsageLimit);
const prState = async (url: string) => (await gh('gh pr view "$CW_PR_URL" --json state --jq .state', { env: { CW_PR_URL: url } })).trim();
const scheduler = new LoopScheduler({
  file: join(DATA_DIR, 'loop-schedule.json'),
  loops: () => readLoopsFile(config.loopsFile),
  engine: loops,
  maxRuns: () => config.maxLoopRuns,
  held: loopHeld,
  workspaces: store,
  // A getter on the config, so a save from Settings reaches the next run.
  defaultCwd: () => config.defaultCwd,
  prWorkspace: (url) => prRunWorkspace(url, { reviews: reviews.state().items, repoDirs: config.repoDirs, defaultCwd: config.defaultCwd }),
  prState,
  folder: folderAt,
  launch,
  restart: (id, prompt) => {
    runStatus.markRestarting(id);
    if (prompt !== null) store.setPrompt(id, prompt);
    resumeOverride.delete(id);
    freshStart.add(id);
    sessions.remove(id);
    launch(id);
    // A panel showing the workspace attaches to the new terminal, as it does after its own new conversation.
    control.send({ type: 'sessionReset', id });
  },
  status: runStatus.hookStatus,
  waiting: (id) => sessionState.get(id)?.waiting ?? null,
  log: console.log,
});
scheduleRuns = scheduler;
// A loop's `on` starts it for pull request events the review poll finds, as `cw trigger --pr` would.
const autoTrigger = new AutoTrigger({
  loops: () => readLoopsFile(config.loopsFile),
  reviews: () => reviews.state(),
  hasFolder: (repo) => {
    const dir = config.repoDirs[repo];
    return dir !== undefined && isDirectory(dir);
  },
  hasWorkspace: (pr) => store.list().some((ws) => ws.pr === pr),
  seen,
  trigger: (loop, pr) => scheduler.trigger(loop, BY_PULL_REQUEST, pr),
  log: console.log,
  held: loopHeld,
});
reviews.onChange(() => autoTrigger.check());
// A loop's `inbox` starts it when a file lands there, for a flow that can reach a synced folder but not the helper.
const inboxTrigger = new InboxTrigger({
  loops: () => readLoopsFile(config.loopsFile),
  folder: folderAt,
  trigger: (loop) => scheduler.trigger(loop, BY_INBOX),
  log: console.log,
});

const server = await startServer({
  host: HOST,
  port: PORT,
  auth,
  sessions,
  control,
  uploadDir: join(DATA_DIR, 'uploads'),
  api: createApi({
    auth,
    store,
    control,
    sessions,
    get defaultCwd() {
      return config.defaultCwd;
    },
    statuses,
    waiting,
    history,
    reviews,
    repoDirs: config.repoDirs,
    git,
    loops,
    scheduler,
    seen,
    prState,
  }),
  onUnknownSession: startTerminal,
});

console.log(`chrome-workspaces helper on ${HOST}:${server.port} for extension ${config.extensionId}`);
// Once the server is up, since a run it starts may be attached to at once.
scheduler.start();
inboxTrigger.start();
// A run with a step under way goes on without waiting for its workspace to be opened; one waiting on the person waits for them.
for (const [id, run] of Object.entries(loops.runs())) {
  if (run.state !== 'running' && run.state !== 'ready') continue;
  try {
    launch(id);
  } catch (error) {
    console.error(`loop: could not start ${id} again for ${run.loop}: ${errorMessage(error)}`);
  }
}
for (const problem of config.problems) console.warn(`config: ${problem}`);

function shutdown(signal: NodeJS.Signals): void {
  const running = sessions.list().filter((session) => !session.exited).length;
  console.log(`stopping on ${signal}, ending ${running} terminal${running === 1 ? '' : 's'}`);
  stopWatching();
  scheduler.stop();
  inboxTrigger.stop();
  loops.close();
  reviews.stop();
  try {
    sessions.saveAll();
  } catch (error) {
    console.error(`could not save scrollback: ${errorMessage(error)}`);
  }
  sessions.killAll();
  // A request still in flight (a `gh pr create`, say) must not keep the helper from stopping: launchd would only kill it later.
  setTimeout(() => process.exit(0), 5000).unref();
  void server.close().then(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
