import type { SystemSnapshot } from '../../../shared/protocol/system';
import { planUsed, resetLabel } from '../../../shared/usage/plan-usage';
import { combineHistory } from '../../../shared/usage/resources';
import { FIGURES, type FigureId, loadPrefs, onPrefsChange, savePrefs } from '../app/prefs';
import { el } from '../ui/dom';
import { cpuShare, formatCpu, formatKb, formatLoad, formatUsageShort, macLoad, resourceTitle, resourceTotal } from '../ui/format';
import { miniRing } from '../ui/ring';
import { coreLines, trend, trendPending } from '../ui/sparkline';

/** The plan limits shown here, and what each is called in the width of the rail; the others are left to Settings. */
const PLAN_FIGURES: Record<string, { id: FigureId; label: string }> = { five_hour: { id: 'session', label: '5h' }, seven_day: { id: 'week', label: 'Week' } };

/** How many readings of the cores are kept: a quarter of an hour of them, at one every 15 seconds. */
const CORE_READINGS = 60;

interface Figure {
  id: FigureId;
  label: string;
  value: string;
  className: string;
  title: string;
  picture: SVGSVGElement;
}

function figuresOf(snapshot: SystemSnapshot, coreReadings: readonly number[][]): Figure[] {
  const { kb, cpu } = resourceTotal(snapshot);
  const share = cpuShare(snapshot, cpu);
  // Which core a process is on is not known, so the lines are of the whole Mac, and the figure over them is too.
  const load = macLoad(snapshot);
  // Until then it is the workspaces' use of one core: their share of all of them mostly rounds to nothing.
  const [memory, percent] = formatUsageShort(kb, load ?? cpu);
  const title = `${formatKb(kb)} · ${formatCpu(share)}\n${resourceTitle(snapshot)}`;
  const cpuTitle =
    load === undefined
      ? title
      : `Everything on this Mac: ${formatLoad(load)} of its ${snapshot.machine?.cores} cores, the bold line; the faint one is the busiest core\nWorkspaces and the helper: ${title}`;
  const memoryLine = trend(combineHistory(snapshot.sessions).map((sample) => sample.rssKb));
  const plan = snapshot.plan.limits.flatMap((limit): Figure[] => {
    const shown = PLAN_FIGURES[limit.id];
    if (!shown) return [];
    const { percent: used, level } = planUsed(limit.percent);
    return [
      {
        ...shown,
        value: `${used}%`,
        className: level ? `plan ${level}` : 'plan',
        title: `${limit.label}: ${used}% of the plan's limit used\n${resetLabel(limit.resetsAt, Date.parse(snapshot.takenAt))}`,
        picture: miniRing(used),
      },
    ];
  });
  // Claude reports a session only while one runs, and the last report lapses at its reset, so with none there is nothing used.
  if (!plan.some(({ id }) => id === 'session')) {
    plan.unshift({
      ...PLAN_FIGURES.five_hour!,
      value: '0%',
      className: 'plan',
      title: 'Current session: no use reported since the last 5-hour window ended\nThe next message to claude starts another',
      picture: miniRing(0),
    });
  }
  return [
    { id: 'cpu', label: 'CPU', value: percent, className: 'cpu', title: cpuTitle, picture: coreLines(coreReadings) ?? trendPending() },
    { id: 'memory', label: 'Memory', value: memory, className: 'memory', title, picture: memoryLine ?? trendPending() },
    ...plan,
  ];
}

/**
 * The figures at the foot of the list: the whole Mac's CPU over lines of its cores' average and the busiest of them, the
 * helper's and every workspace's memory over a line of how the workspaces' has moved, then how much of the plan's limits
 * is used, each in a ring; the 5-hour one is always there, at 0% between sessions.
 *
 * The collapsed rail has room for the first alone. Clicking it brings on the next, the rest following round, and clicking
 * another brings that one to the front, so the one in the rail is in the same place at any width. The choice is a preference.
 */
export function createFigures(host: HTMLElement): { show(snapshot: SystemSnapshot | null): void } {
  let snapshot: SystemSnapshot | null = null;
  let first: FigureId = 'cpu';
  /** Each core's percent in use, oldest first, gathered while the panel is open. */
  let coreReadings: number[][] = [];

  const choose = (id: FigureId): void => {
    first = id;
    render();
    // The one brought to the front takes the focus, so pressing Enter again goes on round.
    host.querySelector<HTMLElement>('button')?.focus();
    void savePrefs({ figure: id });
  };

  function render(): void {
    host.hidden = !snapshot;
    if (!snapshot) return;
    const figures = figuresOf(snapshot, coreReadings);
    // One claude has not reported stays the choice, and the rest are shown in their own order until it has.
    const at = Math.max(
      0,
      figures.findIndex((figure) => figure.id === first),
    );
    const turned = [...figures.slice(at), ...figures.slice(0, at)];
    const focused = host.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.figure : undefined;
    host.replaceChildren(
      ...turned.map(({ id, label, value, className, title, picture }, i) => {
        const button = el('button', value, className);
        button.type = 'button';
        button.dataset.figure = id;
        button.dataset.label = label;
        button.setAttribute('aria-label', `${FIGURES[id]}: ${value}`);
        button.title = `${title}\n${i === 0 ? 'Click for the next' : 'Click to put it first'}`;
        button.append(picture);
        button.addEventListener('click', () => choose(i === 0 ? turned[1]!.id : id));
        return button;
      }),
    );
    if (focused) host.querySelector<HTMLElement>(`[data-figure="${focused}"]`)?.focus();
  }

  const follow = ({ figure }: { figure: FigureId }): void => {
    if (figure === first) return;
    first = figure;
    render();
  };
  void loadPrefs().then(follow);
  onPrefsChange(follow);

  return {
    show(next) {
      const loads = next?.machine?.coreLoad;
      if (loads && next.takenAt !== snapshot?.takenAt) coreReadings = [...coreReadings, loads].slice(-CORE_READINGS);
      snapshot = next;
      render();
    },
  };
}
