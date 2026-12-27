// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import type { SystemSnapshot } from '../../../shared/protocol/system';
import { installChrome } from '../../testing/chrome-mock';
import { loadPanelHtml, makeSnapshot } from '../../testing/fixtures';
import { flush } from '../../testing/flush';
import { savePrefs } from '../app/prefs';
import { createFigures } from './figures';

let fake: ReturnType<typeof installChrome>;
let figures: ReturnType<typeof createFigures>;
const $ = (id: string) => document.getElementById(id) as HTMLElement;
const cpuTitle = () => $('list-usage').querySelector<HTMLElement>('.cpu')!.title;

beforeEach(() => {
  fake = installChrome();
  loadPanelHtml();
  figures = createFigures($('list-usage'));
});

describe('the figures', () => {
  it('names each figure at the foot of the list, with the plan limits claude has reported and how near they are', () => {
    const limit = (id: string, label: string, percent: number) => ({ id, label, percent, resetsAt: '2026-03-10T14:10:00.000Z' });
    const limits = [limit('five_hour', 'Current session', 41.6), limit('seven_day', 'Current week', 72), limit('spend_limit', 'Spend limit', 10)];
    figures.show(makeSnapshot({ plan: { limits, updatedAt: null } }));
    const shown = [...$('list-usage').children].map((span) => [(span as HTMLElement).dataset.label, span.textContent, span.className]);
    expect(shown.slice(2)).toEqual([
      ['5h', '42%', 'plan'],
      ['Week', '72%', 'plan warn'],
    ]);
    const rings = [...$('list-usage').children].slice(2).map((span) => span.querySelector('.mini-ring-fill')?.getAttribute('stroke-dasharray'));
    expect(rings).toEqual(['42 58', '72 28']);
    expect(shown.slice(0, 2).map(([label]) => label)).toEqual(['CPU', 'Memory']);
    expect(($('list-usage').children[2] as HTMLElement).title).toBe("Current session: 42% of the plan's limit used\nResets in 2h 10m\nClick to put it first");
  });

  it('shows the workspaces’ CPU against one core until the Mac’s are measured, with their share of the whole in its tip', () => {
    const snapshot = makeSnapshot({ sessions: [], machine: { cores: 10, memoryKb: 16 * 1024 ** 2 } });
    const cpu = () => $('list-usage').children[0] as HTMLElement;
    figures.show({ ...snapshot, helper: { ...snapshot.helper, cpu: 250 } });
    expect(cpu().textContent).toBe('250%');
    expect(cpuTitle()).toContain("25.0% of this Mac's 10 cores, or 250.0% of one core");
    // An older helper does not report its own.
    figures.show({ ...snapshot, helper: { ...snapshot.helper, cpu: undefined as unknown as number } });
    expect(cpu().textContent).toBe('–');
  });

  it('shows the whole Mac once its cores are measured, lines of their average and the busiest once there are a few readings, with the workspaces’ part in the tip', () => {
    const read = (n: number) =>
      figures.show(makeSnapshot({ takenAt: `2026-03-10T12:00:0${n}.000Z`, machine: { cores: 2, memoryKb: 16 * 1024 ** 2, coreLoad: [20, 60] } }));
    const lines = () => $('list-usage').querySelectorAll('.cpu .busiest-line, .cpu .trend-line');
    read(1);
    read(2);
    // The same snapshot again is not another reading.
    read(2);
    expect($('list-usage').querySelector('.cpu')!.textContent).toBe('40%');
    expect($('list-usage').querySelector('.cpu .pending')).not.toBeNull();
    read(3);
    expect(lines()).toHaveLength(2);
    expect(lines()[0]!.getAttribute('points')!.split(' ')).toHaveLength(3);
    expect(cpuTitle()).toContain('Everything on this Mac: 40% of its 2 cores');
    expect(cpuTitle()).toContain('Workspaces and the helper: 52.0 MB · 0.8%');
  });

  it('draws how the memory has moved once there are samples of it', () => {
    const line = (name: string) => $('list-usage').querySelector(`.${name} .trend-line`)?.getAttribute('points');
    figures.show(makeSnapshot());
    // A flat line holds their place until then.
    expect($('list-usage').querySelectorAll('.trend.pending')).toHaveLength(2);
    const session = makeSnapshot().sessions[0]!;
    const history = [1, 2, 3].map((n) => ({ t: n * 60_000, rssKb: n * 1000, cpu: 5 }));
    figures.show(makeSnapshot({ sessions: [{ ...session, history }] }));
    expect(line('memory')).toBe('0.0,9.0 18.0,5.0 36.0,1.0');
  });

  it('rolls the helper and every workspace up into CPU and memory at the foot of the list', () => {
    expect($('list-usage').hidden).toBe(true);
    const snapshot = makeSnapshot();
    const session = snapshot.sessions[0]!;
    figures.show({ ...snapshot, sessions: [session, { ...session, processes: [{ ...session.processes[0]!, cpu: 3, rssKb: 1024 * 1024 }] }] });
    // Helper 50 MB + 2 MB + 1 GB, and 1.5% + 0.1% + 3%.
    expect($('list-usage').hidden).toBe(false);
    expect($('list-usage').textContent).toBe('5%1.1 GB0%');
    expect(cpuTitle()).toContain('Helper 50.0 MB + workspaces 1.00 GB');
    figures.show(null);
    expect($('list-usage').hidden).toBe(true);
  });
});

describe('the 5-hour limit', () => {
  it('is at 0% while no session is reported, before the week, and at its figure once one is', () => {
    const limit = (id: string, percent: number) => ({ id, label: id, percent, resetsAt: '2026-03-10T14:10:00.000Z' });
    const shown = () => [...$('list-usage').children].slice(2).map((node) => `${(node as HTMLElement).dataset.label} ${node.textContent}`);
    figures.show(makeSnapshot());
    expect(shown()).toEqual(['5h 0%']);
    figures.show(makeSnapshot({ plan: { limits: [limit('seven_day', 23)], updatedAt: null } }));
    expect(shown()).toEqual(['5h 0%', 'Week 23%']);
    expect(($('list-usage').children[2] as HTMLElement).title).toContain('no use reported');
    figures.show(makeSnapshot({ plan: { limits: [limit('five_hour', 8), limit('seven_day', 23)], updatedAt: null } }));
    expect(shown()).toEqual(['5h 8%', 'Week 23%']);
  });
});

describe('cycling', () => {
  const limit = (id: string, percent: number) => ({ id, label: id, percent, resetsAt: '2026-03-10T14:10:00.000Z' });
  const withPlan = (): SystemSnapshot => makeSnapshot({ plan: { limits: [limit('five_hour', 42), limit('seven_day', 72)], updatedAt: null } });
  const buttons = () => [...$('list-usage').querySelectorAll('button')];
  const order = () => buttons().map((button) => button.dataset.figure);

  it('brings on the next when the first is clicked, the rest following round, back to the start', () => {
    figures.show(withPlan());
    expect(order()).toEqual(['cpu', 'memory', 'session', 'week']);
    buttons()[0]!.click();
    expect(order()).toEqual(['memory', 'session', 'week', 'cpu']);
    for (const _ of [1, 2, 3]) buttons()[0]!.click();
    expect(order()).toEqual(['cpu', 'memory', 'session', 'week']);
  });

  it('puts another first when it is clicked', () => {
    figures.show(withPlan());
    buttons()[2]!.click();
    expect(order()).toEqual(['session', 'week', 'cpu', 'memory']);
  });

  it('keeps the choice, for the next refresh and the next panel', async () => {
    figures.show(withPlan());
    buttons()[0]!.click();
    figures.show(withPlan());
    expect(order()[0]).toBe('memory');
    await flush();
    expect(fake.storage.local.prefs).toMatchObject({ figure: 'memory' });
    figures = createFigures($('list-usage'));
    await flush();
    figures.show(withPlan());
    expect(order()[0]).toBe('memory');
  });

  it('follows the choice made in Settings', async () => {
    figures.show(withPlan());
    await flush();
    await savePrefs({ figure: 'week' });
    await flush();
    expect(order()[0]).toBe('week');
  });

  it('starts from the CPU while the chosen limit has not been reported', async () => {
    await savePrefs({ figure: 'week' });
    await flush();
    figures.show(makeSnapshot());
    expect(order()).toEqual(['cpu', 'memory', 'session']);
    figures.show(withPlan());
    expect(order()[0]).toBe('week');
  });

  it('keeps the focus on the first while cycling, and on the same figure through a refresh', () => {
    figures.show(withPlan());
    buttons()[0]!.click();
    expect((document.activeElement as HTMLElement).dataset.figure).toBe('memory');
    buttons()[2]!.focus();
    figures.show(withPlan());
    expect((document.activeElement as HTMLElement).dataset.figure).toBe('week');
  });

  it('names each in full for a screen reader', () => {
    figures.show(withPlan());
    expect(buttons().map((button) => button.getAttribute('aria-label'))).toEqual(['CPU: 2%', 'Memory: 52 MB', '5-hour limit: 42%', 'Weekly limit: 72%']);
  });
});
