import type { ControlToClient } from '../../../shared/protocol/protocol';
import type { SystemSnapshot } from '../../../shared/protocol/system';
import type { ActivitySection } from '../activity/activity-section';
import type { CreateView } from '../create/create-view';
import type { SettingsView } from '../settings/settings-view';
import type { LoopsView } from '../loops/loops-view';
import type { FileTree } from '../source-control/file-tree-view';
import type { GitView } from '../source-control/git-view';
import { $, el } from '../ui/dom';
import { formatCpu, formatKb, formatUsageShort, resourceTitle, resourceTotal } from '../ui/format';
import { planUsed, resetLabel } from '../../../shared/usage/plan-usage';
import type { Tiling } from '../tiling/tiling';
import type { WorkspaceList } from '../workspace-list/workspace-list';
import type { SessionAttachment } from './attach';
import type { ConversationSearch } from './conversation-search';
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

/** Routes each message from the helper's control connection to the view it is for, and keeps the state current. */
export function createMessageHandler({ state, views, session, tiling, showNotice, render }: MessageHandlerOptions): (message: ControlToClient) => void {
  const { creator, git, files, settings, activity, workspaceList, loopsView, conversations } = views;

  return (message) => {
    if (message.type === 'prompts') {
      state.prompts = message.prompts;
      creator.setPrompts(message.prompts, message.error);
    }
    if (message.type === 'commands') state.commands[message.id] = message.commands;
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
      showUsage(message.snapshot);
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

/** What the widened rail calls each plan limit, in the width of the rail; the others are left to Settings. */
const PLAN_LABELS: Record<string, string> = { five_hour: 'Session', seven_day: 'Week' };

/**
 * The helper's and every workspace's memory and CPU, rolled up in the list header; the same total as Settings. The rail
 * shows the CPU alone, and widened adds the memory and how much of the plan's limits is used, each under its label.
 */
function showUsage(snapshot: SystemSnapshot | null): void {
  const usage = $<HTMLSpanElement>('list-usage');
  usage.hidden = !snapshot;
  if (!snapshot) return;
  const figure = (label: string, value: string, className: string): HTMLElement => {
    const span = el('span', value, className);
    span.dataset.label = label;
    return span;
  };
  const { kb, cpu } = resourceTotal(snapshot);
  const [memory, percent] = formatUsageShort(kb, cpu);
  const plan = snapshot.plan.limits.flatMap((limit) => {
    if (!(limit.id in PLAN_LABELS)) return [];
    const used = planUsed(limit.percent);
    const span = figure(PLAN_LABELS[limit.id], `${used.percent}%`, `plan${used.level ? ` ${used.level}` : ''}`);
    span.title = `${limit.label}: ${used.percent}% of the plan's limit used\n${resetLabel(limit.resetsAt, Date.parse(snapshot.takenAt))}`;
    return [span];
  });
  usage.replaceChildren(figure('Memory', memory, 'memory'), figure('CPU', percent, 'cpu'), ...plan);
  usage.title = `${formatKb(kb)} · ${formatCpu(cpu)}\n${resourceTitle(snapshot)}`;
}
