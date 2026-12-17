import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, HOST, PORT } from '../helper/src/platform/config';
import { CONDUCTOR_BRIEF, CONDUCTOR_NAME } from '../shared/workspaces/conductor';
import { findWorkspace, parseCommand, usage } from './cw-args';
import { describeTriggers } from '../shared/workspaces/loop-triggers';
import type { Loop } from '../shared/workspaces/loops';
import { describeSchedule } from '../shared/workspaces/schedule';

// A command line for the helper's HTTP API: `cw new PROJ-123` once `npm link` has put bin/cw.mjs on the PATH, or `npm run cw -- new PROJ-123`.

interface Listed {
  id: string;
  name: string;
  ticket: string | null;
  cwd: string;
}

function token(): string {
  try {
    return readFileSync(join(DATA_DIR, 'token'), 'utf8').trim();
  } catch {
    throw new Error(`No token at ${join(DATA_DIR, 'token')}: run npm run install-app first.`);
  }
}

async function request(method: string, path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`http://${HOST}:${PORT}${path}`, {
    method,
    headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new Error(`The helper is not listening on ${HOST}:${PORT}. Is it running?`);
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

async function workspace(ref: string): Promise<Listed> {
  const { workspaces } = (await request('GET', '/workspaces')) as { workspaces: Listed[] };
  const found = findWorkspace(workspaces, ref);
  if (!found) throw new Error(`No workspace is called ${ref}.`);
  return found;
}

async function archived(ref: string): Promise<Listed> {
  const { entries } = (await request('GET', '/archived')) as { entries: Listed[] };
  const found = findWorkspace(entries, ref);
  if (!found) throw new Error(`No archived workspace is called ${ref}.`);
  return found;
}

interface Turn {
  status: string | null;
  waiting: { type: string; message: string } | null;
  timedOut?: boolean;
}

function describe(name: string, { status, waiting }: Turn): string {
  if (status === 'needs_input') return `${name} is waiting on you${waiting?.message ? `: ${waiting.message}` : ''}`;
  if (status === 'working') return `${name} is working`;
  if (status === 'idle') return `${name} is idle`;
  return `${name} has no claude session yet`;
}

// Node's fetch gives up on a response that takes five minutes, so a long wait is asked for in shorter ones.
const WAIT_SLICE_SECONDS = 120;

async function wait(found: Listed, timeoutSeconds: number): Promise<Turn> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const left = Math.max(0, (deadline - Date.now()) / 1000);
    const turn = (await request('GET', `/workspaces/${found.id}/wait?timeout=${Math.min(left, WAIT_SLICE_SECONDS)}`)) as Turn;
    if (!turn.timedOut || left <= WAIT_SLICE_SECONDS) return turn;
  }
}

async function main(argv: string[]): Promise<void> {
  const parsed = parseCommand(argv);
  if ('error' in parsed) throw new Error(parsed.error);
  switch (parsed.command) {
    case 'help':
      console.log(usage);
      break;
    case 'list': {
      const { workspaces, statuses } = (await request('GET', '/workspaces')) as { workspaces: Listed[]; statuses: Record<string, string | null> };
      for (const ws of workspaces)
        console.log(`${ws.id}  ${(statuses[ws.id] ?? '-').padEnd(11)} ${ws.name}${ws.ticket && ws.ticket !== ws.name ? ` (${ws.ticket})` : ''}  ${ws.cwd}`);
      break;
    }
    case 'new': {
      const { workspace: made, created } = (await request('POST', '/workspaces', parsed.body)) as { workspace: Listed; created: boolean };
      console.log(`${created ? 'Created' : 'Focused'} ${made.name} (${made.id}) in ${made.cwd}`);
      break;
    }
    case 'focus': {
      const found = await workspace(parsed.ref);
      await request('POST', `/workspaces/${found.id}/focus`);
      console.log(`Focused ${found.name}`);
      break;
    }
    case 'send': {
      const found = await workspace(parsed.ref);
      await request('POST', `/workspaces/${found.id}/send`, { text: parsed.text, ...(parsed.submit ? { submit: true } : {}) });
      console.log(parsed.submit ? `Sent to ${found.name}` : `Pasted into ${found.name}; press Enter there to send it.`);
      break;
    }
    case 'status': {
      const found = await workspace(parsed.ref);
      console.log(describe(found.name, (await request('GET', `/workspaces/${found.id}`)) as Turn));
      break;
    }
    case 'wait': {
      const found = await workspace(parsed.ref);
      const turn = await wait(found, parsed.timeoutSeconds);
      console.log(describe(found.name, turn));
      // A script chaining on this must be able to tell a timeout from a finished turn.
      if (turn.timedOut) process.exitCode = 2;
      break;
    }
    case 'screen': {
      const found = await workspace(parsed.ref);
      const { text } = (await request('GET', `/workspaces/${found.id}/screen${parsed.lines === null ? '' : `?lines=${parsed.lines}`}`)) as { text: string };
      console.log(text);
      break;
    }
    case 'key': {
      const found = await workspace(parsed.ref);
      await request('POST', `/workspaces/${found.id}/keys`, { keys: parsed.keys });
      console.log(`Pressed ${parsed.keys.join(' ')} in ${found.name}`);
      break;
    }
    case 'conductor': {
      const { workspaces } = (await request('GET', '/workspaces')) as { workspaces: Listed[] };
      const existing = workspaces.find((ws) => ws.name === CONDUCTOR_NAME);
      if (existing) {
        // Focusing needs Chrome; without it the conductor is still there, and still reachable from a phone.
        const focused = await request('POST', `/workspaces/${existing.id}/focus`).then(
          () => true,
          () => false,
        );
        console.log(`${existing.name} is already running (${existing.id})${focused ? '; focused it' : ''}.`);
        break;
      }
      const { workspace: made } = (await request('POST', '/workspaces', { name: CONDUCTOR_NAME, prompt: CONDUCTOR_BRIEF, remote: true })) as {
        workspace: Listed;
      };
      console.log(`Created ${made.name} (${made.id}). Find it as "${made.name}" in the Claude mobile app or at claude.ai/code.`);
      break;
    }
    case 'loops': {
      const { loops, next, queued, held } = (await request('GET', '/loops')) as {
        loops: Loop[];
        next: Record<string, string>;
        queued: string[];
        held?: string | null;
      };
      for (const loop of loops) {
        const off = loop.enabled === false;
        // The scheduler leaves a turned-off loop out of `next`, so its absence alone says nothing about why.
        const when = off
          ? null
          : next[loop.name]
            ? `next ${new Date(next[loop.name]).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`
            : 'next start not known';
        const where = loop.workspace ? `in ${loop.workspace}` : 'in a new workspace';
        const starts = [
          ...(loop.schedule ? [`${describeSchedule(loop.schedule)}, ${where}${when ? `; ${when}` : ''}`] : []),
          ...(describeTriggers(loop) ? [describeTriggers(loop)] : []),
          // Turned off stops its triggers as well as its schedule.
          ...(off && (loop.schedule || loop.on) ? ['turned off'] : []),
        ];
        console.log(starts.length ? `${loop.name}  (${starts.join('; ')})` : loop.name);
        for (const [index, step] of loop.steps.entries()) console.log(`  ${index + 1}. ${step.gate ? '[gate] ' : ''}${step.prompt.replace(/\s+/g, ' ')}`);
      }
      if (queued.length) console.log(`Waiting for a run to finish: ${queued.join(', ')}`);
      if (held) console.log(held);
      break;
    }
    case 'loop': {
      const found = await workspace(parsed.ref);
      if (parsed.action === 'start') {
        const { loop } = (await request('POST', `/workspaces/${found.id}/loop`, { name: parsed.name })) as { loop: { loop: string; steps: unknown[] } };
        console.log(
          `Running ${loop.loop} in ${found.name}: ${loop.steps.length} step${loop.steps.length === 1 ? '' : 's'}; cw wait ${found.name} answers at a gate.`,
        );
      } else if (parsed.action === 'stop') {
        await request('DELETE', `/workspaces/${found.id}/loop`);
        console.log(`Stopped the loop in ${found.name}`);
      } else if (parsed.action === 'approve') {
        await request('POST', `/workspaces/${found.id}/loop/approve`);
        console.log(`Sent the gate step in ${found.name}`);
      } else {
        await request('POST', `/workspaces/${found.id}/loop/resume`);
        console.log(`Resumed the loop in ${found.name}`);
      }
      break;
    }
    case 'trigger': {
      // A trigger from a workspace's terminal (a watcher) nests what it starts under that workspace, unless --standalone.
      const from = parsed.standalone ? undefined : process.env.CW_WORKSPACE_ID;
      const result = (await request('POST', '/loops/trigger', { name: parsed.name, pr: parsed.pr, from })) as
        | { outcome: 'started'; workspace: { name: string }; created: boolean }
        | { outcome: 'queued'; position: number }
        | { outcome: 'skipped'; reason: string };
      if (result.outcome === 'started') console.log(`Started ${parsed.name} in ${result.created ? 'a new workspace, ' : ''}${result.workspace.name}.`);
      else if (result.outcome === 'queued') console.log(`${parsed.name} waits for a run to finish (number ${result.position} in line).`);
      else console.log(`Not started: ${result.reason}`);
      break;
    }
    case 'seen': {
      const { new: fresh } = (await request('POST', '/seen', { key: parsed.key, ids: parsed.ids })) as { new: string[] };
      for (const id of fresh) console.log(id);
      break;
    }
    case 'rm': {
      const found = await workspace(parsed.ref);
      await request('DELETE', `/workspaces/${found.id}`);
      console.log(`Archived ${found.name}; cw restore ${found.name} brings it back.`);
      break;
    }
    case 'archived': {
      const { entries } = (await request('GET', '/archived')) as { entries: (Listed & { closedAt: string })[] };
      for (const entry of entries)
        console.log(
          `${entry.id}  ${entry.closedAt.slice(0, 10)}  ${entry.name}${entry.ticket && entry.ticket !== entry.name ? ` (${entry.ticket})` : ''}  ${entry.cwd}`,
        );
      break;
    }
    case 'restore': {
      const found = await archived(parsed.ref);
      const { workspace: restored } = (await request('POST', `/archived/${found.id}/restore`)) as { workspace: Listed };
      console.log(`Restored ${restored.name} (${restored.id}) in ${restored.cwd}`);
      break;
    }
  }
}

main(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
