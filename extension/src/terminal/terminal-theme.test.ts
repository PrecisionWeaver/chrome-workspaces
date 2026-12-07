import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { terminalTheme } from './terminal-theme';

const css = readFileSync(new URL('../../styles/base.css', import.meta.url), 'utf8');

/** The `--name: value` pairs of the block opened by `selector`. */
function tokens(selector: string): Record<string, string> {
  const block = css.slice(css.indexOf(`${selector} {`)).split('}')[0] ?? '';
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

describe('terminalTheme', () => {
  for (const name of ['dark', 'light'] as const) {
    // Dark is :root; light only overrides, so the tokens it leaves alone come from :root.
    const t = { ...tokens(':root'), ...(name === 'light' ? tokens(":root[data-theme='light']") : {}) };
    const theme = terminalTheme(name);

    it(`paints the ${name} terminal in the panel's own colours`, () => {
      expect(theme).toMatchObject({
        background: t['--bg'],
        foreground: t['--text'],
        red: t['--bad'],
        green: t['--good'],
        yellow: t['--wait'],
        blue: t['--accent'],
        magenta: t['--g-purple'],
        cyan: t['--g-cyan'],
      });
    });

    it(`sets all sixteen ANSI colours for ${name}, so none falls back to xterm's`, () => {
      const names = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
      for (const n of names) {
        expect(theme).toHaveProperty(n);
        expect(theme).toHaveProperty(`bright${n[0]!.toUpperCase()}${n.slice(1)}`);
      }
    });
  }

  it('hands out the same object for the same theme, so a view can compare them', () => {
    expect(terminalTheme('light')).toBe(terminalTheme('light'));
    expect(terminalTheme('dark')).not.toBe(terminalTheme('light'));
  });
});
