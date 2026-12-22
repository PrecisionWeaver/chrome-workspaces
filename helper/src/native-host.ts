import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NativeFailureReply, NativeHostReply, NativeHostRequest, NativeStartReply } from '../../shared/protocol/protocol';
import { DATA_DIR, PORT } from './platform/config';
import { readStartFailure } from './platform/start-failure';
import { startHelper } from './platform/start-helper';
import { errorMessage } from '../../shared/protocol/errors';

let input = Buffer.alloc(0);
let answered = false;

function reply(message: NativeHostReply | NativeStartReply | NativeFailureReply): void {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([header, body]), () => process.exit(0));
}

process.stdin.on('data', (chunk: Buffer) => {
  input = Buffer.concat([input, chunk]);
  if (answered || input.length < 4 || input.length < 4 + input.readUInt32LE(0)) return;
  answered = true;

  let request: Partial<NativeHostRequest> = {};
  try {
    request = JSON.parse(input.subarray(4, 4 + input.readUInt32LE(0)).toString());
  } catch {
    // An unreadable request gets the token, as before there were requests.
  }

  if (request.type === 'start') {
    startHelper().then(
      () => reply({ ok: true }),
      (error) => reply({ ok: false, error: errorMessage(error) }),
    );
    return;
  }

  if (request.type === 'failure') {
    reply({ ok: true, failure: readStartFailure(join(DATA_DIR, 'helper.log')) });
    return;
  }

  try {
    const token = readFileSync(join(DATA_DIR, 'token'), 'utf8').trim();
    reply({ ok: true, token, port: PORT });
  } catch (error) {
    reply({ ok: false, error: errorMessage(error) });
  }
});
