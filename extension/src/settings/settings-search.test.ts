// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { searchCards } from './settings-search';

const card = (key: string, html: string) => {
  const node = document.createElement('section');
  node.dataset.key = key;
  node.innerHTML = `<h3>${key} · 2</h3>${html}`;
  return node;
};
const menu = (picked: string) => `<select><option>Glass</option><option selected>${picked}</option></select>`;
const build = () => [
  card('Preferences', `<label class="pref">Theme ${menu('Dark')}</label><label class="pref">Density ${menu('Compact')}</label>`),
  card('Notifications', `<div class="notice"><label class="pref">Claude finishes</label>${menu('Ping')}</div><div class="notice">Checks fail</div>`),
  card('Your sounds', '<ul class="own-sounds"><li>chime</li><li>horn</li></ul>'),
  card('Usage', '<p>Estimated at list prices</p><div class="kv">Per day</div>'),
];
/** What a search leaves: each card with its rows that still show. */
const found = (query: string) =>
  searchCards(build(), query).map((node) => [
    node.dataset.key,
    [...node.querySelectorAll<HTMLElement>('.kv, .pref, .notice, li')].filter((row) => !row.closest('[hidden]')).length,
  ]);

describe('searchCards', () => {
  it('leaves everything for an empty search', () => {
    expect(found('  ')).toHaveLength(4);
  });

  it('keeps the rows that match, whatever the case', () => {
    expect(found('CHIME')).toEqual([['Your sounds', 1]]);
    expect(found('density')).toEqual([['Preferences', 1]]);
  });

  it('brings a whole card by its name, and one row of it with another word', () => {
    expect(found('sounds')).toEqual([['Your sounds', 2]]);
    expect(found('sounds horn')).toEqual([['Your sounds', 1]]);
  });

  it('finds what a menu is set to, not everything it offers', () => {
    expect(found('ping')).toEqual([['Notifications', 2]]);
    expect(found('glass')).toEqual([]);
  });

  it('keeps a card whole when only what is outside its rows matches', () => {
    expect(found('list prices')).toEqual([['Usage', 1]]);
  });
});
