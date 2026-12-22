import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { copyTree, git } from '../../testing/git';
import { createGitService, parseLog, parseNameStatus, parseStatus } from './git';

let template: string | undefined;

/** A repository with two commits. Built once and copied for each test: starting git is most of what these tests cost. */
function repo(): string {
  if (!template) {
    template = mkdtempSync(join(tmpdir(), 'cw-git-template-'));
    git(template, 'init', '-q', '-b', 'main');
    writeFileSync(join(template, 'a.txt'), 'one\n');
    git(template, 'add', '.');
    git(template, 'commit', '-q', '-m', 'first');
    writeFileSync(join(template, 'a.txt'), 'one\ntwo\n');
    git(template, 'commit', '-qam', 'second: add two');
  }
  const dir = mkdtempSync(join(tmpdir(), 'cw-git-'));
  copyTree(template, dir);
  return dir;
}

describe('parseStatus', () => {
  it('reads branch, upstream, counts and files, including a rename and a space in a path', () => {
    const out = ['## main...origin/main [ahead 2, behind 1]', ' M src/a.ts', 'A  new file.ts', '?? notes.md', 'R  to.ts', 'from.ts', ''].join('\0');
    expect(parseStatus(out)).toEqual({
      branch: 'main',
      upstream: 'origin/main',
      ahead: 2,
      behind: 1,
      files: [
        { index: ' ', worktree: 'M', path: 'src/a.ts' },
        { index: 'A', worktree: ' ', path: 'new file.ts' },
        { index: '?', worktree: '?', path: 'notes.md' },
        { index: 'R', worktree: ' ', path: 'to.ts', from: 'from.ts' },
      ],
    });
  });

  it('reads a branch with no upstream, no commits yet, and a detached head', () => {
    expect(parseStatus('## topic\0')).toMatchObject({ branch: 'topic', upstream: null, ahead: 0, behind: 0 });
    expect(parseStatus('## No commits yet on main\0')).toMatchObject({ branch: 'main', upstream: null });
    expect(parseStatus('## HEAD (no branch)\0')).toMatchObject({ branch: null });
  });
});

describe('parseLog and parseNameStatus', () => {
  it('splits commits, their refs and parents', () => {
    const out =
      'a1\x1fa1b\x1fAnn\x1f2026-10-01T00:00:00Z\x1fHEAD -> main, origin/main, tag: v1\x1fp1 p2\x1fFix: a | b\x1e\nc2\x1fc2d\x1fBo\x1f2026-09-30T00:00:00Z\x1f\x1f\x1froot\x1e';
    expect(parseLog(out)).toEqual([
      {
        sha: 'a1',
        short: 'a1b',
        author: 'Ann',
        date: '2026-10-01T00:00:00Z',
        refs: ['HEAD -> main', 'origin/main', 'tag: v1'],
        parents: ['p1', 'p2'],
        subject: 'Fix: a | b',
      },
      { sha: 'c2', short: 'c2d', author: 'Bo', date: '2026-09-30T00:00:00Z', refs: [], parents: [], subject: 'root' },
    ]);
  });

  it('reads name-status entries, with a rename carrying both paths', () => {
    expect(parseNameStatus(['M', 'a.ts', 'R100', 'old.ts', 'new.ts', 'D', 'gone.ts', ''].join('\0'))).toEqual([
      { status: 'M', path: 'a.ts' },
      { status: 'R', from: 'old.ts', path: 'new.ts' },
      { status: 'D', path: 'gone.ts' },
    ]);
  });
});

describe('git service', () => {
  const service = createGitService();

  it('reports status and history of a real repository', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n');
    writeFileSync(join(dir, 'b.txt'), 'new\n');
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub', 'c.txt'), 'c\n');
    const state = await service.state(dir);
    expect(state.branch).toBe('main');
    expect(state.commits.map((c) => c.subject)).toEqual(['second: add two', 'first']);
    expect(state.commits[0].refs).toContain('HEAD -> main');
    expect(state.files.map((f) => `${f.index}${f.worktree} ${f.path}`).sort()).toEqual([' M a.txt', '?? b.txt', '?? sub/c.txt']);
  });

  it('says when each changed file last changed, so an edit to one already changed shows', async () => {
    const dir = repo();
    const changedAt = async () => (await service.state(dir)).files.find((f) => f.path === 'a.txt')?.changedAt;
    writeFileSync(join(dir, 'a.txt'), 'edited\n');
    utimesSync(join(dir, 'a.txt'), 1000, 1000);
    expect(await changedAt()).toBe(1_000_000);
    utimesSync(join(dir, 'a.txt'), 2000, 2000);
    expect(await changedAt()).toBe(2_000_000);
    rmSync(join(dir, 'a.txt'));
    expect(await changedAt()).toBeUndefined();
  });

  it('cuts a diff bigger than git’s output buffer short rather than failing', async () => {
    const dir = repo();
    // A generated file or a log: over the 8 MB that git's output is read into.
    writeFileSync(join(dir, 'huge.log'), 'a line of output\n'.repeat(600_000));
    const { diff, truncated } = await service.diff(dir, 'huge.log', null);
    expect(truncated).toBe(true);
    expect(diff).toContain('+a line of output');
  });

  it("lists a commit's files and diffs a file in it, in the working tree, and untracked", async () => {
    const dir = repo();
    const [latest] = (await service.state(dir)).commits;
    expect(await service.commitFiles(dir, latest.sha)).toEqual([{ status: 'M', path: 'a.txt' }]);
    expect((await service.diff(dir, 'a.txt', latest.sha)).diff).toContain('+two');

    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n');
    expect((await service.diff(dir, 'a.txt', null)).diff).toContain('+three');
    writeFileSync(join(dir, 'new.txt'), 'brand new\n');
    expect((await service.diff(dir, 'new.txt', null)).diff).toContain('+brand new');
  });

  it('sends the new side of the file whole with its diff, for lines around a change to be shown', async () => {
    const dir = repo();
    const [latest] = (await service.state(dir)).commits;
    expect((await service.diff(dir, 'a.txt', latest.sha)).context).toBe('one\ntwo\n');
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n');
    expect((await service.diff(dir, 'a.txt', null)).context).toBe('one\ntwo\nthree\n');
    writeFileSync(join(dir, 'new.txt'), 'brand new\n');
    expect((await service.diff(dir, 'new.txt', null)).context).toBe('brand new\n');
    // A file deleted from the working tree has no new side to show.
    rmSync(join(dir, 'a.txt'));
    expect((await service.diff(dir, 'a.txt', null)).context).toBeNull();
  });

  it('does not follow an untracked symlink out of the repository', async () => {
    const dir = repo();
    const outside = join(mkdtempSync(join(tmpdir(), 'cw-outside-')), 'secret.txt');
    writeFileSync(outside, 'top secret\n');
    symlinkSync(outside, join(dir, 'link.txt'));
    await expect(service.diff(dir, 'link.txt', null)).rejects.toThrow('not a path in the repository');
  });

  it('reports a linked worktree by name, with its own branch and history, and links it to the main tree', async () => {
    const dir = repo();
    const worktree = join(mkdtempSync(join(tmpdir(), 'cw-wt-')), 'topic-tree');
    git(dir, 'worktree', 'add', '-q', '-b', 'topic', worktree);
    writeFileSync(join(worktree, 'only-here.txt'), 'x\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-qm', 'on topic');

    const main = await service.state(dir);
    expect(main).toMatchObject({ branch: 'main', worktree: null });
    const linked = await service.state(worktree);
    expect(linked).toMatchObject({ branch: 'topic', worktree: 'topic-tree' });
    expect(linked.commits[0].subject).toBe('on topic');
    expect(main.commits.map((c) => c.subject)).not.toContain('on topic');

    expect(await service.sameRepository(dir, worktree)).toBe(true);
    expect(await service.sameRepository(dir, repo())).toBe(false);
    expect(await service.sameRepository(dir, mkdtempSync(join(tmpdir(), 'cw-nogit-')))).toBe(false);
  });

  it('lists every file from the root, tracked and untracked but not ignored, from any directory of the repository', async () => {
    const dir = repo();
    mkdirSync(join(dir, 'src/lib'), { recursive: true });
    writeFileSync(join(dir, 'src/lib/b.ts'), 'export {};\n');
    writeFileSync(join(dir, 'src/a.ts'), 'export {};\n');
    writeFileSync(join(dir, '.gitignore'), 'ignored.log\n');
    writeFileSync(join(dir, 'ignored.log'), 'noise\n');
    expect(await service.listFiles(join(dir, 'src'))).toEqual(['.gitignore', 'a.txt', 'src/a.ts', 'src/lib/b.ts']);
  });

  it('reads a file as text, says when it is binary or cut short, and refuses what is not a file in the repository', async () => {
    const dir = repo();
    expect(await service.readFile(dir, 'a.txt')).toEqual({ content: 'one\ntwo\n', truncated: false, binary: false });
    writeFileSync(join(dir, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    expect(await service.readFile(dir, 'pic.png')).toEqual({ content: '', truncated: false, binary: true });
    writeFileSync(join(dir, 'big.txt'), 'x'.repeat(600_000));
    const big = await service.readFile(dir, 'big.txt');
    expect(big.truncated).toBe(true);
    expect(big.content).toHaveLength(512_000);
    mkdirSync(join(dir, 'folder'));
    await expect(service.readFile(dir, 'folder')).rejects.toThrow('not a file');
    await expect(service.readFile(dir, 'missing.txt')).rejects.toThrow('path');
    await expect(service.readFile(dir, '../outside.txt')).rejects.toThrow('path');
    const outside = join(mkdtempSync(join(tmpdir(), 'cw-outside-')), 'secret.txt');
    writeFileSync(outside, 'top secret\n');
    symlinkSync(outside, join(dir, 'link.txt'));
    await expect(service.readFile(dir, 'link.txt')).rejects.toThrow('path');
  });

  it('refuses paths and ids that could reach outside or inject arguments', async () => {
    const dir = repo();
    await expect(service.diff(dir, '../../etc/passwd', null)).rejects.toThrow('path');
    await expect(service.diff(dir, '/etc/passwd', null)).rejects.toThrow('path');
    await expect(service.diff(dir, 'a.txt', '--output=/tmp/x')).rejects.toThrow('commit id');
    await expect(service.commitFiles(dir, 'HEAD; rm -rf')).rejects.toThrow('commit id');
  });

  it('rejects a directory that is not a repository, and handles one with no commits', async () => {
    await expect(service.state(mkdtempSync(join(tmpdir(), 'cw-nogit-')))).rejects.toThrow();
    const empty = mkdtempSync(join(tmpdir(), 'cw-empty-'));
    git(empty, 'init', '-q', '-b', 'main');
    writeFileSync(join(empty, 'x.txt'), 'x\n');
    git(empty, 'add', 'x.txt');
    expect(await service.state(empty)).toMatchObject({ branch: 'main', commits: [], files: [{ index: 'A', worktree: ' ', path: 'x.txt' }] });
    expect((await service.diff(empty, 'x.txt', null)).diff).toContain('+x');
  });
});

describe('git service writes', () => {
  const service = createGitService();
  const names = async (dir: string) => (await service.state(dir)).files.map((f) => `${f.index}${f.worktree} ${f.path}`).sort();

  it('stages, unstages and commits, and refuses to commit with nothing staged or no message', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n');
    writeFileSync(join(dir, 'b.txt'), 'new\n');
    expect(await names(dir)).toEqual([' M a.txt', '?? b.txt']);

    await service.stage(dir, ['a.txt'], true);
    expect(await names(dir)).toEqual(['?? b.txt', 'M  a.txt']);
    await service.stage(dir, [], false);
    expect(await names(dir)).toEqual([' M a.txt', '?? b.txt']);
    await service.stage(dir, [], true);
    expect(await names(dir)).toEqual(['A  b.txt', 'M  a.txt']);

    await expect(service.save(dir, '   ')).rejects.toThrow('message');
    expect(await service.save(dir, 'add b and update a')).toMatch(/^[0-9a-f]{7} add b and update a$/);
    expect(await names(dir)).toEqual([]);
    expect((await service.state(dir)).commits[0].subject).toBe('add b and update a');
    await expect(service.save(dir, 'again')).rejects.toThrow('nothing is staged');
  });

  it('unstages in a repository with no commits, where there is no HEAD to restore from', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-fresh-'));
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'x.txt'), 'x\n');
    await service.stage(dir, ['x.txt'], true);
    expect(await names(dir)).toEqual(['A  x.txt']);
    await service.stage(dir, ['x.txt'], false);
    expect(await names(dir)).toEqual(['?? x.txt']);
    await service.stage(dir, ['x.txt'], true);
    expect(await service.save(dir, 'first')).toMatch(/first$/);
  });

  it('discards a tracked change by restoring it and an untracked file by deleting it, touching nothing else', async () => {
    const dir = repo();
    writeFileSync(join(dir, 'a.txt'), 'changed\n');
    writeFileSync(join(dir, 'junk.txt'), 'junk\n');
    writeFileSync(join(dir, 'keep.txt'), 'keep\n');
    await service.discard(dir, ['a.txt', 'junk.txt']);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('one\ntwo\n');
    expect(existsSync(join(dir, 'junk.txt'))).toBe(false);
    expect(readFileSync(join(dir, 'keep.txt'), 'utf8')).toBe('keep\n');
    await expect(service.discard(dir, [])).rejects.toThrow('choose');
  });

  it('works from a subdirectory, where the paths it is given are still the root’s', async () => {
    const dir = repo();
    const sub = join(dir, 'sub');
    mkdirSync(sub);
    writeFileSync(join(sub, 'b.txt'), 'old\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'sub');
    const sha = git(dir, 'rev-parse', 'HEAD').trim();
    writeFileSync(join(dir, 'a.txt'), 'changed\n');
    writeFileSync(join(sub, 'b.txt'), 'new\n');
    writeFileSync(join(sub, 'junk.txt'), 'junk\n');

    expect((await service.diff(sub, 'sub/b.txt', null)).diff).toContain('+new');
    expect((await service.diff(sub, 'sub/junk.txt', null)).diff).toContain('+junk');
    expect((await service.diff(sub, 'sub/b.txt', sha)).diff).toContain('+old');
    await service.stage(sub, ['a.txt', 'sub/b.txt'], true);
    expect(await names(dir)).toEqual(['?? sub/junk.txt', 'M  a.txt', 'M  sub/b.txt']);
    await service.stage(sub, [], false);
    expect(await names(dir)).toEqual([' M a.txt', ' M sub/b.txt', '?? sub/junk.txt']);
    await service.discard(sub, ['sub/b.txt', 'sub/junk.txt']);
    expect(readFileSync(join(sub, 'b.txt'), 'utf8')).toBe('old\n');
    expect(existsSync(join(sub, 'junk.txt'))).toBe(false);
  });

  it('takes a path as it is written, not as a pattern that reaches its neighbours', async () => {
    const dir = repo();
    for (const folder of ['[id]', 'd']) {
      mkdirSync(join(dir, folder));
      writeFileSync(join(dir, folder, 'page.txt'), 'old\n');
    }
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'pages');
    for (const folder of ['[id]', 'd']) writeFileSync(join(dir, folder, 'page.txt'), 'new\n');

    await service.stage(dir, ['[id]/page.txt'], true);
    expect(await names(dir)).toEqual([' M d/page.txt', 'M  [id]/page.txt']);
    await service.stage(dir, ['[id]/page.txt'], false);
    expect((await service.diff(dir, '[id]/page.txt', null)).diff).not.toContain('d/page.txt b/d');
    await service.discard(dir, ['[id]/page.txt']);
    expect(readFileSync(join(dir, '[id]', 'page.txt'), 'utf8')).toBe('old\n');
    expect(readFileSync(join(dir, 'd', 'page.txt'), 'utf8')).toBe('new\n');
  });

  it('refuses paths that climb out of the repository, for every write', async () => {
    const dir = repo();
    for (const bad of ['../x', '/etc/passwd', 'a/../../b']) {
      await expect(service.stage(dir, [bad], true)).rejects.toThrow('path');
      await expect(service.discard(dir, [bad])).rejects.toThrow('path');
    }
    await expect(
      service.stage(
        dir,
        Array.from({ length: 501 }, (_, i) => `f${i}`),
        true,
      ),
    ).rejects.toThrow('too many');
  });

  it('lists branches, switches to an existing one only, and refuses names that are not branches', async () => {
    const dir = repo();
    git(dir, 'branch', 'topic');
    const list = await service.branches(dir);
    expect(list.map((b) => [b.name, b.current]).sort()).toEqual([
      ['main', true],
      ['topic', false],
    ]);
    expect(await service.switchBranch(dir, 'topic')).toBe('Switched to topic.');
    expect((await service.state(dir)).branch).toBe('topic');
    await expect(service.switchBranch(dir, 'nonexistent')).rejects.toThrow('no branch');
    await expect(service.switchBranch(dir, '--detach')).rejects.toThrow();
    await expect(service.switchBranch(dir, 'bad name')).rejects.toThrow();
  });

  it("compares a branch with its main line: files, commit count and each file's diff", async () => {
    const dir = repo();
    git(dir, 'switch', '-q', '-c', 'feature');
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n');
    writeFileSync(join(dir, 'new.txt'), 'brand new\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'feature work');
    writeFileSync(join(dir, 'more.txt'), 'more\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'more feature work');

    const result = await service.compare(dir);
    expect(result).toMatchObject({ base: 'main', ahead: 2 });
    expect(result.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual(['A more.txt', 'A new.txt', 'M a.txt']);
    expect((await service.diff(dir, 'a.txt', null, true)).diff).toContain('+three');
    expect((await service.diff(dir, 'a.txt', null, true)).context).toBe('one\ntwo\nthree\n');
    expect((await service.diff(dir, 'new.txt', null, true)).diff).toContain('+brand new');
  });

  it('has nothing to compare with when there is no main line', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-nobase-'));
    git(dir, 'init', '-q', '-b', 'trunk');
    writeFileSync(join(dir, 'f'), 'x');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'init');
    await expect(service.compare(dir)).rejects.toThrow('no main branch');
  });
});

describe('addWorktree', () => {
  it('makes a worktree on a new branch under .claude/worktrees, kept out of status, and reuses a branch that exists', async () => {
    const dir = repo();
    const service = createGitService();
    const path = await service.addWorktree(dir, 'PROJ-7');
    // macOS resolves the temp dir through /private.
    expect(path).toBe(realpathSync(join(dir, '.claude', 'worktrees', 'PROJ-7')));
    expect(git(path, 'branch', '--show-current').trim()).toBe('PROJ-7');
    expect(readFileSync(join(path, 'a.txt'), 'utf8')).toBe('one\ntwo\n');
    // The folder is excluded, so the main tree's status stays clean.
    expect(git(dir, 'status', '--porcelain')).toBe('');
    const state = await service.state(path);
    expect(state.worktree).toBe('PROJ-7');

    git(dir, 'branch', 'feat/old', 'HEAD~1');
    const old = await service.addWorktree(path, 'feat/old');
    expect(old).toBe(realpathSync(join(dir, '.claude', 'worktrees', 'feat-old')));
    expect(readFileSync(join(old, 'a.txt'), 'utf8')).toBe('one\n');
  });

  it('refuses a bad branch name, a folder that exists, and a directory outside any repository', async () => {
    const dir = repo();
    const service = createGitService();
    await expect(service.addWorktree(dir, 'bad..name')).rejects.toThrow();
    await service.addWorktree(dir, 'twice');
    await expect(service.addWorktree(dir, 'twice')).rejects.toThrow(/already exists/);
    await expect(service.addWorktree(mkdtempSync(join(tmpdir(), 'cw-plain-')), 'x')).rejects.toThrow();
  });
});

describe('push', () => {
  it('pushes the branch to origin, setting its upstream the first time, and says so when there is no remote', async () => {
    const dir = repo();
    const service = createGitService();
    await expect(service.push(dir)).rejects.toThrow();
    const remote = mkdtempSync(join(tmpdir(), 'cw-remote-'));
    git(remote, 'init', '-q', '--bare');
    git(dir, 'remote', 'add', 'origin', remote);
    expect(await service.push(dir)).toBe('Pushed main to origin.');
    expect((await service.state(dir)).upstream).toBe('origin/main');
    expect(git(remote, 'log', '--oneline', 'main').split('\n').filter(Boolean)).toHaveLength(2);
    git(dir, 'switch', '-q', '-c', 'topic');
    writeFileSync(join(dir, 'c.txt'), 'c\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'third');
    expect(await service.push(dir)).toBe('Pushed topic to origin.');
    expect((await service.state(dir)).upstream).toBe('origin/topic');
  });
});
