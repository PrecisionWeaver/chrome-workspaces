import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connectControl, gitRepo, opened, ORIGIN, startHarness, TOKEN, type Harness } from '../../testing/harness';
import { waitFor } from '../../testing/wait-for';

let h: Harness;

beforeEach(async () => {
  h = await startHarness();
});

afterEach(async () => {
  await h.close();
});

function call(path: string, init: { method?: string; body?: unknown; token?: string | null; origin?: string } = {}): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (init.token !== null) headers.authorization = `Bearer ${init.token ?? TOKEN}`;
  if (init.origin) headers.origin = init.origin;
  return fetch(h.url(path), { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}

describe('HTTP API', () => {
  it('requires the bearer token', async () => {
    expect((await call('/workspaces', { token: null })).status).toBe(401);
    expect((await call('/workspaces', { token: 'b'.repeat(64) })).status).toBe(401);
  });

  it('rejects requests from web pages even with the token', async () => {
    expect((await call('/workspaces', { origin: 'https://evil.example' })).status).toBe(403);
  });

  it('accepts requests from the extension origin', async () => {
    expect((await call('/workspaces', { origin: ORIGIN })).status).toBe(200);
  });

  it('creates a workspace in the default directory and asks the extension to open it', async () => {
    const { ws, messages } = connectControl(h);
    await opened(ws);

    const res = await call('/workspaces', { method: 'POST', body: { ticket: 'PROJ-1', url: 'https://jira.example/browse/PROJ-1' } });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { workspace: { id: string; name: string; cwd: string }; created: boolean; delivered: boolean };
    expect(body).toMatchObject({ created: true, delivered: true, workspace: { name: 'PROJ-1', cwd: h.defaultCwd } });

    await waitFor(() => messages.some((m) => m.type === 'open' && m.id === body.workspace.id));
    const list = (await (await call('/workspaces')).json()) as { workspaces: { id: string }[] };
    expect(list.workspaces.map((w) => w.id)).toEqual([body.workspace.id]);
    ws.close();
  });

  it('creates a workspace in a fresh worktree, and reports a worktree it could not make', async () => {
    const repoDir = gitRepo();
    const res = await call('/workspaces', { method: 'POST', body: { ticket: 'PROJ-2', cwd: repoDir, worktree: 'PROJ-2' } });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { workspace: { cwd: string } };
    expect(body.workspace.cwd).toBe(realpathSync(join(repoDir, '.claude', 'worktrees', 'PROJ-2')));

    const bad = await call('/workspaces', { method: 'POST', body: { ticket: 'PROJ-3', cwd: h.defaultCwd, worktree: 'PROJ-3' } });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain('worktree');
    const invalid = await call('/workspaces', { method: 'POST', body: { ticket: 'PROJ-4', cwd: repoDir, worktree: '-bad' } });
    expect(invalid.status).toBe(400);
  });

  it('focuses the existing workspace for a ticket instead of creating a duplicate', async () => {
    const existing = h.store.create({ name: 'PROJ-1', ticket: 'PROJ-1', cwd: h.defaultCwd });
    const { ws, messages } = connectControl(h);
    await opened(ws);

    const res = await call('/workspaces', { method: 'POST', body: { ticket: 'proj-1' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ created: false, workspace: { id: existing.id } });
    await waitFor(() => messages.some((m) => m.type === 'focus' && m.id === existing.id));
    expect(h.store.list()).toHaveLength(1);
    ws.close();
  });

  it('rejects a missing or relative working directory', async () => {
    expect((await call('/workspaces', { method: 'POST', body: { name: 'x', cwd: join(h.defaultCwd, 'nope') } })).status).toBe(400);
    expect((await call('/workspaces', { method: 'POST', body: { name: 'x', cwd: 'relative/dir' } })).status).toBe(400);
  });

  it('rejects a workspace with neither name nor ticket, and non-web urls', async () => {
    expect((await call('/workspaces', { method: 'POST', body: {} })).status).toBe(400);
    expect((await call('/workspaces', { method: 'POST', body: { name: 'x', url: 'javascript:alert(1)' } })).status).toBe(400);
  });

  it('reports 409 when focusing with no extension connected, and delivers when one is', async () => {
    const ws1 = h.store.create({ name: 'a', cwd: h.defaultCwd });
    expect((await call(`/workspaces/${ws1.id}/focus`, { method: 'POST' })).status).toBe(409);

    const { ws, messages } = connectControl(h);
    await opened(ws);
    expect((await call(`/workspaces/${ws1.id}/focus`, { method: 'POST' })).status).toBe(200);
    await waitFor(() => messages.some((m) => m.type === 'focus' && m.id === ws1.id));
    ws.close();
  });

  it('pastes text into a running terminal without submitting it, and says when there is none', async () => {
    const running = h.store.create({ name: 'running', cwd: h.defaultCwd });
    const idle = h.store.create({ name: 'idle', cwd: h.defaultCwd });
    const session = h.sessions.create({ id: running.id, command: '/bin/cat', args: [], cwd: h.defaultCwd });
    let output = '';
    session.attach(
      (data) => (output += data),
      () => {},
    );
    const ok = await call(`/workspaces/${running.id}/send`, { method: 'POST', body: { text: 'hello there' } });
    expect(ok.status).toBe(200);
    await waitFor(() => output.includes('hello there'));
    expect(output).not.toContain('hello there\r');
    expect((await call(`/workspaces/${idle.id}/send`, { method: 'POST', body: { text: 'x' } })).status).toBe(409);
    expect((await call(`/workspaces/${running.id}/send`, { method: 'POST', body: { text: '' } })).status).toBe(400);
    expect((await call(`/workspaces/${running.id}/send`, { method: 'POST', body: { text: 'x'.repeat(20_001) } })).status).toBe(400);
    expect((await call('/workspaces/ws-00000000/send', { method: 'POST', body: { text: 'x' } })).status).toBe(404);
  });

  it('404s unknown workspaces and paths', async () => {
    expect((await call('/workspaces/ws-00000000/focus', { method: 'POST' })).status).toBe(404);
    expect((await call('/nope')).status).toBe(404);
  });

  it('deletes a workspace, remembering it under Archived like the panel does', async () => {
    const ws1 = h.store.create({ name: 'a', cwd: h.defaultCwd });
    expect((await call(`/workspaces/${ws1.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(h.store.list()).toEqual([]);
    expect(h.history.list().map((entry) => entry.name)).toEqual(['a']);
  });

  it('focuses the existing PR workspace without making the worktree asked for', async () => {
    const repoDir = gitRepo();
    const pr = 'https://github.com/acme/app/pull/7';
    const existing = h.store.create({ name: 'app#7', pr, cwd: h.defaultCwd });
    const res = await call('/workspaces', { method: 'POST', body: { pr, cwd: repoDir, worktree: 'PROJ-7' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ created: false, workspace: { id: existing.id } });
    expect(existsSync(join(repoDir, '.claude', 'worktrees', 'PROJ-7'))).toBe(false);
  });

  it('creates a PR workspace with a prompt, and focuses it on a repeat', async () => {
    const pr = 'https://github.com/acme/web-app/pull/482';
    const first = await call('/workspaces', { method: 'POST', body: { pr, prompt: '/code-review' } });
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({ created: true, workspace: { name: 'web-app#482', pr, url: pr, prompt: '/code-review', cwd: h.defaultCwd } });

    const again = await call('/workspaces', { method: 'POST', body: { pr } });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ created: false });
    expect(h.store.list()).toHaveLength(1);
  });

  it('rejects a non-PR url and an overlong prompt', async () => {
    expect((await call('/workspaces', { method: 'POST', body: { pr: 'https://github.com/o/r/issues/1' } })).status).toBe(400);
    expect((await call('/workspaces', { method: 'POST', body: { name: 'x', prompt: 'x'.repeat(8001) } })).status).toBe(400);
  });

  it('reads one workspace with its status and what it waits on', async () => {
    const ws1 = h.store.create({ name: 'a', cwd: h.defaultCwd });
    expect(await (await call(`/workspaces/${ws1.id}`)).json()).toMatchObject({ workspace: { id: ws1.id, name: 'a' }, status: null, waiting: null });

    h.statuses[ws1.id] = 'needs_input';
    h.waiting[ws1.id] = { type: 'permission_prompt', message: 'Claude needs your permission to use Bash' };
    expect(await (await call(`/workspaces/${ws1.id}`)).json()).toMatchObject({ status: 'needs_input', waiting: { type: 'permission_prompt' } });
    expect((await call('/workspaces/ws-00000000')).status).toBe(404);
  });

  it('waits until claude stops for the person, through a workspace with no status and one that is working', async () => {
    const ws1 = h.store.create({ name: 'a', cwd: h.defaultCwd });
    const pending = call(`/workspaces/${ws1.id}/wait`).then((res) => res.json());
    let answered = false;
    void pending.then(() => {
      answered = true;
    });
    h.statuses[ws1.id] = 'working';
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(answered).toBe(false);

    h.statuses[ws1.id] = 'idle';
    expect(await pending).toEqual({ status: 'idle', waiting: null, timedOut: false });
  });

  it('answers a wait at once for a workspace already waiting, and says when it timed out', async () => {
    const ws1 = h.store.create({ name: 'a', cwd: h.defaultCwd });
    h.statuses[ws1.id] = 'working';
    expect(await (await call(`/workspaces/${ws1.id}/wait?timeout=0.05`)).json()).toEqual({ status: 'working', waiting: null, timedOut: true });

    h.statuses[ws1.id] = 'needs_input';
    h.waiting[ws1.id] = { type: 'elicitation_dialog', message: 'Which one?' };
    expect(await (await call(`/workspaces/${ws1.id}/wait`)).json()).toEqual({
      status: 'needs_input',
      waiting: { type: 'elicitation_dialog', message: 'Which one?' },
      timedOut: false,
    });
  });

  it('rejects a wait on an unknown workspace or with a bad timeout, and ends one whose workspace is archived', async () => {
    expect((await call('/workspaces/ws-00000000/wait')).status).toBe(404);
    const ws1 = h.store.create({ name: 'a', cwd: h.defaultCwd });
    expect((await call(`/workspaces/${ws1.id}/wait?timeout=soon`)).status).toBe(400);
    expect((await call(`/workspaces/${ws1.id}/wait?timeout=99999`)).status).toBe(400);

    const pending = call(`/workspaces/${ws1.id}/wait`);
    await new Promise((resolve) => setTimeout(resolve, 30));
    h.control.remove(ws1.id);
    expect((await pending).status).toBe(404);
  });

  it('stops waiting for a caller that gave up', async () => {
    const ws1 = h.store.create({ name: 'a', cwd: h.defaultCwd });
    const abort = new AbortController();
    const pending = fetch(h.url(`/workspaces/${ws1.id}/wait`), { headers: { authorization: `Bearer ${TOKEN}` }, signal: abort.signal });
    await new Promise((resolve) => setTimeout(resolve, 30));
    abort.abort();
    await expect(pending).rejects.toThrow();
    // The helper is still answering, and the abandoned wait holds nothing open when the harness closes.
    expect((await call(`/workspaces/${ws1.id}`)).status).toBe(200);
  });

  it('lists archived workspaces and restores one with its conversation, pin and color', async () => {
    const ws1 = h.store.create({ name: 'a', ticket: 'PROJ-9', cwd: h.defaultCwd });
    h.store.mark(ws1.id, { pinned: true, color: 'blue' });
    h.resumeIds[ws1.id] = '11111111-2222-3333-4444-555555555555';
    await call(`/workspaces/${ws1.id}`, { method: 'DELETE' });

    const { entries } = (await (await call('/archived')).json()) as { entries: { id: string; name: string }[] };
    expect(entries.map((entry) => entry.name)).toEqual(['a']);

    const { ws, messages } = connectControl(h);
    await opened(ws);
    const res = await call(`/archived/${entries[0].id}/restore`, { method: 'POST' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { workspace: { id: string }; delivered: boolean };
    expect(body).toMatchObject({ delivered: true, workspace: { name: 'a', ticket: 'PROJ-9', pinned: true, color: 'blue', resume: h.resumeIds[ws1.id] } });
    await waitFor(() => messages.some((m) => m.type === 'open' && m.id === body.workspace.id));
    expect(h.history.list()).toEqual([]);
    ws.close();

    expect((await call(`/archived/${entries[0].id}/restore`, { method: 'POST' })).status).toBe(404);
  });
});

describe('HTTP API: loops', () => {
  const REVIEW = {
    name: 'Review PR',
    steps: [
      { prompt: '/code-review PR-URL', gate: false },
      { prompt: 'draft the review for PROJ-XXX', gate: false },
      { prompt: 'post it', gate: true },
    ],
  };

  it('lists the loops in the loops file', async () => {
    h.loopsFile.push(REVIEW);
    expect(await (await call('/loops')).json()).toEqual({ loops: [REVIEW], next: {}, queued: [], held: null });
  });

  it('skips a trigger while runs are held for plan usage, and says why in the list', async () => {
    const held = 'Automatic runs are held: weekly usage is at 86%, at or above your 80% limit.';
    h.loopsFile.push({ name: 'Triage', steps: [{ prompt: 'look at new issues', gate: false }], cwd: '/tmp' });
    h.loopHeld = held;
    const res = await call('/loops/trigger', { method: 'POST', body: { name: 'triage' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ outcome: 'skipped', reason: held });
    expect(h.launched).toEqual([]);
    expect(((await (await call('/loops')).json()) as { held: string | null }).held).toBe(held);
  });

  it('starts a loop on a trigger in a new workspace, its claude started with no panel open', async () => {
    h.loopsFile.push({ name: 'Triage', steps: [{ prompt: 'look at new issues', gate: false }], cwd: '/tmp' });
    const res = await call('/loops/trigger', { method: 'POST', body: { name: 'triage' } });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { outcome: string; created: boolean; workspace: { id: string } };
    expect(body).toMatchObject({ outcome: 'started', created: true });
    expect(h.store.get(body.workspace.id)).toMatchObject({ cwd: '/tmp', prompt: 'look at new issues' });
    expect(h.loops.get(body.workspace.id)).toMatchObject({ loop: 'Triage', sent: 1, state: 'running' });
    expect(h.launched).toEqual([body.workspace.id]);
  });

  it('remembers ids by key and gives back only the new ones', async () => {
    const mark = async (body: unknown) => call('/seen', { method: 'POST', body });
    expect(await (await mark({ key: 'teams', ids: ['a', 'b'] })).json()).toEqual({ new: ['a', 'b'] });
    expect(await (await mark({ key: 'teams', ids: ['b', 'c'] })).json()).toEqual({ new: ['c'] });
    for (const bad of [
      { key: 'no spaces', ids: ['a'] },
      { key: 'teams', ids: 'a' },
      { key: 'teams', ids: [''] },
      { key: 'teams', ids: Array(101).fill('x') },
    ])
      expect((await mark(bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
  });

  it('starts a fresh-conversation loop again in its workspace, its steps filled with when it last ran', async () => {
    h.loopsFile.push({ name: 'Watch', steps: [{ prompt: 'what is new since LAST-RUN?', gate: false }], workspace: 'Watcher', fresh: true });
    h.store.create({ name: 'Watcher', cwd: h.defaultCwd });
    const first = (await (await call('/loops/trigger', { method: 'POST', body: { name: 'Watch' } })).json()) as { workspace: { id: string } };
    const [[id, prompt]] = h.restarted;
    expect(id).toBe(first.workspace.id);
    // Never run before and not scheduled, so it looks back a day.
    expect(Date.now() - Date.parse(/since (.*)\?$/.exec(prompt ?? '')?.[1] ?? '')).toBeGreaterThan(23 * 60 * 60_000);
    const startedAt = h.loops.get(id)?.sentAt;
    h.loops.stop(id);
    await call('/loops/trigger', { method: 'POST', body: { name: 'Watch' } });
    expect(h.restarted[1]).toEqual([id, `what is new since ${startedAt}?`]);
  });

  it('starts a run for a pull request in a new workspace for it, filling PR-URL, only for a repo with a folder', async () => {
    const PR = 'https://github.com/acme/shop/pull/7';
    h.repoDirs['acme/shop'] = '/tmp';
    h.loopsFile.push({ name: 'Review', steps: [{ prompt: '/code-review PR-URL', gate: false }] });
    const res = await call('/loops/trigger', { method: 'POST', body: { name: 'Review', pr: PR } });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { workspace: { id: string; name: string } };
    expect(body.workspace.name).toBe('shop#7');
    expect(h.store.get(body.workspace.id)).toMatchObject({ cwd: '/tmp', pr: PR, prompt: `/code-review ${PR}` });
    expect((await call('/loops/trigger', { method: 'POST', body: { name: 'Review', pr: 'https://evil.example/pull/7' } })).status).toBe(400);
    const elsewhere = await call('/loops/trigger', { method: 'POST', body: { name: 'Review', pr: 'https://github.com/other/shop/pull/7' } });
    expect(elsewhere.status).toBeGreaterThanOrEqual(400);
    expect(await elsewhere.text()).toContain('other/shop has no folder in repoDirs');
  });

  it('skips a pull request that has merged or closed, as a watcher reading back over old messages finds', async () => {
    const PR = 'https://github.com/acme/shop/pull/7';
    h.repoDirs['acme/shop'] = '/tmp';
    h.loopsFile.push({ name: 'Review', steps: [{ prompt: '/code-review PR-URL', gate: false }] });
    h.prStates[PR] = 'MERGED';
    const res = await call('/loops/trigger', { method: 'POST', body: { name: 'Review', pr: PR } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ outcome: 'skipped', reason: `${PR} is merged.` });
    expect(h.store.list().some((ws) => ws.pr === PR)).toBe(false);
  });

  it('nests a workspace made for a trigger under the workspace that asked, while that workspace is around', async () => {
    h.repoDirs['acme/shop'] = '/tmp';
    h.loopsFile.push({ name: 'Review', steps: [{ prompt: '/code-review PR-URL', gate: false }] });
    const watcher = h.store.create({ name: 'Watch', cwd: '/tmp' });
    const trigger = async (pr: string, from: string) =>
      ((await (await call('/loops/trigger', { method: 'POST', body: { name: 'Review', pr, from } })).json()) as { workspace: { id: string } }).workspace.id;
    expect(h.store.get(await trigger('https://github.com/acme/shop/pull/8', watcher.id))?.parent).toBe(watcher.id);
    expect(h.store.get(await trigger('https://github.com/acme/shop/pull/9', 'ws-0000dead'))?.parent).toBeNull();
  });

  it('queues a trigger past the cap, skips one already in hand, and refuses a loop that does not exist', async () => {
    h.maxLoopRuns = 1;
    h.loopsFile.push({ name: 'A', steps: [{ prompt: 'a', gate: false }] }, { name: 'B', steps: [{ prompt: 'b', gate: false }] });
    expect((await call('/loops/trigger', { method: 'POST', body: { name: 'A' } })).status).toBe(201);
    const queued = await call('/loops/trigger', { method: 'POST', body: { name: 'B' } });
    expect(queued.status).toBe(202);
    expect(await queued.json()).toEqual({ outcome: 'queued', position: 1 });
    const again = await call('/loops/trigger', { method: 'POST', body: { name: 'B' } });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ outcome: 'skipped', reason: '"B" is already waiting for a run to finish.' });
    expect(((await (await call('/loops')).json()) as { queued: string[] }).queued).toEqual(['B']);
    const missing = await call('/loops/trigger', { method: 'POST', body: { name: 'C' } });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: 'No loop is called "C".' });
    expect((await call('/loops/trigger', { method: 'POST', body: {} })).status).toBe(400);
  });

  it('creates a workspace that starts on the first step of a loop, filled in from its ticket', async () => {
    h.loopsFile.push({
      name: 'Ticket',
      steps: [
        { prompt: 'plan PROJ-XXX', gate: false },
        { prompt: 'build it', gate: true },
      ],
    });
    const res = await call('/workspaces', { method: 'POST', body: { ticket: 'PROJ-9', loop: 'ticket' } });
    expect(res.status).toBe(201);
    const { workspace } = (await res.json()) as { workspace: { id: string; prompt: string } };
    expect(workspace.prompt).toBe('plan PROJ-9');
    const one = (await (await call(`/workspaces/${workspace.id}`)).json()) as { loop: unknown };
    expect(one.loop).toMatchObject({ loop: 'Ticket', sent: 1, state: 'running' });
  });

  it('makes no workspace for a loop that does not exist', async () => {
    const res = await call('/workspaces', { method: 'POST', body: { ticket: 'PROJ-9', loop: 'Ship' } });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('No loop is called');
    expect(h.store.list()).toEqual([]);
  });

  it('starts, reports, resumes and stops a loop in an existing workspace', async () => {
    h.loopsFile.push(REVIEW);
    const made = h.store.create({ name: 'app#7', pr: 'https://github.com/acme/app/pull/7', cwd: h.defaultCwd });
    const started = await call(`/workspaces/${made.id}/loop`, { method: 'POST', body: { name: 'Review PR' } });
    expect(started.status).toBe(201);
    expect(await started.json()).toMatchObject({
      loop: { loop: 'Review PR', sent: 0, state: 'ready', steps: [{ prompt: '/code-review https://github.com/acme/app/pull/7' }, {}, {}] },
    });

    expect((await call(`/workspaces/${made.id}/loop`, { method: 'POST', body: { name: 'Review PR' } })).status).toBe(400);
    expect((await call(`/workspaces/${made.id}/loop`, { method: 'POST', body: {} })).status).toBe(400);
    expect((await call('/workspaces/ws-00000000/loop', { method: 'POST', body: { name: 'Review PR' } })).status).toBe(404);
    // Nothing is paused, so there is nothing to resume.
    expect((await call(`/workspaces/${made.id}/loop/resume`, { method: 'POST' })).status).toBe(409);

    expect((await call(`/workspaces/${made.id}/loop`, { method: 'DELETE' })).status).toBe(200);
    expect((await call(`/workspaces/${made.id}/loop`, { method: 'DELETE' })).status).toBe(404);
    expect(((await (await call(`/workspaces/${made.id}`)).json()) as { loop: unknown }).loop).toBeNull();
  });
});

describe('HTTP API: directing a workspace from elsewhere', () => {
  it('creates a workspace whose claude starts with Remote Control, and refuses a remote that is not a yes or no', async () => {
    const res = await call('/workspaces', { method: 'POST', body: { name: 'Conductor', remote: true } });
    expect(res.status).toBe(201);
    expect(h.store.list()[0]).toMatchObject({ name: 'Conductor', remote: true });
    expect((await call('/workspaces', { method: 'POST', body: { name: 'x', remote: 'yes' } })).status).toBe(400);
  });

  it('sends text when asked to submit it, where it otherwise only pastes', async () => {
    const made = h.store.create({ name: 'a', cwd: h.defaultCwd });
    const session = h.sessions.create({ id: made.id, command: '/bin/cat', args: [], cwd: h.defaultCwd });
    let seen = '';
    session.attach(
      (data) => (seen += data),
      () => {},
    );
    const pasted = await call(`/workspaces/${made.id}/send`, { method: 'POST', body: { text: 'only pasted' } });
    expect(await pasted.json()).toEqual({ ok: true, submitted: false });
    await waitFor(() => seen.includes('only pasted'));
    expect(seen).not.toContain('\n');

    const sent = await call(`/workspaces/${made.id}/send`, { method: 'POST', body: { text: 'run the tests', submit: true } });
    expect(await sent.json()).toEqual({ ok: true, submitted: true });
    // cat echoes the line back once Enter ends it.
    await waitFor(() => /run the tests[\s\S]*\n[\s\S]*run the tests/.test(seen));
  });

  it('approves the gate a loop waits at, and says so when there is none', async () => {
    h.loopsFile.push({ name: 'Gated', steps: [{ prompt: 'post it', gate: true }] });
    const made = h.store.create({ name: 'a', cwd: h.defaultCwd });
    expect((await call(`/workspaces/${made.id}/loop/approve`, { method: 'POST' })).status).toBe(409);
    h.sessions.create({ id: made.id, command: '/bin/cat', args: [], cwd: h.defaultCwd });
    h.statuses[made.id] = 'idle';
    h.loops.start(made.id, 'Gated');
    h.loops.check();
    await waitFor(() => h.loops.get(made.id)?.state === 'gate');
    expect((await call(`/workspaces/${made.id}/loop/approve`, { method: 'POST' })).status).toBe(200);
  });
});

describe('HTTP API: reading and answering what a terminal asks', () => {
  it('gives the screen as plain text, and presses only keys it knows by name', async () => {
    const made = h.store.create({ name: 'a', cwd: h.defaultCwd });
    expect((await call(`/workspaces/${made.id}/screen`)).status).toBe(409);
    expect((await call(`/workspaces/${made.id}/keys`, { method: 'POST', body: { keys: ['enter'] } })).status).toBe(409);
    const session = h.sessions.create({ id: made.id, command: '/bin/cat', args: [], cwd: h.defaultCwd });
    session.write('proceed?');

    const pressed = await call(`/workspaces/${made.id}/keys`, { method: 'POST', body: { keys: ['y', 'enter'] } });
    expect(pressed.status).toBe(200);
    // cat echoes the line back once Enter ends it.
    await waitFor(() => /proceed\?y[\s\S]*proceed\?y/.test(session.snapshot()));
    const screen = (await (await call(`/workspaces/${made.id}/screen?lines=5`)).json()) as { text: string };
    // What was typed, and cat's copy of it under that.
    expect(screen.text).toBe('proceed?y\nproceed?y');

    for (const keys of [['rm -rf'], [], 'enter', Array(21).fill('enter')])
      expect((await call(`/workspaces/${made.id}/keys`, { method: 'POST', body: { keys } })).status).toBe(400);
    expect((await call(`/workspaces/${made.id}/screen?lines=0`)).status).toBe(400);
    expect((await call('/workspaces/ws-00000000/screen')).status).toBe(404);
    expect((await call('/workspaces/ws-00000000/keys', { method: 'POST', body: { keys: ['enter'] } })).status).toBe(404);
  });
});
