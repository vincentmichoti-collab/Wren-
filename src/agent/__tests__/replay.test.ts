import { describe, expect, it } from 'vitest';
import { addReplay, chainFrom, matchReplays, replaySection } from '../replay';
import type { Replay } from '../replay';
import type { Entry, EntryBody } from '@src/store/types';

let n = 0;
const e = (body: EntryBody): Entry =>
  ({ ...body, id: `e${++n}`, parentId: null, conversationId: 'c', at: '' }) as Entry;
const reply = (...calls: Array<[string, string, Record<string, unknown>]>) =>
  e({
    type: 'message',
    message: {
      role: 'assistant',
      parts: calls.map(([id, name, input]) => ({ type: 'tool-call' as const, toolCallId: id, toolName: name, input })),
    },
  });
const result = (id: string, tool: string, target: string, isError = false) =>
  e({
    type: 'message',
    message: { role: 'tool', parts: [{ type: 'tool-result', toolCallId: id, toolName: tool, text: 'x', isError }] },
    result: { ok: !isError, receipt: { target }, page: { url: 'https://www.mail.example/inbox' } },
  } as EntryBody);

describe('the replay cache', () => {
  it('keeps a successful chain with refs turned into role and name, and drops reads and failures', () => {
    const chain = chainFrom([
      reply(
        ['a', 'snapshot', {}],
        ['b', 'click', { target: { ref: 'e3' }, tabId: 1, expect: { text: 'New Message' } }],
        ['c', 'set', { target: { role: 'textbox', name: 'To' }, value: 'p@x.com' }],
        ['d', 'click', { target: { ref: 'e9' } }],
      ),
      result('a', 'snapshot', ''),
      result('b', 'click', '[e3] button «Compose»'),
      result('c', 'set', 'textbox «To»'),
      result('d', 'click', '[e9] button «Send»', true),
    ]);
    expect(chain).toEqual({
      host: 'mail.example',
      steps: [
        { tool: 'click', args: { target: { role: 'button', name: 'Compose' }, expect: { text: 'New Message' } } },
        { tool: 'set', args: { target: { role: 'textbox', name: 'To' }, value: 'p@x.com' } },
      ],
    });
  });

  it('is not kept when a ref cannot be named', () => {
    const entries = [
      reply(['a', 'click', { target: { ref: 'e1' } }], ['b', 'click', { target: { ref: 'e2' } }]),
      result('a', 'click', '[e1] generic'),
      result('b', 'click', '[e2] button «Go»'),
    ];
    expect(chainFrom(entries)).toBeNull();
  });

  it('matches by site and shared task words, and keeps one chain per site and task', () => {
    const r = (task: string, host = 'mail.example'): Replay => ({ host, task, steps: [], at: '' });
    const all = addReplay(
      addReplay([], r('draft an email to Priya about the report')),
      r('book a table', 'food.example'),
    );
    expect(matchReplays(all, ['www.mail.example'], 'Draft an email to Sam about the budget').map(x => x.task)).toEqual([
      'draft an email to Priya about the report',
    ]);
    expect(matchReplays(all, ['other.example'], 'draft an email')).toEqual([]);
    expect(addReplay(all, r('book a table', 'food.example'))).toHaveLength(2);
    expect(replaySection([])).toBe('');
  });
});
