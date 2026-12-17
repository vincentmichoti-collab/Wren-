import { describe, expect, it } from 'vitest';
import type { Entry } from '@src/store/types';
import { agentSystemPrompt } from '../prompt';
import { kindOf } from '../tools';
import { looksSecret, memorySection, locatorOf, procedureFrom, recallDocs, userWords } from '../memory';

let n = 0;
function entry(body: Record<string, unknown>): Entry {
  n++;
  return { id: `e${n}`, parentId: null, conversationId: 'c', at: `2026-01-0${(n % 9) + 1}`, ...body } as Entry;
}
const user = (text: string) => entry({ type: 'message', message: { role: 'user', parts: [{ type: 'text', text }] } });
const callOf = (id: string, toolName: string, input: unknown) =>
  entry({
    type: 'message',
    message: { role: 'assistant', parts: [{ type: 'tool-call', toolCallId: id, toolName, input }] },
  });
const resultOf = (id: string, toolName: string, result: unknown, isError = false) =>
  entry({
    type: 'message',
    message: { role: 'tool', parts: [{ type: 'tool-result', toolCallId: id, toolName, text: 'r', isError }] },
    result,
  });
const wrap = (text: string, source: unknown) => `<<<${JSON.stringify(source)}\n${text}\n>>>`;

describe('procedureFrom', () => {
  it('turns the successful actions on the main site into steps with locators and parameters', () => {
    const entries = [
      user('Search flights to Mombasa on travel.example'),
      callOf('1', 'navigate', { url: 'https://travel.example/search?to=Mombasa' }),
      resultOf('1', 'navigate', { ok: true, page: { url: 'https://travel.example/search?to=Mombasa' } }),
      callOf('2', 'fill_form', {
        fields: [
          { target: { role: 'combobox', name: 'To' }, value: 'Mombasa' },
          { target: { ref: 'e3' }, value: 'Economy' },
        ],
        submit: { ref: 'e8' },
      }),
      resultOf('2', 'fill_form', {
        ok: true,
        receipt: { target: '[e8] button «Search»' },
        page: { url: 'https://travel.example/' },
      }),
      // A declined write and a failed click are not steps.
      callOf('3', 'click', { target: { ref: 'e10' } }),
      resultOf('3', 'click', { ok: false, receipt: { target: 'button "Book"' } }, true),
      callOf('4', 'press', { keys: 'Enter' }),
      resultOf('4', 'press', { ok: true, page: { url: 'https://travel.example/results' } }),
      // Another site: left out.
      callOf('5', 'click', { target: { role: 'link', name: 'Weather' } }),
      resultOf('5', 'click', {
        ok: true,
        receipt: { target: 'link "Weather"' },
        page: { url: 'https://weather.example/' },
      }),
      callOf('6', 'snapshot', {}),
      resultOf('6', 'snapshot', { ok: true }),
    ];
    const found = procedureFrom(entries, 'Search flights to Mombasa');
    expect(found?.site).toBe('travel.example');
    expect(found?.steps).toEqual([
      { action: 'navigate', url: 'https://travel.example/search?to={to}' },
      { action: 'set', target: 'combobox «To»', value: '{to}' },
      { action: 'set', target: 'field 2', value: 'Economy' },
      { action: 'click', target: 'button «Search»' },
      { action: 'press', keys: 'Enter' },
    ]);
    expect(found?.params).toMatchObject({ to: 'Mombasa' });
    // No ref survives, neither the model's nor the one in the layer's receipt.
    expect(JSON.stringify(found)).not.toMatch(/"e(3|8|10)"|\[e\d+\]/);
  });

  it('keeps the role, name and ancestry of a receipt target and drops its ref', () => {
    expect(locatorOf('[a9] button «Add a row» in row «Blue mug»')).toBe('button «Add a row» in row «Blue mug»');
    expect(locatorOf('button «Add»')).toBe('button «Add»');
    expect(locatorOf('[a9] ')).toBeUndefined();
  });

  it('returns null for a run that did not act on a page', () => {
    expect(
      procedureFrom([user('hi'), callOf('1', 'snapshot', {}), resultOf('1', 'snapshot', { ok: true })], 'hi'),
    ).toBeNull();
  });
});

describe('the Memory section', () => {
  it('lists confirmed facts, wraps site memory as page content, and is one section of the prompt', () => {
    const section = memorySection({
      profile: [{ id: '1', text: 'Ships to Nairobi', source: 'user', createdAt: 0, updatedAt: 0 }],
      sites: [
        {
          site: 'shop.example',
          notes: [{ id: 'n', text: 'Search is in the header', source: 'agent', at: 0 }],
          procedures: [
            {
              id: 'p',
              task: 'Add a mug',
              steps: [{ action: 'click', target: 'button "Add"' }],
              params: {},
              successes: 1,
              failures: 1,
              createdAt: 0,
              lastUsedAt: 0,
            },
          ],
        },
      ],
      tools: ['remember', 'recall', 'note_site'],
      wrap,
    })!;
    expect(section).toContain('<user-memory>\n- Ships to Nairobi\n</user-memory>');
    expect(section).toContain('<<<{"site":"shop.example"}\nNotes:\n- Search is in the header');
    expect(section).toContain('failed the last time');
    expect(section).toContain('remember');
    const prompt = agentSystemPrompt({ tools: ['snapshot'], memory: section });
    expect(prompt.indexOf('## Memory')).toBeGreaterThan(prompt.indexOf('## Untrusted content'));
    expect(agentSystemPrompt({ tools: ['snapshot'] })).not.toContain('## Memory');
    expect(memorySection({ profile: [], sites: [], tools: [], wrap })).toBeUndefined();
  });
});

describe('helpers', () => {
  it('recognises secrets', () => {
    expect(looksSecret('card 4111 1111 1111 1111')).toBe(true);
    expect(looksSecret('my password is hunter2')).toBe(true);
    expect(looksSecret('Prefers window seats')).toBe(false);
  });

  it('takes only the user’s own words, and recall documents without tool results', () => {
    const entries = [
      user('Book a train'),
      entry({
        type: 'message',
        message: { role: 'user', parts: [{ type: 'text', text: '[Wren note: x]' }] },
        appOwned: { kind: 'notice' },
      }),
      entry({
        type: 'message',
        message: {
          role: 'user',
          parts: [{ type: 'text', text: 'page text', attached: { kind: 'selection', label: 's' } }],
        },
      }),
      callOf('1', 'done', { outcome: 'success', summary: 'Booked the 9:00 train.' }),
      resultOf('1', 'read', { ok: true }),
    ];
    expect(userWords(entries)).toEqual(['Book a train']);
    const docs = recallDocs('c', entries);
    expect(docs.map(d => d.text)).toEqual(['user: Book a train', 'assistant: Booked the 9:00 train.']);
  });

  it('orders the memory tools as reads and state changes', () => {
    expect(kindOf('recall', {})).toBe('read');
    expect(kindOf('remember', {})).toBe('state');
    expect(kindOf('note_site', {})).toBe('state');
  });
});
