import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { SlashCommand } from '../../../shared/protocol/workspace';

/** The `key: value` lines between a file's opening `---` lines; a `>` or `|` value is its indented lines, joined by spaces. */
export function parseFrontmatter(text: string): Record<string, string> {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return {};
  const fields: Record<string, string> = {};
  let block: string | null = null;
  for (const line of lines.slice(1)) {
    if (line.trim() === '---') break;
    if (block && /^\s+\S/.test(line)) {
      fields[block] = fields[block] ? `${fields[block]} ${line.trim()}` : line.trim();
      continue;
    }
    block = null;
    const field = line.match(/^([\w-]+):\s*(.*?)\s*$/);
    if (!field) continue;
    const [, key, value] = field;
    if (/^[>|][-+]?$/.test(value)) {
      block = key;
      fields[key] = '';
    } else fields[key] = value.replace(/^(["'])(.*)\1$/, '$2');
  }
  return fields;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** A command file or a skill's folder as a command, unless its frontmatter keeps it from being typed. */
function entry(file: string, kind: SlashCommand['kind'], prefix: string, fallbackName: string): SlashCommand | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const fields = parseFrontmatter(text);
  if (fields['user-invocable'] === 'false') return null;
  // A command is named by its file; a skill by its own `name`, else its folder.
  const name = kind === 'skill' && fields.name ? fields.name : fallbackName;
  return { name: `${prefix}${name}`, kind, description: fields.description ?? '', argumentHint: fields['argument-hint'] ?? '' };
}

/** The `.md` files at `path`, or `path` itself when it is one. */
function commandsAt(path: string, prefix: string): SlashCommand[] {
  const files = isDir(path)
    ? list(path)
        .filter((name) => name.endsWith('.md'))
        .map((name) => join(path, name))
    : [path];
  return files.map((file) => entry(file, 'command', prefix, basename(file, '.md'))).filter((c) => c !== null);
}

/** The skill at `path`, or each skill folder under it, a level or two down. */
function skillsAt(path: string, prefix: string, depth = 2): SlashCommand[] {
  if (existsSync(join(path, 'SKILL.md'))) {
    const own = entry(join(path, 'SKILL.md'), 'skill', prefix, basename(path));
    return own ? [own] : [];
  }
  if (depth === 0) return [];
  return list(path)
    .map((name) => join(path, name))
    .filter(isDir)
    .flatMap((dir) => skillsAt(dir, prefix, depth - 1));
}

function paths(value: unknown, fallback: string): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string');
  return [fallback];
}

/** `dir` and each folder above it. */
function ancestors(dir: string): string[] {
  const found = [resolve(dir)];
  while (dirname(found[found.length - 1]) !== found[found.length - 1]) found.push(dirname(found[found.length - 1]));
  return found;
}

function inside(dir: string, parent: string): boolean {
  return dir === parent || dir.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);
}

/** Where each plugin claude loads in `cwd` is installed: a project's install covers the folders inside it, the nearest winning, else the one for every project. */
function installedPlugins(cwd: string, claudeDir: string, disabled: (key: string) => boolean): { name: string; root: string }[] {
  const installed = readJson(join(claudeDir, 'plugins', 'installed_plugins.json')) as { plugins?: Record<string, unknown> } | null;
  const plugins: { name: string; root: string }[] = [];
  for (const [key, entries] of Object.entries(installed?.plugins ?? {})) {
    if (!Array.isArray(entries) || disabled(key)) continue;
    let chosen: { root: string; depth: number } | null = null;
    for (const install of entries as { scope?: unknown; projectPath?: unknown; installPath?: unknown }[]) {
      if (typeof install?.installPath !== 'string') continue;
      const depth =
        install.scope === 'user'
          ? 0
          : typeof install.projectPath === 'string' && inside(resolve(cwd), resolve(install.projectPath))
            ? resolve(install.projectPath).length
            : -1;
      if (depth >= 0 && (!chosen || depth > chosen.depth)) chosen = { root: install.installPath, depth };
    }
    if (chosen) plugins.push({ name: key.split('@')[0], root: chosen.root });
  }
  return plugins;
}

/**
 * Every slash command and skill claude offers in `cwd`, as `/` would complete them there: the project's `.claude` and
 * those above it, your own in `claudeDir`, then each plugin's under its name, commands before skills. Read on every call,
 * so an installed or updated plugin shows up without a restart; whatever cannot be read is left out.
 */
export function readSlashCommands(cwd: string, claudeDir: string): SlashCommand[] {
  const projectDirs = ancestors(cwd)
    .map((dir) => join(dir, '.claude'))
    .filter((dir) => resolve(dir) !== resolve(claudeDir));
  const settings = [join(claudeDir, 'settings.json'), ...projectDirs.flatMap((dir) => [join(dir, 'settings.json'), join(dir, 'settings.local.json')])].map(
    (file) => (readJson(file) as { enabledPlugins?: Record<string, unknown> } | null)?.enabledPlugins ?? {},
  );
  const plugins = installedPlugins(cwd, claudeDir, (key) => settings.some((enabled) => enabled[key] === false));
  const manifests = plugins.map(({ name, root }) => ({
    name,
    root,
    manifest: (readJson(join(root, '.claude-plugin', 'plugin.json')) ?? {}) as { commands?: unknown; skills?: unknown },
  }));

  const own = [...projectDirs, claudeDir];
  const all = [
    ...own.flatMap((dir) => commandsAt(join(dir, 'commands'), '')),
    ...manifests.flatMap(({ name, root, manifest }) => paths(manifest.commands, 'commands').flatMap((path) => commandsAt(join(root, path), `${name}:`))),
    ...own.flatMap((dir) => skillsAt(join(dir, 'skills'), '', 1)),
    ...manifests.flatMap(({ name, root, manifest }) => paths(manifest.skills, 'skills').flatMap((path) => skillsAt(join(root, path), `${name}:`))),
  ];
  // The nearest definition of a name is the one claude uses.
  const seen = new Set<string>();
  return all.filter((command) => !seen.has(command.name) && seen.add(command.name));
}
