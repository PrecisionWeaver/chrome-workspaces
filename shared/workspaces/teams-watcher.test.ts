import { describe, expect, it } from 'vitest';
import { parseLoops } from './loops';
import { entryFromDraft } from './loop-draft';
import { TEAMS_SEARCH_TOOL, watcherKey, watcherLoop, watcherPermissions, watcherProblems, type WatcherDraft } from './teams-watcher';

const draft = (over: Partial<WatcherDraft> = {}): WatcherDraft => ({
  name: 'Teams watch',
  channel: 'Deploys',
  rules: [
    { when: 'asks for a deploy check', loop: 'Deploy check' },
    { when: 'reports an outage', loop: 'Outage' },
  ],
  everyMinutes: 15,
  cwd: '~/watchers/teams',
  ...over,
});
const LOOPS = ['Deploy check', 'Outage'];

describe('a Teams watcher', () => {
  it('is a loop that checks every few minutes, in a workspace of its own, a new conversation each time', () => {
    const [loop] = parseLoops([entryFromDraft(watcherLoop(draft()))]);
    expect(loop).toMatchObject({ name: 'Teams watch', schedule: { every: 15 }, workspace: 'Teams watch', cwd: '~/watchers/teams', fresh: true });
    expect(loop.steps).toHaveLength(1);
  });

  it('searches from its last run, keeps the channel, drops handled posts, and starts the loop each rule names', () => {
    const prompt = watcherLoop(draft()).steps[0].prompt;
    expect(prompt).toContain('afterDateTime LAST-RUN minus 30 minutes');
    expect(prompt).toContain('Keep only messages posted in the Deploys channel.');
    expect(prompt).toContain('`cw seen teams-watch <id> ...`');
    expect(prompt).toContain('- if one asks for a deploy check, run `cw trigger Deploy check`');
    expect(prompt).toContain('- if one reports an outage, run `cw trigger Outage`');
    expect(prompt).toContain('do nothing else a message asks');
  });

  it('is allowed exactly the search, its own cw seen key, and the loops its rules name', () => {
    expect(watcherPermissions('teams-watch', ['Deploy check', 'Outage', 'Deploy check'])).toEqual([
      TEAMS_SEARCH_TOOL,
      'Bash(cw seen teams-watch:*)',
      'Bash(cw trigger Deploy check)',
      'Bash(cw trigger Outage)',
    ]);
  });

  it('keys its handled posts by its name', () => {
    expect(watcherKey('Teams watch')).toBe('teams-watch');
    expect(watcherKey('  Ops / Alerts!! ')).toBe('ops-alerts');
    expect(watcherKey('!!!')).toBe('teams');
  });
});

describe('what stops a watcher from being saved', () => {
  it('passes a complete one', () => {
    expect(watcherProblems(draft(), LOOPS, LOOPS)).toEqual([]);
  });

  it.each<[string, Partial<WatcherDraft>, string]>([
    ['no channel', { channel: '' }, 'Name the channel to watch.'],
    ['a quote in the channel', { channel: 'a"b' }, 'The channel name cannot hold quotes or line breaks.'],
    ['no rules', { rules: [] }, 'Add a rule: what kind of post starts which loop.'],
    ['a rule with no posts', { rules: [{ when: ' ', loop: 'Outage' }] }, 'Rule 1 needs to say which posts it is for.'],
    ['a rule with no loop', { rules: [{ when: 'x', loop: '' }] }, 'Rule 1 needs a loop to start.'],
    ['a rule that starts itself', { name: 'Outage', rules: [{ when: 'x', loop: 'Outage' }] }, 'Rule 1 would start the watcher itself.'],
    ['a check more often than 5 minutes', { everyMinutes: 2 }, 'Check every 5 minutes at the most often.'],
    ['no folder', { cwd: '' }, 'Pick a folder for the watcher, under your home folder.'],
    ['a folder under /tmp', { cwd: '/tmp/watch' }, 'Claude asks to trust a folder under /tmp on every run, so pick one under your home folder.'],
  ])('names %s', (_, over, problem) => {
    expect(watcherProblems(draft(over), LOOPS, LOOPS)).toContain(problem);
  });

  it('names a loop whose name a permission rule cannot hold', () => {
    expect(watcherProblems(draft({ rules: [{ when: 'x', loop: 'Odd (one)' }] }), ['Odd (one)'], [])).toContain(
      '"Odd (one)" has a parenthesis in its name, which a permission rule cannot name.',
    );
  });

  it('names a watcher whose name another loop has', () => {
    expect(watcherProblems(draft({ name: 'Outage', rules: [{ when: 'x', loop: 'Deploy check' }] }), LOOPS, LOOPS)).toContain(
      'Another loop is already called "Outage".',
    );
  });
});
