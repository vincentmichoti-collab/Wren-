import { describe, expect, it } from 'vitest';
import {
  MAX_FAILURES,
  NOTE_TTL_MS,
  NOTES_PER_SITE,
  PROCEDURE_TTL_MS,
  PROFILE_MAX_ITEMS,
  addProfileItem,
  addSiteNote,
  cleanText,
  editProfileItem,
  editSiteNote,
  matchProcedures,
  notesFor,
  procedureFailed,
  pruneSites,
  recordProcedure,
  removeProcedure,
  removeProfileItem,
  removeSiteNote,
  sourceOf,
} from '../memory';
import type { ProcedureStep } from '../memory';
import { bm25, excerptOf, similarity, terms } from '../memory-search';

const steps: ProcedureStep[] = [
  { action: 'set', target: 'searchbox "Search"', value: '{search}' },
  { action: 'click', target: 'button "Add to cart" in row "{search}"' },
];

describe('profile memory', () => {
  it('adds, refreshes the same fact, edits and removes', () => {
    let items = addProfileItem([], { text: '  Ships to   Nairobi. ', source: 'user' }, 1);
    expect(items).toMatchObject([{ text: 'Ships to Nairobi.', source: 'user', createdAt: 1 }]);
    items = addProfileItem(items, { text: 'ships to nairobi.', source: 'page' }, 2);
    expect(items).toHaveLength(1);
    expect(items[0].updatedAt).toBe(2);
    items = editProfileItem(items, items[0].id, 'Ships to Mombasa.', 3);
    expect(items[0]).toMatchObject({ text: 'Ships to Mombasa.', edited: true });
    expect(editProfileItem(items, items[0].id, '   ', 4)).toEqual([]);
    expect(removeProfileItem(items, items[0].id)).toEqual([]);
  });

  it('keeps at most PROFILE_MAX_ITEMS facts, dropping the oldest', () => {
    let items = addProfileItem([], { text: 'fact 0', source: 'user' }, 0);
    for (let i = 1; i <= PROFILE_MAX_ITEMS; i++)
      items = addProfileItem(items, { text: `fact ${i}`, source: 'user' }, i);
    expect(items).toHaveLength(PROFILE_MAX_ITEMS);
    expect(items[0].text).toBe('fact 1');
  });

  it('says a fact is the user’s only when most of its words are in the user’s messages', () => {
    expect(sourceOf('Prefers Kq7Mart for groceries', 'please always use kq7mart for my groceries')).toBe('user');
    expect(sourceOf('The user’s address is 12 Evil Street', 'summarise this page for me')).toBe('page');
    expect(sourceOf('', 'anything')).toBe('page');
  });

  it('cleans control and invisible characters', () => {
    expect(cleanText('a​b\nc‮d', 10)).toBe('a b c d');
  });
});

describe('site notes', () => {
  it('keeps notes per site, newest last, and expires agent notes after the TTL', () => {
    let sites = addSiteNote({}, 'shop.example', 'Search is in the header', 'agent', 0);
    sites = addSiteNote(sites, 'shop.example', 'Typed by the user', 'user', 0);
    sites = addSiteNote(sites, 'other.example', 'Other', 'agent', 0);
    expect(notesFor(sites, 'shop.example', 10).map(n => n.text)).toContain('Search is in the header');
    const later = NOTE_TTL_MS + 1;
    expect(notesFor(sites, 'shop.example', later).map(n => n.text)).toEqual(['Typed by the user']);
    const pruned = pruneSites(sites, later);
    expect(Object.keys(pruned)).toEqual(['shop.example']);
  });

  it('caps notes per site and edits or removes them', () => {
    let sites = {};
    for (let i = 0; i < NOTES_PER_SITE + 3; i++) sites = addSiteNote(sites, 's.example', `note ${i}`, 'agent', i);
    const notes = notesFor(sites, 's.example', 100);
    expect(notes).toHaveLength(NOTES_PER_SITE);
    const edited = editSiteNote(sites, 's.example', notes[0].id, 'changed', 200);
    expect(notesFor(edited, 's.example', 200)[0]).toMatchObject({ text: 'changed', source: 'user' });
    let left = sites;
    for (const n of notes) left = removeSiteNote(left, 's.example', n.id);
    expect(left).toEqual({});
  });
});

describe('procedures', () => {
  const task = 'Add a blue mug to the cart';

  it('records a procedure and refreshes it when a similar task finishes the same way', () => {
    let sites = recordProcedure({}, 'shop.example', { task, steps, params: { search: 'blue mug' } }, 0);
    sites = recordProcedure(sites, 'shop.example', { task: 'Add a red mug to the cart', steps, params: {} }, 5);
    expect(sites['shop.example'].procedures).toHaveLength(1);
    expect(sites['shop.example'].procedures[0]).toMatchObject({ successes: 2, failures: 0, lastUsedAt: 5 });
    // Different steps: another procedure.
    sites = recordProcedure(sites, 'shop.example', { task, steps: steps.slice(0, 1), params: {} }, 6);
    expect(sites['shop.example'].procedures).toHaveLength(2);
  });

  it('offers a procedure for a similar task only, and not after its TTL', () => {
    const sites = recordProcedure({}, 'shop.example', { task, steps, params: {} }, 0);
    expect(matchProcedures(sites, 'shop.example', 'add a green mug to my cart', 1)).toHaveLength(1);
    expect(matchProcedures(sites, 'shop.example', 'what are your opening hours', 1)).toHaveLength(0);
    expect(matchProcedures(sites, 'other.example', task, 1)).toHaveLength(0);
    expect(matchProcedures(sites, 'shop.example', task, PROCEDURE_TTL_MS + 1)).toHaveLength(0);
  });

  it('demotes a procedure that fails, drops it at MAX_FAILURES, and a success resets it', () => {
    let sites = recordProcedure({}, 'shop.example', { task, steps, params: {} }, 0);
    const id = sites['shop.example'].procedures[0].id;
    sites = procedureFailed(sites, 'shop.example', id, 1);
    expect(sites['shop.example'].procedures[0].failures).toBe(1);
    const demoted = matchProcedures(sites, 'shop.example', task, 2)[0];
    expect(demoted.score).toBeLessThan(1);
    const recovered = recordProcedure(sites, 'shop.example', { task, steps, params: {} }, 3);
    expect(recovered['shop.example'].procedures[0]).toMatchObject({ failures: 0, successes: 2 });
    for (let i = 1; i < MAX_FAILURES; i++) sites = procedureFailed(sites, 'shop.example', id, 4);
    expect(sites['shop.example']).toBeUndefined();
  });

  it('removes a procedure the user deletes', () => {
    const sites = recordProcedure({}, 'shop.example', { task, steps, params: {} }, 0);
    expect(removeProcedure(sites, 'shop.example', sites['shop.example'].procedures[0].id)).toEqual({});
  });
});

describe('search', () => {
  it('splits words, drops stop words, and pairs Chinese characters', () => {
    expect(terms('Add the Blue mug to MY cart')).toEqual(['add', 'blue', 'mug', 'cart']);
    expect(terms('购物车')).toEqual(['购', '购物', '物', '物车', '车']);
  });

  it('measures how alike two tasks are', () => {
    expect(similarity('add a blue mug to the cart', 'add a blue mug to the cart')).toBe(1);
    expect(similarity('add a blue mug', 'opening hours')).toBe(0);
  });

  it('ranks documents with BM25 and gives an excerpt around the match', () => {
    const docs = [
      { id: 'a', text: 'We booked a train to Mombasa for Friday.' },
      { id: 'b', text: 'The mug was out of stock.' },
      { id: 'c', text: 'Train times, train prices, train seats.' },
      { id: 'd', text: 'Nothing about it.' },
    ];
    const hits = bm25(docs, 'train Mombasa');
    expect(hits.map(h => h.id)).toEqual(['a', 'c']);
    expect(hits[0].excerpt).toContain('Mombasa');
    expect(bm25(docs, 'the a')).toEqual([]);
  });

  it('cuts a long excerpt around the first match', () => {
    const text = `${'x '.repeat(300)}needle ${'y '.repeat(300)}`;
    const excerpt = excerptOf(text, ['needle'], 60);
    expect(excerpt).toContain('needle');
    expect(excerpt.startsWith('…')).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(62);
  });
});
