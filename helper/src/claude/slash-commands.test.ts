import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFrontmatter, readSlashCommands } from './slash-commands';

function write(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const md = (fields: string, body = '# Body\n') => `---\n${fields}\n---\n\n${body}`;

/** A home with a `.claude`, a project in it, and the `acme-kit` plugin installed for that project and for a sibling. */
function setup() {
  const home = mkdtempSync(join(tmpdir(), 'cw-slash-'));
  const claudeDir = join(home, '.claude');
  const project = join(home, 'code', 'app');
  const kit = join(claudeDir, 'plugins', 'cache', 'acme', 'acme-kit', '2.0.0');
  const oldKit = join(claudeDir, 'plugins', 'cache', 'acme', 'acme-kit', '1.0.0');
  const helper = join(claudeDir, 'plugins', 'cache', 'acme', 'helper', '1.0.0');
  write(
    join(claudeDir, 'plugins', 'installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: {
        'acme-kit@acme': [
          { scope: 'project', projectPath: join(home, 'code', 'other'), installPath: oldKit },
          { scope: 'project', projectPath: project, installPath: kit },
        ],
        'helper@acme': [{ scope: 'user', installPath: helper }],
      },
    }),
  );
  write(
    join(kit, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'acme-kit', commands: ['./.claude/commands/ship.md'], skills: ['./.claude/skills/testing', './.claude/skills/workflow'] }),
  );
  write(join(kit, '.claude', 'commands', 'ship.md'), md('description: Ship the branch.\nargument-hint: "<PROJ-123> [--draft]"'));
  write(join(kit, '.claude', 'skills', 'testing', 'SKILL.md'), md('name: testing\ndescription: Use when writing tests.'));
  write(join(kit, '.claude', 'skills', 'workflow', 'review', 'SKILL.md'), md('name: review\ndescription: >\n  Review the diff\n  against the spec.'));
  write(join(kit, '.claude', 'skills', 'workflow', 'hidden', 'SKILL.md'), md('name: hidden\ndescription: Internal.\nuser-invocable: false'));
  write(join(oldKit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'acme-kit', commands: ['./old.md'] }));
  write(join(oldKit, 'old.md'), md('description: Old.'));
  // No commands or skills in the manifest: the default folders.
  write(join(helper, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'helper' }));
  write(join(helper, 'commands', 'tidy.md'), md("description: 'Tidy up.'"));
  write(join(helper, 'skills', 'notes', 'SKILL.md'), md('description: Take notes.'));
  write(join(claudeDir, 'commands', 'standup.md'), md('description: Write the standup.'));
  write(join(claudeDir, 'skills', 'deploy', 'SKILL.md'), md('name: deploy\ndescription: Deploy it.'));
  write(join(project, '.claude', 'commands', 'seed.md'), 'Seed the database, no frontmatter.\n');
  return { home, claudeDir, project };
}

describe('parseFrontmatter', () => {
  it('reads plain, quoted and folded values, and nothing from a file without frontmatter', () => {
    expect(parseFrontmatter(md('a: one\nb: "two: three"\nc: >\n  four\n  five\nd: |\n  six\ne: \'seven\''))).toEqual({
      a: 'one',
      b: 'two: three',
      c: 'four five',
      d: 'six',
      e: 'seven',
    });
    expect(parseFrontmatter('# Just a heading\n')).toEqual({});
  });
});

describe('readSlashCommands', () => {
  it('lists the commands, then the skills, of the plugins installed for the directory, your own and the project’s', () => {
    const { claudeDir, project } = setup();
    expect(readSlashCommands(project, claudeDir)).toEqual([
      { name: 'seed', kind: 'command', description: '', argumentHint: '' },
      { name: 'standup', kind: 'command', description: 'Write the standup.', argumentHint: '' },
      { name: 'acme-kit:ship', kind: 'command', description: 'Ship the branch.', argumentHint: '<PROJ-123> [--draft]' },
      { name: 'helper:tidy', kind: 'command', description: 'Tidy up.', argumentHint: '' },
      { name: 'deploy', kind: 'skill', description: 'Deploy it.', argumentHint: '' },
      { name: 'acme-kit:testing', kind: 'skill', description: 'Use when writing tests.', argumentHint: '' },
      { name: 'acme-kit:review', kind: 'skill', description: 'Review the diff against the spec.', argumentHint: '' },
      { name: 'helper:notes', kind: 'skill', description: 'Take notes.', argumentHint: '' },
    ]);
  });

  it('takes a project’s install for a directory inside it, and leaves it out elsewhere', () => {
    const { home, claudeDir, project } = setup();
    const names = (cwd: string) => readSlashCommands(cwd, claudeDir).map((c) => c.name);
    expect(names(join(project, '.worktrees', 'feat-x'))).toContain('acme-kit:ship');
    expect(names(join(home, 'code', 'other'))).toContain('acme-kit:old');
    expect(names(join(home, 'code', 'other'))).not.toContain('acme-kit:ship');
    expect(names(join(home, 'code', 'app-two')).some((name) => name.startsWith('acme-kit:'))).toBe(false);
  });

  it('leaves out a plugin turned off in your settings or the project’s', () => {
    const { claudeDir, project } = setup();
    write(join(claudeDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'helper@acme': false } }));
    expect(readSlashCommands(project, claudeDir).some((c) => c.name.startsWith('helper:'))).toBe(false);
    write(join(project, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'acme-kit@acme': false } }));
    expect(readSlashCommands(project, claudeDir).some((c) => c.name.startsWith('acme-kit:'))).toBe(false);
  });

  it('lists nothing it cannot read, rather than failing', () => {
    const home = mkdtempSync(join(tmpdir(), 'cw-slash-'));
    expect(readSlashCommands(join(home, 'nowhere'), join(home, '.claude'))).toEqual([]);
    write(join(home, '.claude', 'plugins', 'installed_plugins.json'), '{ not json');
    write(join(home, '.claude', 'commands', 'standup.md'), md('description: Write the standup.'));
    expect(readSlashCommands(home, join(home, '.claude')).map((c) => c.name)).toEqual(['standup']);
  });
});
