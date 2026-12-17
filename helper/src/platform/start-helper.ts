import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { AGENT_LABEL, AGENT_PLIST } from './config';

const execFileAsync = promisify(execFile);

export type Launchctl = (args: string[]) => Promise<void>;

const defaultLaunchctl: Launchctl = async (args) => {
  await execFileAsync('launchctl', args, { timeout: 10_000 });
};

/**
 * Brings the launchd-managed helper up. A stopped helper is unloaded, so it is bootstrapped from its
 * plist; one that is loaded but not running (it crashed, or KeepAlive is backing off) is kickstarted.
 */
export async function startHelper(launchctl: Launchctl = defaultLaunchctl, plist = AGENT_PLIST, uid = process.getuid?.() ?? 0): Promise<void> {
  const domain = `gui/${uid}`;
  const loaded = await launchctl(['print', `${domain}/${AGENT_LABEL}`]).then(
    () => true,
    () => false,
  );
  if (loaded) return launchctl(['kickstart', `${domain}/${AGENT_LABEL}`]);
  if (!existsSync(plist)) throw new Error('The launchd agent is not installed. Run npm run setup.');
  await launchctl(['bootstrap', domain, plist]);
}

/**
 * Loads the agent afresh, for an install over a helper that may be running. `kickstart` leaves a running helper as it
 * is, and launchd keeps the plist it read at bootstrap even through `kickstart -k`, so a new Node path written by setup
 * would be ignored; unloading and loading again picks up both. It ends every terminal, as any restart does.
 */
export async function reloadHelper(launchctl: Launchctl = defaultLaunchctl, plist = AGENT_PLIST, uid = process.getuid?.() ?? 0): Promise<void> {
  if (!existsSync(plist)) throw new Error('The launchd agent is not installed. Run npm run setup.');
  const domain = `gui/${uid}`;
  const loaded = await launchctl(['print', `${domain}/${AGENT_LABEL}`]).then(
    () => true,
    () => false,
  );
  if (loaded) await launchctl(['bootout', `${domain}/${AGENT_LABEL}`]);
  await launchctl(['bootstrap', domain, plist]);
}
