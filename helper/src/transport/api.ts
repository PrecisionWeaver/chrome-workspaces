import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAbsolute } from 'node:path';
import { isBranchName } from '../../../shared/workspaces/branch-name';
import { MAX_PROMPT_LENGTH } from '../../../shared/protocol/protocol';
import type { WaitingOn, WorkspaceStatus } from '../../../shared/protocol/workspace';
import { tokenMatches, type AuthPolicy } from './auth';
import { isDirectory } from '../platform/config';
import { asPaste, MAX_PASTE_LENGTH } from '../pty/paste';
import type { ControlHub, ReviewSource } from '../control/hub';
import type { GitService } from '../git/git';
import type { LoopService } from '../loops/engine';
import type { LoopScheduler } from '../loops/scheduler';
import { MAX_SEEN_ID, MAX_SEEN_IDS, SEEN_KEY, type SeenStore } from '../store/seen-store';
import { MAX_LOOP_NAME } from '../../../shared/workspaces/loops';
import { DEFAULT_SCREEN_LINES, KEYS, MAX_KEYS, MAX_SCREEN_LINES } from '../../../shared/sessions/screen';
import { screenText } from '../pty/screen';
import { isPullRequestUrl, prWorkspace } from '../git/pr-workspace';
import type { SessionManager } from '../pty/session';
import type { HistoryStore } from '../store/history';
import type { WorkspaceStore } from '../store/workspace-store';
import { errorMessage } from '../../../shared/protocol/errors';

const KEY_GAP_MS = 50;

export interface ApiOptions {
  auth: AuthPolicy;
  store: WorkspaceStore;
  control: ControlHub;
  sessions: SessionManager;
  defaultCwd: string;
  statuses: () => Record<string, WorkspaceStatus>;
  /** What each waiting workspace waits on; only workspaces at `needs_input` have an entry. */
  waiting: () => Record<string, WaitingOn>;
  history: Pick<HistoryStore, 'list'>;
  /** How often a `wait` looks at the status again; tests shorten it. */
  waitPollMs?: number;
  reviews: Pick<ReviewSource, 'state'>;
  repoDirs: Record<string, string>;
  git: Pick<GitService, 'addWorktree'>;
  loops: LoopService;
  scheduler: Pick<LoopScheduler, 'trigger' | 'upcoming' | 'queued' | 'held'>;
  seen: Pick<SeenStore, 'mark'>;
  /** What GitHub says of a pull request: `OPEN`, `MERGED` or `CLOSED`. */
  prState: (url: string) => Promise<string>;
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const MAX_BODY = 64 * 1024;
const DEFAULT_WAIT_SECONDS = 600;
const MAX_WAIT_SECONDS = 3600;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** HTTP API for local tools (shell helpers and other local tools). Every request needs the bearer token. */
export function createApi(options: ApiOptions): Handler {
  return (req, res) => {
    handle(req, options)
      .then(({ status, body }) => send(res, status, body))
      .catch((error: unknown) => {
        if (error instanceof HttpError) send(res, error.status, { error: error.message });
        else send(res, 500, { error: errorMessage(error) });
      });
  };
}

async function handle(req: IncomingMessage, options: ApiOptions): Promise<{ status: number; body: unknown }> {
  // Browsers attach Origin to cross-site requests; nothing but our extension may call us from one.
  const origin = req.headers.origin;
  if (origin && !options.auth.allowedOrigins.includes(origin)) throw new HttpError(403, 'forbidden origin');
  if (!hasBearer(req, options.auth.token)) throw new HttpError(401, 'unauthorized');

  const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost');
  const { store, control } = options;

  if (pathname === '/workspaces' && req.method === 'GET') {
    return { status: 200, body: { workspaces: store.list(), statuses: options.statuses() } };
  }

  if (pathname === '/workspaces' && req.method === 'POST') {
    const { worktree, loop, ...input } = parseCreate(await readJson(req), options);
    // A PR workspace is matched by PR only: a review of a ticket's PR is separate from working on the ticket.
    // Found before any worktree is made, so a repeat request leaves nothing behind.
    const existing = input.pr ? store.findByPr(input.pr) : input.ticket ? store.findByTicket(input.ticket) : undefined;
    if (existing) {
      const delivered = control.send({ type: 'focus', id: existing.id });
      return { status: 200, body: { workspace: existing, created: false, delivered } };
    }
    // Found before any worktree is made, so a loop that does not exist leaves nothing behind.
    const planned = loop ? inLoops(() => options.loops.prepare(loop, { prUrl: input.pr ?? null, ticket: input.ticket ?? null })) : null;
    // A loop's first step is the first message.
    if (planned) input.prompt = planned.prompt;
    if (worktree) {
      try {
        input.cwd = await options.git.addWorktree(input.cwd, worktree);
      } catch (error) {
        throw new HttpError(400, `could not make a worktree for ${worktree}: ${errorMessage(error)}`);
      }
    }
    const workspace = store.create(input);
    planned?.commit(workspace.id);
    const delivered = control.send({ type: 'open', id: workspace.id });
    return { status: 201, body: { workspace, created: true, delivered } };
  }

  const focus = pathname.match(/^\/workspaces\/(ws-[0-9a-f]{8})\/focus$/);
  if (focus && req.method === 'POST') {
    if (!store.get(focus[1])) throw new HttpError(404, 'unknown workspace');
    if (!control.send({ type: 'focus', id: focus[1] })) throw new HttpError(409, 'extension not connected');
    return { status: 200, body: { ok: true } };
  }

  const send = pathname.match(/^\/workspaces\/(ws-[0-9a-f]{8})\/send$/);
  if (send && req.method === 'POST') {
    if (!store.get(send[1])) throw new HttpError(404, 'unknown workspace');
    const body = await readJson(req);
    const { text, submit } =
      typeof body === 'object' && body !== null ? (body as { text?: unknown; submit?: unknown }) : ({} as { text?: unknown; submit?: unknown });
    if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'text is required');
    if (text.length > MAX_PASTE_LENGTH) throw new HttpError(400, `text is longer than ${MAX_PASTE_LENGTH} characters`);
    const session = options.sessions.get(send[1]);
    if (!session || session.exited) throw new HttpError(409, 'that workspace has no running terminal; open it first');
    // Pasted and left for the person, unless the caller asks for it to be sent: a caller holds the token, and so could
    // already start a workspace on a message of its choosing.
    if (submit === true) options.loops.submit(send[1], text);
    else session.write(asPaste(text));
    return { status: 200, body: { ok: true, submitted: submit === true } };
  }

  if (pathname === '/loops' && req.method === 'GET') {
    const body = {
      loops: inLoops(() => options.loops.list()),
      next: options.scheduler.upcoming(),
      queued: options.scheduler.queued(),
      held: options.scheduler.held(),
    };
    return { status: 200, body };
  }

  if (pathname === '/seen' && req.method === 'POST') {
    const body = await readJson(req);
    const { key, ids } = typeof body === 'object' && body !== null ? (body as { key?: unknown; ids?: unknown }) : ({} as { key?: unknown; ids?: unknown });
    if (typeof key !== 'string' || !SEEN_KEY.test(key)) throw new HttpError(400, 'key is required: letters, digits, dot, dash or underscore, up to 40');
    if (!Array.isArray(ids) || ids.length > MAX_SEEN_IDS || ids.some((id) => typeof id !== 'string' || !id || id.length > MAX_SEEN_ID))
      throw new HttpError(400, `ids must be a list of up to ${MAX_SEEN_IDS} ids, each up to ${MAX_SEEN_ID} characters`);
    return { status: 200, body: { new: options.seen.mark(key, ids as string[]) } };
  }

  if (pathname === '/loops/trigger' && req.method === 'POST') {
    const body = await readJson(req);
    const { name, pr, from } =
      typeof body === 'object' && body !== null
        ? (body as { name?: unknown; pr?: unknown; from?: unknown })
        : ({} as { name?: unknown; pr?: unknown; from?: unknown });
    if (typeof name !== 'string' || !name.trim() || name.length > MAX_LOOP_NAME) throw new HttpError(400, 'name is required: the loop to start');
    if (pr !== undefined && pr !== null && (typeof pr !== 'string' || !isPullRequestUrl(pr))) throw new HttpError(400, 'pr must be a GitHub pull request url');
    // The workspace whose terminal asked, which a workspace made for the run is nested under; one that is gone is no parent.
    const parent = typeof from === 'string' && store.get(from) ? from : null;
    // A watcher reading back over old messages finds pull requests that have since merged; one GitHub cannot be asked about goes ahead.
    const state = typeof pr === 'string' ? await options.prState(pr).catch(() => 'OPEN') : 'OPEN';
    if (state !== 'OPEN') return { status: 200, body: { outcome: 'skipped', reason: `${pr} is ${state.toLowerCase()}.` } };
    const result = inLoops(() => options.scheduler.trigger(name, 'API', typeof pr === 'string' ? pr : null, parent));
    // Skipped is an answer, not a failure: the loop is already in hand.
    return { status: result.outcome === 'started' ? 201 : result.outcome === 'queued' ? 202 : 200, body: result };
  }

  const loop = pathname.match(/^\/workspaces\/(ws-[0-9a-f]{8})\/loop$/);
  if (loop && req.method === 'POST') {
    if (!store.get(loop[1])) throw new HttpError(404, 'unknown workspace');
    const body = await readJson(req);
    const name = typeof body === 'object' && body !== null ? (body as { name?: unknown }).name : undefined;
    if (typeof name !== 'string' || !name.trim() || name.length > MAX_LOOP_NAME) throw new HttpError(400, 'name is required: the loop to run');
    return { status: 201, body: { loop: inLoops(() => options.loops.start(loop[1], name)) } };
  }
  if (loop && req.method === 'DELETE') {
    if (!options.loops.stop(loop[1])) throw new HttpError(404, 'that workspace is not running a loop');
    return { status: 200, body: { ok: true } };
  }

  const resume = pathname.match(/^\/workspaces\/(ws-[0-9a-f]{8})\/loop\/resume$/);
  if (resume && req.method === 'POST') {
    if (!options.loops.resume(resume[1])) throw new HttpError(409, 'that workspace has no paused loop');
    return { status: 200, body: { ok: true } };
  }

  const screen = pathname.match(/^\/workspaces\/(ws-[0-9a-f]{8})\/screen$/);
  if (screen && req.method === 'GET') {
    if (!store.get(screen[1])) throw new HttpError(404, 'unknown workspace');
    const session = options.sessions.get(screen[1]);
    if (!session) throw new HttpError(409, 'that workspace has no terminal; open it first');
    const lines = Number(searchParams.get('lines') ?? DEFAULT_SCREEN_LINES);
    if (!Number.isInteger(lines) || lines < 1 || lines > MAX_SCREEN_LINES)
      throw new HttpError(400, `lines must be a whole number from 1 to ${MAX_SCREEN_LINES}`);
    return { status: 200, body: { text: await screenText(session.snapshot(), session.size, lines) } };
  }

  const keys = pathname.match(/^\/workspaces\/(ws-[0-9a-f]{8})\/keys$/);
  if (keys && req.method === 'POST') {
    if (!store.get(keys[1])) throw new HttpError(404, 'unknown workspace');
    const body = await readJson(req);
    const names = typeof body === 'object' && body !== null ? (body as { keys?: unknown }).keys : undefined;
    if (!Array.isArray(names) || names.length === 0 || names.length > MAX_KEYS || !names.every((name) => typeof name === 'string' && Object.hasOwn(KEYS, name)))
      throw new HttpError(400, `keys must be a list of 1 to ${MAX_KEYS} of: ${Object.keys(KEYS).join(', ')}`);
    const session = options.sessions.get(keys[1]);
    if (!session || session.exited) throw new HttpError(409, 'that workspace has no running terminal; open it first');
    // One write each, a moment apart: Esc run together with the next key reads as one sequence.
    for (const [index, name] of (names as string[]).entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, KEY_GAP_MS));
      session.write(KEYS[name]);
    }
    return { status: 200, body: { ok: true } };
  }

  const approve = pathname.match(/^\/workspaces\/(ws-[0-9a-f]{8})\/loop\/approve$/);
  if (approve && req.method === 'POST') {
    if (!options.loops.approve(approve[1])) throw new HttpError(409, 'that workspace has no loop waiting at a gate');
    return { status: 200, body: { ok: true } };
  }

  const wait = pathname.match(/^\/workspaces\/(ws-[0-9a-f]{8})\/wait$/);
  if (wait && req.method === 'GET') {
    if (!store.get(wait[1])) throw new HttpError(404, 'unknown workspace');
    return { status: 200, body: await waitForTurn(req, wait[1], waitSeconds(searchParams.get('timeout')), options) };
  }

  if (pathname === '/archived' && req.method === 'GET') {
    return { status: 200, body: { entries: options.history.list() } };
  }

  const restore = pathname.match(/^\/archived\/(h-[0-9a-f]{8})\/restore$/);
  if (restore && req.method === 'POST') {
    // The same restore as the panel's, in a window of its own.
    const workspace = control.restore(restore[1]);
    if (!workspace) throw new HttpError(404, 'unknown archived workspace');
    return { status: 201, body: { workspace, delivered: control.clientCount > 0 } };
  }

  const one = pathname.match(/^\/workspaces\/(ws-[0-9a-f]{8})$/);
  if (one && req.method === 'GET') {
    const workspace = store.get(one[1]);
    if (!workspace) throw new HttpError(404, 'unknown workspace');
    return {
      status: 200,
      body: { workspace, status: options.statuses()[one[1]] ?? null, waiting: options.waiting()[one[1]] ?? null, loop: options.loops.get(one[1]) ?? null },
    };
  }
  if (one && req.method === 'DELETE') {
    if (!store.get(one[1])) throw new HttpError(404, 'unknown workspace');
    // The same archive as the panel's, so the workspace can be restored from Archived.
    control.remove(one[1]);
    return { status: 200, body: { ok: true } };
  }

  throw new HttpError(404, 'not found');
}

/** What a loops call returns; its failures (no such loop, one already running, an unreadable file) are the caller's to fix. */
function inLoops<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw new HttpError(400, errorMessage(error));
  }
}

function waitSeconds(value: string | null): number {
  if (value === null) return DEFAULT_WAIT_SECONDS;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_WAIT_SECONDS) throw new HttpError(400, `timeout must be 0 to ${MAX_WAIT_SECONDS} seconds`);
  return seconds;
}

/**
 * Answers once the workspace's claude has stopped for the person: waiting on input, or idle after a turn. A workspace
 * with no status yet (its claude has not started) keeps waiting, so a script can create one and wait on it at once.
 */
function waitForTurn(req: IncomingMessage, id: string, seconds: number, options: ApiOptions) {
  const { store, statuses, waiting, waitPollMs = 500 } = options;
  const deadline = Date.now() + seconds * 1000;
  return new Promise<{ status: WorkspaceStatus; waiting: WaitingOn | null; timedOut: boolean }>((resolve, reject) => {
    const look = (): void => {
      if (!store.get(id)) {
        finish(() => reject(new HttpError(404, 'that workspace was archived while waiting')));
        return;
      }
      const status = statuses()[id] ?? null;
      const stopped = status === 'needs_input' || status === 'idle';
      if (stopped || Date.now() >= deadline) finish(() => resolve({ status, waiting: waiting()[id] ?? null, timedOut: !stopped }));
    };
    const timer = setInterval(look, waitPollMs);
    // A caller that gave up is not waited for.
    const gone = (): void => finish(() => reject(new HttpError(499, 'client closed the request')));
    const finish = (settle: () => void): void => {
      clearInterval(timer);
      req.off('close', gone);
      settle();
    };
    req.on('close', gone);
    look();
  });
}

function hasBearer(req: IncomingMessage, token: string): boolean {
  const match = req.headers.authorization?.match(/^Bearer (\S+)$/);
  return match !== null && match !== undefined && tokenMatches(match[1], token);
}

function parseCreate(body: unknown, { defaultCwd, repoDirs, reviews }: ApiOptions) {
  if (typeof body !== 'object' || body === null) throw new HttpError(400, 'expected a JSON object');
  const { name, ticket, cwd, url, pr, prompt, worktree, loop, remote } = body as Record<string, unknown>;
  if (remote !== undefined && typeof remote !== 'boolean') throw new HttpError(400, 'remote must be true or false');
  const remoteValue = remote === true;
  const loopValue = optionalString(loop, 'loop', MAX_LOOP_NAME);
  const worktreeValue = optionalString(worktree, 'worktree', 100);
  if (worktreeValue !== undefined && worktreeValue !== null && !isBranchName(worktreeValue)) throw new HttpError(400, 'worktree must be a branch name');
  const promptValue = optionalString(prompt, 'prompt', MAX_PROMPT_LENGTH);

  const prValue = optionalString(pr, 'pr', 2048);
  if (prValue) {
    if (!isPullRequestUrl(prValue)) throw new HttpError(400, 'pr must be a GitHub pull request url');
    const base = prWorkspace(prValue, { reviews: reviews.state().items, repoDirs, defaultCwd });
    return { ...base, name: optionalString(name, 'name', 80) ?? base.name, prompt: promptValue, worktree: worktreeValue, loop: loopValue, remote: remoteValue };
  }

  const ticketValue = optionalString(ticket, 'ticket', 64);
  const nameValue = optionalString(name, 'name', 80) ?? ticketValue;
  if (!nameValue) throw new HttpError(400, 'name or ticket is required');

  const cwdValue = optionalString(cwd, 'cwd', 1024) ?? defaultCwd;
  if (!isAbsolute(cwdValue) || !isDirectory(cwdValue)) throw new HttpError(400, `cwd is not an existing absolute directory: ${cwdValue}`);

  const urlValue = optionalString(url, 'url', 2048);
  if (urlValue && !/^https?:\/\//i.test(urlValue)) throw new HttpError(400, 'url must be http(s)');

  return {
    name: nameValue,
    ticket: ticketValue,
    cwd: cwdValue,
    url: urlValue,
    pr: null,
    prompt: promptValue,
    worktree: worktreeValue,
    loop: loopValue,
    remote: remoteValue,
  };
}

function optionalString(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > max) throw new HttpError(400, `${field} must be a string of at most ${max} characters`);
  return value;
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'body too large'));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {});
      } catch {
        reject(new HttpError(400, 'invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}
