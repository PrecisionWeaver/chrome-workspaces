import type { ControlToClient } from '../../../shared/protocol/protocol';
import type { ReplyRow } from '../replies/reply-row';
import type { ActivitySection } from '../activity/activity-section';
import type { CreateView } from '../create/create-view';
import type { SettingsView } from '../settings/settings-view';
import type { LoopsView } from '../loops/loops-view';
import type { FileTree } from '../source-control/file-tree-view';
import type { GitView } from '../source-control/git-view';
import { $ } from '../ui/dom';
import type { Tiling } from '../tiling/tiling';
import type { WorkspaceList } from '../workspace-list/workspace-list';
import type { SessionAttachment } from './attach';
import type { ConversationSearch } from './conversation-search';
import { createFigures } from './figures';
import type { PanelState } from './state';

/** The views a control message can be for. */
export interface MessageViews {
  creator: Pick<CreateView, 'setPrompts' | 'setLoops' | 'setTemplates' | 'setRepos' | 'setPrDetails' | 'setPrThreads'>;
  git: Pick<GitView, 'setState' | 'setCommit' | 'setDiff' | 'setFile' | 'setResult' | 'setBranches' | 'setChecks' | 'setCompare' | 'refresh'>;
  files: Pick<FileTree, 'setTree' | 'setChanged'>;
  settings: Pick<
    SettingsView,
    'setTimeline' | 'setUpdates' | 'setSystem' | 'setResult' | 'setConfigEdit' | 'setConfigSaved' | 'setLog' | 'download' | 'warningCount' | 'setupRemaining'
  >;
  activity: Pick<ActivitySection, 'setActivity'>;
  workspaceList: Pick<WorkspaceList, 'render' | 'showSessions'>;
  loopsView: Pick<LoopsView, 'setEdit' | 'setResult' | 'setRuns' | 'setCommands'>;
  /** The palette's search of the conversations. */
  conversations: Pick<ConversationSearch, 'receive'>;
  replyRow: Pick<ReplyRow, 'setSuggestions'>;
}

export interface MessageHandlerOptions {
  state: PanelState;
  views: MessageViews;
  session: Pick<SessionAttachment, 'attachedId' | 'detach'>;
  tiling: Pick<Tiling, 'workspacesChanged' | 'reattach'>;
  showNotice: (text: string) => void;
  /** Redraws the panel after a change to the state. */
  render: () => void;
}

/** What to say of a request the helper refused: a value in it was too long, or an older helper does not know it. */
function describeRejection(request: string): string {
  const what: Record<string, string> = {
    create: 'The workspace was not created',
    gitSave: 'Nothing was committed',
    sendText: 'Nothing was pasted',
    saveLoop: 'The loop was not saved',
  };
  return `${what[request] ?? `The helper refused a request (${request})`}: something in it was too long, or the helper needs a restart to match the panel.`;
}

/** Routes each message from the helper's control connection to the view it is for, and keeps the state current. */
export function createMessageHandler({ state, views, session, tiling, showNotice, render }: MessageHandlerOptions): (message: ControlToClient) => void {
  const { creator, git, files, settings, activity, workspaceList, loopsView, conversations, replyRow } = views;
  const figures = createFigures($<HTMLDivElement>('list-usage'));

  return (message) => {
    if (message.type === 'prompts') {
      state.prompts = message.prompts;
      creator.setPrompts(message.prompts, message.error);
    }
    if (message.type === 'commands') state.commands[message.id] = message.commands;
    if (message.type === 'replies') replyRow.setSuggestions(message);
    if (message.type === 'loops') {
      state.loops = message.loops;
      creator.setLoops(message.loops, message.error);
    }
    if (message.type === 'loopsEdit') loopsView.setEdit(message);
    if (message.type === 'commandsIn') loopsView.setCommands(message);
    if (message.type === 'loopsResult') loopsView.setResult(message);
    if (message.type === 'loopRuns') {
      state.loopRuns = message.runs;
      loopsView.setRuns();
      render();
    }
    // A prompt pasted from the palette shows in the terminal; only a failure needs saying.
    if (message.type === 'sent' && !message.ok) showNotice(message.message);
    if (message.type === 'templates') creator.setTemplates(message.templates, message.error);
    if (message.type === 'repos') creator.setRepos(message.repos);
    if (message.type === 'conversationResults') conversations.receive(message);
    if (message.type === 'history') {
      state.history = message.entries;
      workspaceList.render();
    }
    if (message.type === 'timeline') settings.setTimeline(message);
    if (message.type === 'activity') activity.setActivity(message);
    if (message.type === 'updates') settings.setUpdates(message);
    if (message.type === 'system') {
      settings.setSystem(message);
      state.jiraBase = message.snapshot?.config.jiraBaseUrl ?? state.jiraBase;
      const attention = settings.warningCount + settings.setupRemaining;
      $<HTMLButtonElement>('settings-open').classList.toggle('has-warning', attention > 0);
      $<HTMLButtonElement>('settings-open').title = attention ? `Settings · ${attention} to look at` : 'Settings';
      figures.show(message.snapshot);
    }
    // Closing a shell's pane ends it through an admin action, which is not Settings' to report.
    if (message.type === 'adminResult' && message.action !== 'endShell') settings.setResult(message);
    if (message.type === 'configEdit') settings.setConfigEdit(message);
    if (message.type === 'configSaved') settings.setConfigSaved(message);
    if (message.type === 'systemLog') settings.setLog(message.text);
    if (message.type === 'exportData') settings.download(message.json);
    if (message.type === 'sessionReset') {
      // The helper replaced this workspace's session; whichever terminal shows it attaches to the new one.
      tiling.reattach(message.id);
      if (session.attachedId() === message.id) {
        session.detach();
        render();
      }
    }
    if (message.type === 'git') {
      git.setState(message);
      files.setChanged(message.state?.files ?? []);
    }
    if (message.type === 'fileTree') files.setTree(message);
    if (message.type === 'fileRead') git.setFile(message);
    if (message.type === 'gitCommit') git.setCommit(message);
    if (message.type === 'gitDiff') git.setDiff(message);
    if (message.type === 'gitResult') git.setResult(message);
    if (message.type === 'gitBranches') git.setBranches(message);
    if (message.type === 'gitChecks') git.setChecks(message);
    if (message.type === 'gitCompare') git.setCompare(message);
    if (message.type === 'prDetails') creator.setPrDetails(message.url, message.details, message.error);
    if (message.type === 'prThreads') creator.setPrThreads(message);
    if (message.type === 'createError') showNotice(message.message);
    if (message.type === 'rejected') showNotice(describeRejection(message.request));
    if (message.type === 'sessions') workspaceList.showSessions(message);
    if (message.type !== 'state') return;
    state.selectJoiners(message.workspaces);
    state.returnToParent(message.workspaces);
    const shown = state.current();
    const wasStatus = shown ? state.statuses[shown.id] : undefined;
    state.workspaces = message.workspaces;
    state.statuses = message.statuses;
    state.codeModeDefault = message.codeModeDefault;
    state.waiting = message.waiting;
    // Claude starting or finishing work means files likely changed.
    if (shown && state.statuses[shown.id] !== wasStatus) git.refresh();
    state.reviews = message.reviews;
    // Panes of workspaces that are gone close, and a copy that was asked for is placed.
    tiling.workspacesChanged();
    render();
  };
}
