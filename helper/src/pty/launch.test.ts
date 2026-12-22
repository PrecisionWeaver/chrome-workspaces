import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Workspace } from '../../../shared/protocol/workspace';
import { launchSpec, monitorSpec, shellSpec } from './launch';

const workspace: Workspace = {
  id: 'ws-0123abcd',
  name: 'PROJ-1',
  ticket: 'PROJ-1',
  cwd: '/Users/me/project',
  url: null,
  windowId: 1,
  groupId: null,
  grouped: false,
  resume: null,
  pinned: false,
  color: null,
  model: null,
  codeMode: null,
  remote: false,
  lastTabUrls: [],
  pr: null,
  prompt: null,
  parent: null,
  loop: null,
  createdAt: '2026-01-01T00:00:00Z',
};
const RESUME = '169128c8-8b10-48e0-993f-a743c8fad9ef';
const start = (args = '') => `claude${args}`;

describe('launchSpec', () => {
  it('starts in the workspace directory, or in the one it is given', () => {
    expect(launchSpec(workspace, { shell: '/bin/zsh', resumeId: null }).cwd).toBe('/Users/me/project');
    expect(launchSpec(workspace, { shell: '/bin/zsh', resumeId: RESUME, cwd: '/Users/me/project/.worktrees/topic' }).cwd).toBe(
      '/Users/me/project/.worktrees/topic',
    );
  });

  it('starts claude in a login shell that remains after it quits', () => {
    const spec = launchSpec(workspace, { shell: '/bin/zsh', resumeId: null });
    expect(spec).toMatchObject({ id: 'ws-0123abcd', command: '/bin/zsh', cwd: '/Users/me/project' });
    expect(spec.args).toEqual(['-l', '-i', '-c', `${start()}; exec /bin/zsh -l -i`]);
  });

  it('starts a configured wrapper with the same arguments, falling back to claude when the shell cannot find it', () => {
    const spec = launchSpec({ ...workspace, model: 'opus' }, { shell: '/bin/zsh', resumeId: null, command: 'wrap' });
    expect(spec.args[3]).toBe("if command -v wrap >/dev/null 2>&1; then wrap --model 'opus'; else claude --model 'opus'; fi; exec /bin/zsh -l -i");
  });

  it('puts the configured arguments first, quoted, for claude and for a wrapper alike', () => {
    const args = ['--permission-mode', 'acceptEdits', '--add-dir', '/Users/me/shared'];
    const spec = launchSpec({ ...workspace, model: 'opus' }, { shell: '/bin/zsh', resumeId: null, args });
    expect(spec.args[3]).toBe(`${start(" '--permission-mode' 'acceptEdits' '--add-dir' '/Users/me/shared' --model 'opus'")}; exec /bin/zsh -l -i`);
    const wrapped = launchSpec(workspace, { shell: '/bin/zsh', resumeId: null, command: 'wrap', args: ['--verbose'] });
    expect(wrapped.args[3]).toBe("if command -v wrap >/dev/null 2>&1; then wrap '--verbose'; else claude '--verbose'; fi; exec /bin/zsh -l -i");
  });

  it('adds the status hooks through the environment, so the path is never parsed as shell syntax', () => {
    const spec = launchSpec(workspace, { shell: '/bin/zsh', resumeId: RESUME, hooksFile: '/Users/me/.chrome-workspaces/hooks.json' });
    expect(spec.args[3]).toContain(`${start(` --resume ${RESUME} --settings "$CW_HOOKS"`)} ||`);
    expect(spec.env).toMatchObject({ CW_HOOKS: '/Users/me/.chrome-workspaces/hooks.json' });
    expect(launchSpec(workspace, { shell: '/bin/zsh', resumeId: null, hooksFile: null }).env).not.toHaveProperty('CW_HOOKS');
  });

  it('leaves a zsh behind that reads the helper’s startup files, keeping the person’s ZDOTDIR for them to find theirs', () => {
    const spec = launchSpec(workspace, {
      shell: '/bin/zsh',
      resumeId: null,
      hooksFile: '/Users/me/.chrome-workspaces/hooks.json',
      zshDir: '/Users/me/.chrome-workspaces/shell/zsh',
    });
    expect(spec.args[3].endsWith(`; CW_USER_ZDOTDIR="\${ZDOTDIR-}" ZDOTDIR="$CW_ZSH_DIR" exec /bin/zsh -l -i`)).toBe(true);
    expect(spec.env).toMatchObject({ CW_ZSH_DIR: '/Users/me/.chrome-workspaces/shell/zsh' });
    // Not for another shell, and not without hooks to pass.
    expect(launchSpec(workspace, { shell: '/bin/bash', resumeId: null, hooksFile: '/h.json', zshDir: '/z' }).args[3].endsWith('; exec /bin/bash -l -i')).toBe(
      true,
    );
    expect(launchSpec(workspace, { shell: '/bin/zsh', resumeId: null, zshDir: '/z' }).args[3].endsWith('; exec /bin/zsh -l -i')).toBe(true);
  });

  it('resumes a known Claude session by id', () => {
    expect(launchSpec(workspace, { shell: '/bin/zsh', resumeId: RESUME }).args[3]).toContain(`${start(` --resume ${RESUME}`)} ||`);
  });

  it('attaches to the session instead when a resume fails because it is still running in the background', () => {
    // A claude that refuses every resume and lists these sessions; what it is asked to attach to is printed.
    const attached = (agents: object[]) => {
      const bin = mkdtempSync(join(tmpdir(), 'cw-claude-'));
      writeFileSync(join(bin, 'agents.json'), JSON.stringify(agents, null, 2));
      writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in agents) cat "${bin}/agents.json" ;; attach) echo "attach $2" ;; *) exit 1 ;; esac\n`);
      chmodSync(join(bin, 'claude'), 0o755);
      const command = launchSpec(workspace, { shell: '/bin/sh', resumeId: RESUME }).args[3]!.replace(/; exec .*$/, '');
      return spawnSync('/bin/sh', ['-c', command], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' }).stdout.trim();
    };
    const other = { pid: 1, id: '0b7c1b4a', kind: 'background', sessionId: '0b7c1b4a-1234-4abc-8def-0123456789ab' };
    expect(attached([other, { pid: 2, id: '169128c8', kind: 'background', sessionId: RESUME }])).toBe('attach 169128c8');
    // After a /clear the job keeps its id while its session has a new one.
    expect(attached([other, { pid: 2, id: 'aaaaaaaa', kind: 'background', sessionId: RESUME }])).toBe('attach aaaaaaaa');
    // One in a terminal has no job to attach to, and one that is not listed is not running.
    expect(attached([other, { pid: 2, kind: 'interactive', sessionId: RESUME }])).toBe('');
    expect(attached([other])).toBe('');
  });

  it('falls back to attach after a wrapper command too, and never for a new conversation', () => {
    const wrapped = launchSpec(workspace, { shell: '/bin/zsh', resumeId: RESUME, command: 'hr' }).args[3]!;
    expect(wrapped).toContain(`else claude --resume ${RESUME}; fi || { cw_job="$(claude agents --json`);
    expect(launchSpec(workspace, { shell: '/bin/zsh', resumeId: null }).args[3]).not.toContain('attach');
  });

  it('ignores a resume id that is not a plain session uuid', () => {
    const spec = launchSpec(workspace, { shell: '/bin/zsh', resumeId: `${RESUME}; rm -rf ~` });
    expect(spec.args[3]).toBe(`${start()}; exec /bin/zsh -l -i`);
  });

  it('passes the chosen model, else the default, and drops one that is not a plain id', () => {
    const options = { shell: '/bin/zsh', resumeId: null };
    expect(launchSpec({ ...workspace, model: 'opus' }, options).args[3]).toBe(`${start(" --model 'opus'")}; exec /bin/zsh -l -i`);
    expect(launchSpec(workspace, { ...options, defaultModel: 'sonnet' }).args[3]).toBe(`${start(" --model 'sonnet'")}; exec /bin/zsh -l -i`);
    expect(launchSpec({ ...workspace, model: 'opus' }, { ...options, defaultModel: 'sonnet' }).args[3]).toContain("--model 'opus'");
    expect(launchSpec({ ...workspace, model: "x'; rm -rf ~; '" }, options).args[3]).toBe(`${start()}; exec /bin/zsh -l -i`);
  });

  it('puts the model before the resume id', () => {
    expect(launchSpec({ ...workspace, model: 'opus[1m]' }, { shell: '/bin/zsh', resumeId: RESUME }).args[3]).toContain(
      `${start(` --model 'opus[1m]' --resume ${RESUME}`)} ||`,
    );
  });

  it('tags the session with its workspace and ticket', () => {
    expect(launchSpec(workspace, { shell: '/bin/zsh', resumeId: null }).env).toEqual({ CW_WORKSPACE_ID: 'ws-0123abcd', DEVSPACE_TICKET: 'PROJ-1' });
    expect(launchSpec({ ...workspace, ticket: null }, { shell: '/bin/zsh', resumeId: null }).env).toEqual({ CW_WORKSPACE_ID: 'ws-0123abcd' });
  });

  it('sends the prompt as the first message through the environment, never the command', () => {
    const prompt = `/code-review "it's" $(touch /tmp/pwned) \`id\``;
    const spec = launchSpec({ ...workspace, prompt }, { shell: '/bin/zsh', resumeId: null });
    expect(spec.args[3]).toBe(`${start(' "$CW_PROMPT"')}; unset CW_PROMPT; exec /bin/zsh -l -i`);
    expect(spec.env?.CW_PROMPT).toBe(prompt);
  });

  it('keeps a prompt that starts with a dash from being read as an option, after every option of its own', () => {
    const spec = launchSpec(
      { ...workspace, prompt: '- fix the login bug', remote: true },
      { shell: '/bin/zsh', resumeId: null, hooksFile: '/Users/me/hooks.json' },
    );
    expect(spec.args[3]).toContain(`${start(' --remote-control "$CW_REMOTE_NAME" --settings "$CW_HOOKS" -- "$CW_PROMPT"')};`);
  });

  it('resumes rather than re-sending the prompt', () => {
    const spec = launchSpec({ ...workspace, prompt: 'go' }, { shell: '/bin/zsh', resumeId: RESUME });
    expect(spec.args[3]).toContain(`${start(` --resume ${RESUME}`)} ||`);
    expect(spec.env).not.toHaveProperty('CW_PROMPT');
  });
});

describe('monitorSpec', () => {
  it('runs btop, or top without it, in a login shell that ends with the program', () => {
    expect(monitorSpec('/bin/zsh', '/Users/me')).toEqual({
      id: 'monitor',
      command: '/bin/zsh',
      args: ['-l', '-i', '-c', 'if command -v btop >/dev/null 2>&1; then exec btop; else exec top; fi'],
      cwd: '/Users/me',
    });
  });
});

describe('shellSpec', () => {
  it('is a plain login shell with no workspace in its environment, so a claude typed in it is not tracked', () => {
    const spec = shellSpec('/bin/zsh', '/Users/me/code');
    expect(spec).toEqual({ id: 'shell', command: '/bin/zsh', args: ['-l', '-i'], cwd: '/Users/me/code' });
    expect(shellSpec('/bin/zsh', '/Users/me/code/app', 'shell-ws-0123abcd')).toMatchObject({ id: 'shell-ws-0123abcd', cwd: '/Users/me/code/app' });
    expect(spec).not.toHaveProperty('env');
  });

  it('turns Remote Control on, named after the workspace through the environment, for a workspace that asks for it', () => {
    expect(launchSpec(workspace, { shell: '/bin/zsh', resumeId: null }).args[3]).not.toContain('--remote-control');
    const spec = launchSpec({ ...workspace, name: "Conductor's $(desk)", remote: true }, { shell: '/bin/zsh', resumeId: RESUME });
    expect(spec.args[3]).toContain(' --remote-control "$CW_REMOTE_NAME"');
    expect(spec.args[3]).not.toContain('desk');
    expect(spec.env).toMatchObject({ CW_REMOTE_NAME: "Conductor's $(desk)" });
  });

  it('puts the folder holding cw last on the PATH, through the environment', () => {
    expect(launchSpec(workspace, { shell: '/bin/zsh', resumeId: null }).args[3]).not.toContain('PATH');
    const spec = launchSpec(workspace, { shell: '/bin/zsh', resumeId: null, binDir: '/Users/me/chrome-workspaces/bin/shims' });
    expect(spec.args[3].startsWith('export PATH="$PATH:$CW_BIN_DIR"; claude')).toBe(true);
    expect(spec.env).toMatchObject({ CW_BIN_DIR: '/Users/me/chrome-workspaces/bin/shims' });
  });

  it('sets Code Mode on or off for a workspace that picks one, and leaves it to claude otherwise', () => {
    const env = (codeMode: boolean | null) => launchSpec({ ...workspace, codeMode }, { shell: '/bin/zsh', resumeId: null }).env;
    expect(env(true)).toMatchObject({ CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1', CW_CODE_MODE: '1' });
    expect(env(false)).toMatchObject({ CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '0', CW_CODE_MODE: '0' });
    expect(env(null)).not.toHaveProperty('CLAUDE_CODE_EXPERIMENTAL_CODE_MODE');
    expect(env(null)).not.toHaveProperty('CW_CODE_MODE');
  });
});
