import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { codeModeDefault } from './code-mode-default';

const VAR = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';
function settings(content: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'cw-cm-')), 'settings.json');
  writeFileSync(file, content);
  return file;
}

describe('codeModeDefault', () => {
  it('is off when nothing asks for Code Mode, the file is missing or it cannot be read', () => {
    expect(codeModeDefault('/no/such/settings.json', {})).toBe(false);
    expect(codeModeDefault(settings('not json'), {})).toBe(false);
    expect(codeModeDefault(settings(JSON.stringify({ env: { OTHER: '1' } })), {})).toBe(false);
  });

  it('is on when the settings file or the environment asks for it', () => {
    expect(codeModeDefault(settings(JSON.stringify({ env: { [VAR]: '1' } })), {})).toBe(true);
    expect(codeModeDefault(settings('{}'), { [VAR]: '1' })).toBe(true);
  });

  it('stays off when either one says 0, whatever the other says', () => {
    expect(codeModeDefault(settings(JSON.stringify({ env: { [VAR]: '0' } })), { [VAR]: '1' })).toBe(false);
    expect(codeModeDefault(settings(JSON.stringify({ env: { [VAR]: '1' } })), { [VAR]: '0' })).toBe(false);
  });
});
