import type { WebSocket } from 'ws';
import type { ControlToHelper } from '../../../shared/protocol/protocol';
import { errorMessage } from '../../../shared/protocol/errors';
import type { LoopEntry, LoopsEdit } from '../../../shared/workspaces/loop-draft';
import type { HubContext } from './hub';

export interface LoopsEditResult {
  ok: boolean;
  message: string;
}

/** What the Loops view changes: the loops file, the line for a free slot, a watcher's handled posts and its folder. */
export interface LoopsEditor {
  /** Throws when the loops file cannot be read. */
  read(): LoopsEdit;
  save(previous: string | null, entry: LoopEntry | null, version: string): LoopsEditResult;
  move(name: string, before: string | null, version: string): LoopsEditResult;
  /** `pr` starts it for a pull request, in a workspace of its own. */
  trigger(name: string, pr?: string): LoopsEditResult;
  cancel(name: string): LoopsEditResult;
  forgetSeen(key: string): LoopsEditResult;
  writeWatcherSettings(cwd: string, key: string, loops: string[], prLoops: string[]): LoopsEditResult;
}

export type LoopEditRequest = Extract<
  ControlToHelper,
  { type: 'getLoopsEdit' | 'saveLoop' | 'moveLoop' | 'triggerLoop' | 'cancelQueuedLoop' | 'forgetSeen' | 'writeWatcherSettings' }
>;

const TYPES = new Set(['getLoopsEdit', 'saveLoop', 'moveLoop', 'triggerLoop', 'cancelQueuedLoop', 'forgetSeen', 'writeWatcherSettings']);

export function isLoopEditRequest(message: ControlToHelper): message is LoopEditRequest {
  return TYPES.has(message.type);
}

/** Answers the Loops view: each change is reported to the asker, followed by the file as it now stands. */
export function handleLoopEdit(hub: HubContext, message: LoopEditRequest, ws: WebSocket): void {
  const editor = hub.options.loopsEditor;
  const sendEdit = () => {
    try {
      hub.sendTo(ws, { type: 'loopsEdit', edit: editor.read(), error: null });
    } catch (error) {
      hub.sendTo(ws, { type: 'loopsEdit', edit: null, error: errorMessage(error) });
    }
  };
  const report = (result: LoopsEditResult) => hub.sendTo(ws, { type: 'loopsResult', ...result });
  switch (message.type) {
    case 'getLoopsEdit':
      sendEdit();
      return;
    case 'saveLoop':
    case 'moveLoop': {
      const result =
        message.type === 'saveLoop' ? editor.save(message.previous, message.loop, message.version) : editor.move(message.name, message.before, message.version);
      report(result);
      sendEdit();
      // Every view that offers loops (the palette, New workspace) gets the new list.
      if (result.ok) {
        try {
          hub.send({ type: 'loops', loops: editor.read().loops, error: null });
        } catch (error) {
          hub.send({ type: 'loops', loops: [], error: errorMessage(error) });
        }
      }
      return;
    }
    case 'triggerLoop':
      report(editor.trigger(message.name, message.pr));
      sendEdit();
      return;
    case 'cancelQueuedLoop':
      report(editor.cancel(message.name));
      sendEdit();
      return;
    case 'forgetSeen':
      report(editor.forgetSeen(message.key));
      return;
    case 'writeWatcherSettings':
      report(editor.writeWatcherSettings(message.cwd, message.key, message.loops, message.prLoops));
      return;
  }
}
