import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isZsh, writeZshStartupFiles } from './shell-init';

const ZSH = '/bin/zsh';

/** A home with its own startup files, a fake `claude` that prints its arguments, and our files written beside them. */
function world(userDir: 'home' | 'zdotdir' = 'home') {
  const root = mkdtempSync(join(tmpdir(), 'cw-shell-'));
  const home = join(root, 'home');
  const theirs = userDir === 'home' ? home : join(root, 'their-zsh');
  const bin = join(root, 'bin');
  for (const dir of [home, theirs, bin]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nprintf "ARGS:"; for a in "$@"; do printf "[%s]" "$a"; done; echo\n');
  chmodSync(join(bin, 'claude'), 0o755);
  writeFileSync(join(theirs, '.zshenv'), 'export FROM_ZSHENV=1\n');
  writeFileSync(join(theirs, '.zprofile'), 'export FROM_ZPROFILE=1\n');
  writeFileSync(join(theirs, '.zshrc'), `export FROM_ZSHRC=1\npath=(${bin} $path)\n`);
  writeFileSync(join(theirs, '.zlogin'), 'export FROM_ZLOGIN=1\n');
  const hooks = join(root, 'hooks.json');
  writeFileSync(hooks, '{}');
  const zshDir = writeZshStartupFiles(join(root, 'data'));
  /** Runs a command in a login, interactive zsh started the way a workspace's left-behind shell is. */
  const run = (command: string, env: Record<string, string> = {}) =>
    execFileSync(ZSH, ['-l', '-i', '-c', command], {
      encoding: 'utf8',
      env: {
        HOME: home,
        PATH: `${bin}:/usr/bin:/bin`,
        TERM: 'dumb',
        ZDOTDIR: zshDir,
        CW_ZSH_DIR: zshDir,
        CW_USER_ZDOTDIR: userDir === 'home' ? '' : theirs,
        CW_WORKSPACE_ID: 'ws-0123abcd',
        CW_HOOKS: hooks,
        ...env,
      },
    }).trim();
  return { run, hooks, theirs, zshDir };
}

describe.skipIf(!existsSync(ZSH))('the zsh startup files of a workspace shell', () => {
  it('runs every one of the person’s own startup files, from their home', () => {
    const { run } = world();
    expect(run('echo $FROM_ZSHENV$FROM_ZPROFILE$FROM_ZSHRC$FROM_ZLOGIN')).toBe('1111');
  });

  it('reads them from the person’s own ZDOTDIR when they have one, and leaves ZDOTDIR as they had it', () => {
    const { run, theirs } = world('zdotdir');
    expect(run('echo $FROM_ZSHENV$FROM_ZPROFILE$FROM_ZSHRC$FROM_ZLOGIN $ZDOTDIR')).toBe(`1111 ${theirs}`);
    expect(world().run(`echo "[\${ZDOTDIR-unset}][\${CW_USER_ZDOTDIR-unset}]"`)).toBe('[unset][unset]');
  });

  it('keeps the shell’s history in the person’s own file', () => {
    const { run, zshDir } = world();
    expect(run('echo "$HISTFILE"', { HISTFILE: `${zshDir}/.zsh_history` })).toMatch(/\/home\/\.zsh_history$/);
    expect(run('echo "$HISTFILE"')).not.toContain(zshDir);
  });

  it('starts a claude typed by hand with the hooks, ahead of what was typed', () => {
    const { run, hooks } = world();
    expect(run('claude')).toBe(`ARGS:[--settings][${hooks}]`);
    expect(run('claude --resume "fix the bug"')).toBe(`ARGS:[--settings][${hooks}][--resume][fix the bug]`);
  });

  it('runs claude’s own subcommands as typed', () => {
    const { run } = world();
    expect(run('claude mcp list')).toBe('ARGS:[mcp][list]');
    expect(run('claude update')).toBe('ARGS:[update]');
  });

  it('leaves claude alone outside a workspace, or when the hooks file is gone', () => {
    const { run } = world();
    expect(run('claude hi', { CW_WORKSPACE_ID: '' })).toBe('ARGS:[hi]');
    expect(run('claude hi', { CW_HOOKS: '/nowhere/hooks.json' })).toBe('ARGS:[hi]');
  });

  it('writes the four files where zsh looks, and knows a zsh by its name', () => {
    const { zshDir } = world();
    for (const name of ['.zshenv', '.zprofile', '.zshrc', '.zlogin']) expect(readFileSync(join(zshDir, name), 'utf8')).toContain(name);
    expect(isZsh('/bin/zsh')).toBe(true);
    expect(isZsh('/opt/homebrew/bin/zsh')).toBe(true);
    expect(isZsh('/bin/bash')).toBe(false);
  });
});
