import { readFileSync } from 'node:fs';
import { CODE_MODE_ENV, codeModeFromEnv } from '../../../shared/protocol/session-file';
import { StatCache } from './stat-cache';

const settingsFiles = new StatCache<boolean | null>();

/** What the `env` block of a claude settings file asks for; null when it says nothing or cannot be read. */
function fromSettings(file: string): boolean | null {
  return settingsFiles.get(file, () => {
    try {
      const { env } = JSON.parse(readFileSync(file, 'utf8')) as { env?: Record<string, unknown> };
      const value = env?.[CODE_MODE_ENV];
      return codeModeFromEnv(typeof value === 'string' ? value : undefined);
    } catch {
      return null;
    }
  });
}

/**
 * Whether a workspace that picks no mode starts in Code Mode: what the user's own claude settings and the
 * terminal's environment say between them. claude keeps it off when either says `0`, and turns it on when one says `1`.
 */
export function codeModeDefault(settingsFile: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const asked = [fromSettings(settingsFile), codeModeFromEnv(env[CODE_MODE_ENV])];
  return !asked.includes(false) && asked.includes(true);
}
