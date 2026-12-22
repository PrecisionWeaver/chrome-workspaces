import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { NativeHostReply, NativeHostRequest } from '../../shared/protocol/protocol';
import { PORT } from './platform/config';

const HOST_SCRIPT = resolve(import.meta.dirname, './native-host.ts');

function callHost(dataDir: string, type: NativeHostRequest['type'] = 'hello'): Promise<NativeHostReply> {
  const child = spawn(process.execPath, ['--import', 'tsx', HOST_SCRIPT], {
    env: { ...process.env, CW_DATA_DIR: dataDir },
  });
  const chunks: Buffer[] = [];
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));

  const body = Buffer.from(JSON.stringify({ type }));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  child.stdin.write(Buffer.concat([header, body]));

  return new Promise((resolvePromise, reject) => {
    child.on('error', reject);
    child.on('close', () => {
      const out = Buffer.concat(chunks);
      if (out.length < 4) return reject(new Error(`native host sent no reply: ${stderr}`));
      resolvePromise(JSON.parse(out.subarray(4, 4 + out.readUInt32LE(0)).toString()) as NativeHostReply);
    });
  });
}

describe('native host', () => {
  it('replies with the token and helper port', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-host-'));
    writeFileSync(join(dir, 'token'), `${'c'.repeat(64)}\n`);
    expect(await callHost(dir)).toEqual({ ok: true, token: 'c'.repeat(64), port: PORT });
  });

  it('says what the helper last ended on, with no helper up', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-host-'));
    expect(await callHost(dir, 'failure')).toEqual({ ok: true, failure: null });
    writeFileSync(join(dir, 'helper.log'), '2026-01-02 03:04:05 error: crashed: boom\n');
    expect(await callHost(dir, 'failure')).toMatchObject({ ok: true, failure: { reason: 'boom' } });
  });

  it('reports an error when the helper has not created a token yet', async () => {
    const reply = await callHost(mkdtempSync(join(tmpdir(), 'cw-host-')));
    expect(reply.ok).toBe(false);
  });
});
