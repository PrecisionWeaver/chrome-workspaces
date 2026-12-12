import { languageFor } from '../../../shared/lib/language';
import type { ControlToClient } from '../../../shared/protocol/protocol';
import { el } from '../ui/dom';
import { showDiffView } from './git-diff';
import type { GitViewContext } from './git-view';
import { highlightCode } from './highlight';

/** Opens a file of the repository, as it is in the working tree, in the diff view's place. */
export function openFile(ctx: GitViewContext, path: string): void {
  if (!ctx.workspaceId) return;
  ctx.comparing = false;
  ctx.openSha = null;
  ctx.openPath = path;
  ctx.openKind = 'file';
  showDiffView(ctx, path, 'Working tree');
  ctx.send({ type: 'fileRead', id: ctx.workspaceId, path });
}

/** Draws a file's text with a line-number gutter and syntax colour, or says why there is none to show. */
export function renderFile(ctx: GitViewContext, message: Extract<ControlToClient, { type: 'fileRead' }>): void {
  if (message.binary) {
    ctx.diffMeta.textContent = 'Binary';
    ctx.diffBody.replaceChildren(el('div', 'A binary file; nothing to show as text.', 'git-empty'));
    return;
  }
  const lines = message.content.split('\n');
  // The newline a file ends with is not an empty line.
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  const language = languageFor(message.path);
  ctx.diffMeta.textContent = `${lines.length} line${lines.length === 1 ? '' : 's'} · ${language ?? 'plain text'}`;
  ctx.diffBody.style.setProperty('--diff-gutter', `${Math.max(2, String(lines.length).length)}ch`);
  const view = el('div', '', 'code-view');
  const gutter = el('div', '', 'code-gutter');
  gutter.append(...lines.map((_, index) => el('div', String(index + 1), 'code-num')));
  const code = el('code', '', 'code-text');
  // highlight.js escapes the file's own text and adds only its own spans.
  code.innerHTML = highlightCode(lines.join('\n'), language);
  const pre = el('pre', '', 'code-pre');
  pre.append(code);
  view.append(gutter, pre);
  ctx.diffBody.replaceChildren(view);
  if (message.truncated) ctx.diffBody.append(el('div', 'File truncated.', 'git-empty'));
}
