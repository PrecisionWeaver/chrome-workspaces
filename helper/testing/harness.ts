import type { Loop } from '../../shared/workspaces/loops';
import type { Template } from '../../shared/workspaces/templates';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { git as runGit } from './git';
import { PROTOCOL, TOKEN_PROTOCOL_PREFIX, type ControlToClient } from '../../shared/protocol/protocol';
import type { ConversationHit, PastSession, Prompt, Repo, SlashCommand, WaitingOn, WorkspaceStatus } from '../../shared/protocol/workspace';
import type { ReviewRequest } from '../../shared/protocol/pull-requests';
import { createApi } from '../src/transport/api';
import { readActivity } from '../src/claude/activity';
import { type AdminService, createAdmin } from '../src/admin/admin';
import { ControlHub } from '../src/control/hub';
import { LoopEngine } from '../src/loops/engine';
import { BY_HAND, LoopScheduler } from '../src/loops/scheduler';
import { prRunWorkspace } from '../src/git/pr-workspace';
import { SeenStore } from '../src/store/seen-store';
import { describeTrigger } from '../src/loops/loops-editor';
import { createGitService } from '../src/git/git';
import { createSounds } from '../src/platform/sound';
import { readProcesses, subtree } from '../src/platform/system';
import { HistoryStore } from '../src/store/history';
import { startServer, type RunningServer } from '../src/transport/server';
import { SessionManager } from '../src/pty/session';
import { WorkspaceStore } from '../src/store/workspace-store';

export const ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
export const TOKEN = 'a'.repeat(64);

export interface Harness {
  server: RunningServer;
  store: WorkspaceStore;
  sessions: SessionManager;
  admin: AdminService;
  control: ControlHub;
  history: HistoryStore;
  defaultCwd: string;
  statuses: Record<string, WorkspaceStatus>;
  /** What each waiting workspace waits on, by id. */
  waiting: Record<string, WaitingOn>;
  /** What GitHub says of each pull request (`OPEN`, `MERGED`, `CLOSED`), by url; one not listed is open. */
  prStates: Record<string, string>;
  /** What the fake review poller reports; tests push into it. */
  reviews: ReviewRequest[];
  reviewRefreshes: number;
  prompts: Prompt[];
  /** When set, reading prompts fails with this message. */
  promptsError: string | null;
  /** What the fake reader finds in each directory; tests set it. */
  slashCommands: Record<string, SlashCommand[]>;
  /** What usually comes next in each claude session; tests set it. */
  usualReplies: Record<string, string[]>;
  /** The newest prompt of each claude session; tests set it. */
  newestPrompts: Record<string, { key: string; at: number }>;
  teamTemplates: Template[];
  templatesError: string | null;
  /** What the loops file holds; tests set it. */
  loopsFile: Loop[];
  /** What the Loops view saved: `[previous, entry]`. */
  loopSaves: [string | null, unknown][];
  loopMoves: [string, string | null][];
  /** The engine, with no settling time, so a test can move a run on by calling `check`. */
  loops: LoopEngine;
  /** Starts loops on a trigger; nothing ticks it, so a test calls `tick`. */
  scheduler: LoopScheduler;
  /** Workspaces whose claude the scheduler asked to start. */
  launched: string[];
  /** Workspaces the scheduler started again in a new conversation, with the first message. */
  restarted: [string, string | null][];
  /** How many runs may work at once; tests set it. */
  maxLoopRuns: number;
  /** Why automatic loop runs are held for plan usage; tests set it. */
  loopHeld: string | null;
  repoDirs: Record<string, string>;
  repos: Repo[];
  /** Where each workspace's claude reports working, by workspace id. */
  workingDirs: Record<string, string>;
  /** Commands the admin service started detached, instead of running them. */
  spawned: string[];
  /** The folder the fake admin updates; null means it is not a git checkout. */
  repoDir: string | null;
  /** What the fake review-threads query returns; null makes it fail. */
  prThreadsJson: string | null;
  prThreadRequests: string[];
  /** What the fake `gh pr view` for a branch returns; null means the branch has no pull request. */
  branchPrJson: string | null;
  /** What the fake `gh pr create` answers with; null makes it fail. */
  createdPrUrl: string | null;
  /** The claude session each workspace is on, by id, for restoring. */
  resumeIds: Record<string, string>;
  pastSessions: Record<string, PastSession[]>;
  /** `[workspace id, session id]` for each resume asked for. */
  resumed: [string, string][];
  startedFresh: string[];
  codeModeDefault: boolean;
  /** The claude transcript of each workspace, by id, for token counts. */
  transcripts: Record<string, string>;
  /** Event files by workspace, read as the helper reads them. */
  activityFiles: Record<string, string>;
  /** Workspaces archived since their session was last counted, as the helper still knows their transcripts. */
  archived: { id: string; name: string; transcript: string }[];
  /** Whether the fake launchd manages the helper. */
  managed: boolean;
  /** Where uploads, the log and the data folder are for admin tests. */
  dataDir: string;
  /** What the fake `gh pr view` returns; null makes it fail with "gh failed". */
  prDetailsJson: string | null;
  prDetailsRequests: string[];
  /** What a conversation search finds; null makes it throw. */
  conversationHits: ConversationHit[] | null;
  conversationQueries: string[];
  /** The sounds asked for, instead of playing them. */
  playedSounds: string[];
  url(path: string): string;
  close(): Promise<void>;
}

export async function startHarness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'cw-harness-'));
  const defaultCwd = mkdtempSync(join(tmpdir(), 'cw-cwd-'));
  const store = new WorkspaceStore(join(dir, 'workspaces.json'));
  const sessions = new SessionManager(10_000);
  const fakes = {
    configProblems: [] as string[],
    statuses: {} as Record<string, WorkspaceStatus>,
    waiting: {} as Record<string, WaitingOn>,
    prStates: {} as Record<string, string>,
    reviews: [] as ReviewRequest[],
    reviewRefreshes: 0,
    prompts: [] as Prompt[],
    promptsError: null as string | null,
    slashCommands: {} as Record<string, SlashCommand[]>,
    usualReplies: {} as Record<string, string[]>,
    newestPrompts: {} as Record<string, { key: string; at: number }>,
    playedSounds: [] as string[],
    teamTemplates: [] as Template[],
    templatesError: null as string | null,
    loopsFile: [] as Loop[],
    loopSaves: [] as [string | null, unknown][],
    loopMoves: [] as [string, string | null][],
    launched: [] as string[],
    restarted: [] as [string, string | null][],
    maxLoopRuns: 3,
    loopHeld: null as string | null,
    repoDirs: {} as Record<string, string>,
    repos: [] as Repo[],
    workingDirs: {} as Record<string, string>,
    spawned: [] as string[],
    repoDir: null as string | null,
    prThreadsJson: null as string | null,
    prThreadRequests: [] as string[],
    branchPrJson: null as string | null,
    createdPrUrl: null as string | null,
    resumeIds: {} as Record<string, string>,
    pastSessions: {} as Record<string, PastSession[]>,
    resumed: [] as [string, string][],
    startedFresh: [] as string[],
    codeModeDefault: false,
    transcripts: {} as Record<string, string>,
    /** Event files by workspace, read as the helper reads them. */
    activityFiles: {} as Record<string, string>,
    archived: [] as { id: string; name: string; transcript: string }[],
    managed: true,
    dataDir: dir,
    prDetailsJson: null as string | null,
    prDetailsRequests: [] as string[],
    conversationHits: [] as ConversationHit[] | null,
    conversationQueries: [] as string[],
  };
  const prDetails = async (url: string) => {
    fakes.prDetailsRequests.push(url);
    if (fakes.prDetailsJson === null) throw new Error('gh failed');
    return fakes.prDetailsJson;
  };
  const reviews = {
    state: () => ({ items: fakes.reviews, error: null, fetchedAt: null, refreshing: false }),
    refresh: async () => {
      fakes.reviewRefreshes++;
    },
  };
  const prompts = () => {
    if (fakes.promptsError) throw new Error(fakes.promptsError);
    return fakes.prompts;
  };
  const templates = () => {
    if (fakes.templatesError) throw new Error(fakes.templatesError);
    return fakes.teamTemplates;
  };
  const statuses = () => fakes.statuses;
  const waiting = () => fakes.waiting;
  const admin = createAdmin({
    // Nothing is played, and a file is audio unless it says otherwise.
    sounds: createSounds({
      dir: join(dir, 'sounds'),
      run: (_command, args, done) => {
        done(readFileSync(args.at(-1) as string, 'utf8') === 'not audio' ? new Error('no') : null);
        return { kill: () => {} };
      },
    }),
    sessions,
    store,
    config: {
      extensionId: 'abcdefghijklmnopabcdefghijklmnop',
      defaultCwd,
      promptsFile: '/p.md',
      defaultModel: null,
      limits: { memoryWarnMb: 4096, idleServerHours: 4 },
      pricing: { opus: { input: 10, output: 50 } },
      jiraBaseUrl: null,
      repoRoots: [],
      repoDirs: {},
      watchRepos: [],
      claudeCommand: 'claude',
      promptsFiles: ['/team/prompts.md'],
      templatesFile: '/team/templates.json',
      loopsFile: '/team/loops.json',
      maxLoopRuns: 3,
      loopUsageLimit: 80,
      reviewPollMinutes: 2,
      claudeArgs: ['--permission-mode', 'acceptEdits'],
      problems: fakes.configProblems,
    },
    paths: {
      dataDir: dir,
      uploadDir: join(dir, 'uploads'),
      logFile: join(dir, 'helper.log'),
      configFile: join(dir, 'config.json'),
      workspacesFile: join(dir, 'workspaces.json'),
      hooksFile: join(dir, 'hooks.json'),
    },
    port: 4178,
    // Read when used, so a test can point the admin service at a repository after it starts.
    get repoDir() {
      return fakes.repoDir;
    },
    commit: 'abc1234',
    status: (id) => ({ status: fakes.statuses[id] ?? null, waiting: fakes.waiting[id] ?? null, claudeSessionId: null }),
    transcript: (id) => fakes.transcripts[id] ?? null,
    archived: () => fakes.archived,
    runShell: async (command) => ({ output: `ran: ${command}`, ok: true }),
    spawnDetached: (command) => fakes.spawned.push(command),
    isManaged: async () => fakes.managed,
  });
  const git = createGitService();
  const history = new HistoryStore(join(dir, 'history.json'));
  const loops = new LoopEngine({
    file: join(dir, 'loop-runs.json'),
    loops: () => fakes.loopsFile,
    workspace: (id) => store.get(id),
    status: (id) => fakes.statuses[id] ?? null,
    activity: (id) => (fakes.activityFiles[id] ? readActivity(fakes.activityFiles[id]) : null),
    terminal: (id) => sessions.get(id),
    onChange: () => {
      control.broadcastLoops();
      scheduler?.check();
    },
    lastRun: (name) => scheduler?.lastRun(name) ?? null,
    onStart: (name, at) => scheduler?.recordStart(name, at),
    settleMs: 0,
    submitDelayMs: 0,
  });
  const scheduler: LoopScheduler = new LoopScheduler({
    file: join(dir, 'loop-schedule.json'),
    loops: () => fakes.loopsFile,
    engine: loops,
    maxRuns: () => fakes.maxLoopRuns,
    held: () => fakes.loopHeld,
    workspaces: store,
    defaultCwd: () => defaultCwd,
    prWorkspace: (url) => prRunWorkspace(url, { reviews: fakes.reviews, repoDirs: fakes.repoDirs, defaultCwd }),
    folder: (path) => (path === '/nowhere' ? null : path),
    launch: (id) => void fakes.launched.push(id),
    restart: (id, prompt) => void fakes.restarted.push([id, prompt]),
    status: (id) => fakes.statuses[id] ?? null,
    waiting: (id) => fakes.waiting[id] ?? null,
  });
  const control = new ControlHub({
    store,
    sessions,
    defaultCwd,
    statuses,
    waiting,
    reviews,
    prompts,
    slashCommands: (cwd) => fakes.slashCommands[cwd] ?? [],
    usualReplies: (sessionId) => fakes.usualReplies[sessionId] ?? [],
    newestPrompt: (sessionId) => fakes.newestPrompts[sessionId] ?? null,
    replyWording: (said) => (said.test('merged') ? 'I merged it' : null),
    repliesDelayMs: 0,
    playSound: (sound) => void fakes.playedSounds.push(sound),
    templates,
    loops,
    prDetails,
    prThreads: async (parts) => {
      fakes.prThreadRequests.push(`${parts.owner}/${parts.repo}#${parts.number}`);
      if (fakes.prThreadsJson === null) throw new Error('gh failed');
      return fakes.prThreadsJson;
    },
    branchPr: async () => {
      if (fakes.branchPrJson === null) throw new Error('no pull requests found for branch "x"');
      return fakes.branchPrJson;
    },
    createPr: async () => {
      if (fakes.createdPrUrl === null) throw new Error('gh: a pull request for branch "x" already exists');
      return fakes.createdPrUrl;
    },
    repoDirs: fakes.repoDirs,
    repos: () => fakes.repos,
    git,
    admin,
    loopsEditor: {
      read: () => ({
        path: '/team/loops.json',
        loops: fakes.loopsFile,
        version: 'v1',
        skipped: 0,
        next: scheduler.upcoming(),
        queued: scheduler.queued(),
        history: {},
        held: scheduler.held(),
      }),
      save: (previous, entry, version) => {
        if (version !== 'v1') return { ok: false, message: 'The loops file changed since this was opened.' };
        fakes.loopSaves.push([previous, entry]);
        return { ok: true, message: 'Saved.' };
      },
      move: (name, before, version) => {
        if (version !== 'v1') return { ok: false, message: 'The loops file changed since this was opened.' };
        fakes.loopMoves.push([name, before]);
        return { ok: true, message: 'Moved.' };
      },
      trigger: (name, pr) => describeTrigger(name, scheduler.trigger(name, BY_HAND, pr ?? null)),
      cancel: (name) => ({ ok: scheduler.cancel(name), message: name }),
      forgetSeen: () => ({ ok: true, message: 'Forgot.' }),
      writeWatcherSettings: () => ({ ok: true, message: 'Allowed.' }),
    },
    configEdit: {
      read: () => ({
        values: { defaultCwd: '', defaultModel: '', claudeCommand: '', promptsFile: '', loopUsageLimit: '' },
        promptsPath: join(dir, 'prompts.md'),
        prompts: null,
      }),
      save: () => ({ ok: true, message: 'Saved.' }),
    },
    history,
    resumeId: (id) => fakes.resumeIds[id] ?? null,
    pastSessions: (id) => fakes.pastSessions[id] ?? [],
    resumeWith: (id, sessionId) => void fakes.resumed.push([id, sessionId]),
    startFresh: (id) => void fakes.startedFresh.push(id),
    transcriptPath: (id) => fakes.transcripts[id] ?? null,
    codeModeDefault: () => fakes.codeModeDefault,
    workingDir: (id) => fakes.workingDirs[id] ?? null,
    activity: (id) => (fakes.activityFiles[id] ? readActivity(fakes.activityFiles[id]) : null),
    searchConversations: async (query) => {
      fakes.conversationQueries.push(query);
      if (fakes.conversationHits === null) throw new Error('search failed');
      return fakes.conversationHits;
    },
  });
  const auth = { token: TOKEN, allowedOrigins: [ORIGIN] };
  const server = await startServer({
    host: '127.0.0.1',
    port: 0,
    auth,
    sessions,
    control,
    api: createApi({
      auth,
      store,
      control,
      sessions,
      defaultCwd,
      statuses,
      waiting,
      history,
      waitPollMs: 10,
      reviews,
      repoDirs: fakes.repoDirs,
      git,
      loops,
      scheduler,
      seen: new SeenStore(join(dir, 'seen.json')),
      prState: async (url) => fakes.prStates[url] ?? 'OPEN',
    }),
  });
  return Object.assign(fakes, {
    server,
    store,
    sessions,
    admin,
    control,
    history,
    loops,
    scheduler,
    defaultCwd,
    url: (path: string) => `http://127.0.0.1:${server.port}${path}`,
    close: async () => {
      loops.close();
      await server.close();
      sessions.killAll();
    },
  });
}

export function connectControl(h: Harness): { ws: WebSocket; messages: ControlToClient[] } {
  const ws = new WebSocket(`ws://127.0.0.1:${h.server.port}/control`, [PROTOCOL, `${TOKEN_PROTOCOL_PREFIX}${TOKEN}`], { origin: ORIGIN });
  const messages: ControlToClient[] = [];
  ws.on('message', (raw) => messages.push(JSON.parse(raw.toString()) as ControlToClient));
  return { ws, messages };
}

export function opened(ws: WebSocket): Promise<void> {
  return new Promise((resolve) => ws.on('open', () => resolve()));
}

/** Starts a workspace whose shell runs a long sleep, so there is a process tree beneath it. */
export async function startWorkspaceWithSleep(h: Harness, name: string) {
  const workspace = h.store.create({ name, cwd: h.defaultCwd });
  const session = h.sessions.create({ id: workspace.id, command: '/bin/sh', args: ['-c', 'sleep 300 & wait'], cwd: h.defaultCwd });
  // The shell forks its sleep a moment after it starts.
  for (let i = 0; i < 100 && subtree(await readProcesses(), session.pid!).length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  return { workspace, session };
}

/** A small git repository with two commits on `main`, for tests that need a real one. */
export function gitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cw-repo-'));
  const git = (...args: string[]) => runGit(dir, ...args);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n');
  git('commit', '-qam', 'second');
  return dir;
}
