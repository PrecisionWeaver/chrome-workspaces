import type { Workspace } from '../../shared/protocol/workspace';
import { type ShownStatus, shownStatuses } from '../../shared/workspaces/attention';
import { layoutIds } from '../../shared/workspaces/layout';
import { followAppearance } from './app/appearance';
import { connectControl } from './app/helper-client';
import { select } from './background/selection';
import { terminalTheme } from './terminal/terminal-theme';
import { GRID_LAYOUT_KEY, onLayoutChange } from './tiling/layout-store';
import { createTiling } from './tiling/tiling';
import { $ } from './ui/dom';
import { menuItem, openMenu } from './ui/menu';

// The grid page: every pane of a layout side by side in one window. Focusing a pane selects its workspace, but
// does not bring that workspace's Chrome window forward, which would take the grid out from under you.

let workspaces: Workspace[] = [];
let statuses: Record<string, ShownStatus> = {};
const emptyEl = $<HTMLDivElement>('empty');
const addButton = $<HTMLButtonElement>('add');

const tiling = createTiling({
  container: $<HTMLDivElement>('tiles'),
  copyEdge: 'right',
  storageKey: () => GRID_LAYOUT_KEY,
  workspaces: () => workspaces,
  statuses: () => statuses,
  send: (message) => control.send(message),
  onFocus: (workspace) => void select(workspace),
  onChange() {
    emptyEl.hidden = tiling.layout.root !== null;
  },
});
followAppearance((theme) => tiling.setTheme(terminalTheme(theme)));

const control = connectControl((message) => {
  if (message.type === 'sessionReset') tiling.reattach(message.id);
  if (message.type !== 'state') return;
  workspaces = message.workspaces;
  statuses = shownStatuses(message.statuses, message.waiting);
  tiling.workspacesChanged();
  tiling.refreshHeaders();
});

tiling.render(true);
void tiling.load();
// The side panel can hand this page a layout while it is open.
onLayoutChange(GRID_LAYOUT_KEY, (layouts) => {
  if (JSON.stringify(layouts) === JSON.stringify(tiling.layouts)) return;
  tiling.replace(layouts);
  tiling.workspacesChanged();
});

addButton.addEventListener('click', () => {
  const open = new Set(layoutIds(tiling.layout));
  const items = workspaces.filter((ws) => !open.has(ws.id)).map((ws) => menuItem(ws.name, () => tiling.add(tiling.layout.focused, ws.id, 'right')));
  const { left, bottom } = addButton.getBoundingClientRect();
  openMenu(left, bottom, items.length ? items : [menuItem('Every workspace is already here', () => {}, { disabled: true })], 'ctx-menu');
});
