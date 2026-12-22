import type { SystemSnapshot } from '../../../shared/protocol/system';
import { el } from '../ui/dom';
import { formatBytes, homePath } from '../ui/format';
import { actions, card, endActions, guarded, mono, paths, plain, row, type SettingsContext, stackedRow } from './settings-parts';

/** Storage the helper keeps, with the ways to clear it. */
export function dataCard(ctx: SettingsContext, s: SystemSnapshot): HTMLElement {
  return card(
    'Data',
    row('Uploads', formatBytes(s.storage.uploadsBytes), 'Files dropped or pasted into terminals; deleted after a week'),
    row('Helper log', formatBytes(s.storage.logBytes)),
    row('Data folder', formatBytes(s.storage.dataBytes)),
    actions(
      guarded(ctx, 'clear-uploads', 'Clear uploads', 'Delete all uploads?', () => ctx.request({ action: 'clearUploads' })),
      guarded(ctx, 'clear-log', 'Clear log', 'Empty the log?', () => ctx.request({ action: 'clearLog' })),
      plain(
        'Prune worktrees',
        () => ctx.request({ action: 'pruneWorktrees' }),
        "Removes git records of worktrees whose folders are gone, in each workspace's repository",
      ),
      plain('Export workspaces', () => ctx.send({ type: 'exportData' }), 'Downloads the workspace list as JSON'),
    ),
  );
}

/** The effective config: what the helper read from its file and where it came from, with a button to edit the fields that apply at once. */
export function configCard(s: SystemSnapshot, onEdit: () => void): HTMLElement {
  const { config, helper, setup } = s;
  const repoDirs = Object.entries(config.repoDirs).map(([repo, dir]) => {
    const line = el('div', '', 'repo-dir');
    line.append(mono(repo), paths(dir));
    return line;
  });
  return card(
    'Configuration',
    el(
      'p',
      `Read from ${homePath(helper.configPath)}. Edit sets the default directory, model, command and prompts; for the rest, edit the file and restart the helper.`,
      'settings-note',
    ),
    ...(setup.configProblems.length ? [row('Ignored entries', el('span', setup.configProblems.join('\n'), 'bad'))] : []),
    row('Default directory', paths(config.defaultCwd)),
    row('Prompts file', paths(config.promptsFile)),
    row('Default model', config.defaultModel ?? "claude's own"),
    row('Command', config.claudeCommand),
    ...(config.claudeArgs.length ? [row('Claude arguments', mono(config.claudeArgs.join(' ')))] : []),
    ...(config.promptsFiles.length ? [row('Team prompts', paths(...config.promptsFiles))] : []),
    ...(config.templatesFile ? [row('Team templates', paths(config.templatesFile))] : []),
    row('Loops', paths(config.loopsFile)),
    row('Loop runs at once', String(config.maxLoopRuns)),
    row('Hold loop runs at', config.loopUsageLimit >= 100 ? 'never' : `${config.loopUsageLimit}% plan usage`),
    row('Review list refresh', `every ${config.reviewPollMinutes === 1 ? 'minute' : `${config.reviewPollMinutes} minutes`}`),
    row('Repo folders', config.repoRoots.length ? paths(...config.repoRoots) : 'none'),
    repoDirs.length ? stackedRow('Repo directories', ...repoDirs) : row('Repo directories', 'none'),
    row('Watched repos', config.watchRepos.length ? mono(config.watchRepos.join('\n')) : 'none'),
    row('Jira', config.jiraBaseUrl ? mono(config.jiraBaseUrl) : 'none'),
    row(
      'Prices',
      mono(
        Object.entries(config.pricing)
          .map(([family, r]) => `${family}: $${r.input} in / $${r.output} out`)
          .join('\n'),
      ),
    ),
    row('Warn above', `${config.limits.memoryWarnMb} MB per workspace\nservers idle ${config.limits.idleServerHours} h`),
    endActions(plain('Edit', onEdit, 'Change the default directory, model, command and prompts file, and the prompts note itself')),
  );
}
