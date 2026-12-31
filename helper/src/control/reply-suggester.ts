import { isOffered, repliesMode, replyKey } from '../../../shared/workspaces/quick-replies';
import { isLongTurn, type LastTurn, type PrStanding, prSituations, SITUATIONS, type Situation } from '../../../shared/workspaces/reply-situations';
import type { ControlToClient } from '../../../shared/protocol/protocol';
import { parseBranchStanding } from '../git/pr-details';
import type { ControlHubOptions } from './hub';

/** Claude reports the end of a turn a moment (some 130 ms) before its answer is in the transcript, which the suggestions are read from. */
const TRANSCRIPT_DELAY_MS = 500;
/** How long an answer waits for GitHub before it goes without the pull request, which then follows on its own. */
const PR_WAIT_MS = 1500;
/** A lookup this recent answers for the same folder: two panels on one workspace, or one gone back to. */
const SHARED_MS = 5000;
/** How long GitHub is left alone after a failure, until a turn ends. */
const BACK_OFF_MS = 5 * 60_000;

/** What a lookup found: your pull request, that there is none of yours, or nothing, having failed. */
type Found = { pr: PrStanding | null } | 'failed';

type Replies = Extract<ControlToClient, { type: 'replies' }>;
type Answer = (message: Replies) => void;
type Options = Pick<
  ControlHubOptions,
  | 'store'
  | 'statuses'
  | 'waiting'
  | 'activity'
  | 'branchPr'
  | 'viewer'
  | 'resumeId'
  | 'workingDir'
  | 'slashCommands'
  | 'usualReplies'
  | 'replyWording'
  | 'repliesDelayMs'
>;

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms).unref());

/** Works out what a workspace's quick replies suggest: what its pull request calls for, then what is usually said next. */
export class ReplySuggester {
  private readonly lookups = new Map<string, { at: number; found: Promise<Found> }>();
  /** Folders not to look up again until a turn ends, or the time (epoch ms) is past, with what was found there. */
  private readonly quiet = new Map<string, { until: number; found: Found }>();
  private me: string | null = null;

  constructor(private readonly options: Options) {}

  /** Answers a `listReplies`; `again` is one that only looks whether anything has changed since. */
  async suggest(id: string, again: boolean, answer: Answer): Promise<void> {
    if (!again) await pause(this.options.repliesDelayMs ?? TRANSCRIPT_DELAY_MS);
    const mode = this.mode(id);
    const turn = this.turn(id);
    if (mode === 'working') {
      return answer({ type: 'replies', id, mode, suggestions: turn && isLongTurn(turn, Date.now()) ? [this.words('checkIn')] : [] });
    }
    if (mode !== 'ready') return;
    const lookup = this.lookUp(id, again);
    // What is shown already stands until there is something newer to show; it does not come and go with GitHub.
    const quick = again ? await lookup : await Promise.race([lookup, pause(PR_WAIT_MS).then(() => null)]);
    if (quick !== 'failed' || !again) this.send(id, turn, quick === 'failed' ? null : (quick?.pr ?? null), answer);
    if (quick !== null) return;
    const late = await lookup;
    if (late !== 'failed' && late.pr) this.send(id, turn, late.pr, answer);
  }

  private mode(id: string) {
    return repliesMode(this.options.statuses()[id], this.options.waiting()[id]);
  }

  private turn(id: string): LastTurn | null {
    const turn = this.options
      .activity(id)
      ?.filter((item) => item.kind === 'turn')
      .at(-1);
    if (!turn) return null;
    return { key: replyKey(turn.prompt), startedAt: Date.parse(turn.startedAt), endedAt: turn.endedAt === null ? null : Date.parse(turn.endedAt) };
  }

  private words(situation: Situation): string {
    const { said, plain } = SITUATIONS[situation];
    return this.options.replyWording(said) ?? plain;
  }

  /** `turn` is the one the answer was asked for after. */
  private send(id: string, turn: LastTurn | null, pr: PrStanding | null, answer: Answer): void {
    // Looking GitHub up takes a while, in which claude can have been set to work, or have done a whole turn more.
    if (this.mode(id) !== 'ready' || this.turn(id)?.startedAt !== turn?.startedAt) return;
    const called = pr && turn ? prSituations(pr, turn).map((situation) => this.words(situation)) : [];
    answer({ type: 'replies', id, mode: 'ready', suggestions: [...new Set([...called, ...this.usual(id)])] });
  }

  /** What is usually said next, without the commands the workspace's directory lacks. */
  private usual(id: string): string[] {
    const { store, resumeId, usualReplies, slashCommands, workingDir } = this.options;
    const workspace = store.get(id);
    const session = workspace ? resumeId(id) : null;
    const usual = session ? usualReplies(session, id) : [];
    // The commands are files read each time, so only when one is to be checked.
    const commands =
      workspace && usual.some((text) => text.startsWith('/')) ? slashCommands(workingDir(id) ?? workspace.cwd).map((command) => command.name) : [];
    return usual.filter((text) => isOffered(text, commands));
  }

  private async lookUp(id: string, again: boolean): Promise<Found> {
    const workspace = this.options.store.get(id);
    if (!workspace) return { pr: null };
    const cwd = this.options.workingDir(id) ?? workspace.cwd;
    const now = Date.now();
    const quiet = this.quiet.get(cwd);
    if (again && quiet && now < quiet.until) return quiet.found;
    const recent = this.lookups.get(cwd);
    if (recent && now - recent.at < SHARED_MS) return recent.found;
    const found = this.standing(cwd);
    this.lookups.set(cwd, { at: now, found });
    const result = await found;
    if (result === 'failed') this.quiet.set(cwd, { until: Date.now() + BACK_OFF_MS, found: result });
    else if (!result.pr) this.quiet.set(cwd, { until: Number.POSITIVE_INFINITY, found: result });
    else this.quiet.delete(cwd);
    return result;
  }

  /** How the pull request of the branch checked out in a folder stands. Someone else's is as none: it is not yours to mark ready or fix. */
  private async standing(cwd: string): Promise<Found> {
    try {
      const [json, me] = await Promise.all([this.options.branchPr(cwd), this.me ?? this.options.viewer()]);
      this.me = me;
      const pr = parseBranchStanding(json);
      return { pr: pr?.author?.toLowerCase() === me.toLowerCase() ? pr : null };
    } catch (error) {
      // gh fails for a folder with no pull request to speak of as it does for want of a connection; only the first is an answer.
      return /no pull requests? found|not a git repository/i.test(String(error)) ? { pr: null } : 'failed';
    }
  }
}
