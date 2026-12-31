import { isOffered, repliesMode } from '../../../shared/workspaces/quick-replies';
import { isLongTurn, type PrStanding, prSituations, SITUATIONS, type Situation } from '../../../shared/workspaces/reply-situations';
import type { ControlToClient } from '../../../shared/protocol/protocol';
import { parseBranchStanding } from '../git/pr-details';
import type { ControlHubOptions } from './hub';

/** Claude reports the end of a turn a moment (some 130 ms) before its answer is in the transcript, which the suggestions are read from. */
const TRANSCRIPT_DELAY_MS = 500;
/** How long an answer waits for GitHub before it goes without the pull request, which then follows on its own. */
const PR_WAIT_MS = 1500;

type Replies = Extract<ControlToClient, { type: 'replies' }>;
type Answer = (message: Replies) => void;
type Options = Pick<
  ControlHubOptions,
  | 'store'
  | 'statuses'
  | 'waiting'
  | 'reviews'
  | 'branchPr'
  | 'resumeId'
  | 'workingDir'
  | 'slashCommands'
  | 'usualReplies'
  | 'newestPrompt'
  | 'replyWording'
  | 'repliesDelayMs'
>;

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms).unref());

/** Works out what a workspace's quick replies suggest: what its pull request calls for, then what is usually said next. */
export class ReplySuggester {
  /** Workspaces whose branch had no pull request when last looked up, which is not asked about again until a turn ends. */
  private readonly without = new Set<string>();

  constructor(private readonly options: Options) {}

  /** Answers a `listReplies`; `again` is one that only looks whether anything has changed since. */
  async suggest(id: string, again: boolean, answer: Answer): Promise<void> {
    if (!again) await pause(this.options.repliesDelayMs ?? TRANSCRIPT_DELAY_MS);
    const mode = this.mode(id);
    if (mode === 'working') {
      const newest = this.newest(id);
      return answer({ type: 'replies', id, mode, suggestions: newest && isLongTurn(newest, Date.now()) ? [this.words('checkIn')] : [] });
    }
    if (mode !== 'ready') return;
    const lookup = this.standing(id, again);
    const pr = await Promise.race([lookup, pause(PR_WAIT_MS).then(() => undefined)]);
    this.send(id, pr ?? null, answer);
    if (pr !== undefined) return;
    const late = await lookup;
    if (late) this.send(id, late, answer);
  }

  private mode(id: string) {
    return repliesMode(this.options.statuses()[id], this.options.waiting()[id]);
  }

  private newest(id: string) {
    const session = this.options.resumeId(id);
    return session ? this.options.newestPrompt(session) : null;
  }

  private words(situation: Situation): string {
    const { said, plain } = SITUATIONS[situation];
    return this.options.replyWording(said) ?? plain;
  }

  private send(id: string, pr: PrStanding | null, answer: Answer): void {
    // Looking GitHub up takes a while, in which claude can have been set to work.
    if (this.mode(id) !== 'ready') return;
    const newest = this.newest(id);
    const called = pr && newest ? prSituations(pr, newest).map((situation) => this.words(situation)) : [];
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

  /** How the pull request of the workspace's branch stands; null when it has none, it is someone else's, or GitHub cannot be asked. */
  private async standing(id: string, again: boolean): Promise<PrStanding | null> {
    const { store, workingDir, branchPr, reviews } = this.options;
    const workspace = store.get(id);
    if (!workspace || (again && this.without.has(id))) return null;
    // A workspace made to review a pull request has nothing to mark ready or fix in it, unless it is your own.
    if (workspace.pr && !reviews.state().items.some((item) => item.url === workspace.pr && item.found.includes('own'))) return null;
    try {
      const pr = parseBranchStanding(await branchPr(workingDir(id) ?? workspace.cwd));
      if (pr) this.without.delete(id);
      return pr;
    } catch (error) {
      // gh fails both for a branch with no pull request and for want of a connection; only the first is an answer.
      if (/no pull requests? found/i.test(String(error))) this.without.add(id);
      return null;
    }
  }
}
