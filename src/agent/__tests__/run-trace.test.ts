import { describe, expect, it } from 'vitest';
import { runTrace } from '../skills';
import type { Entry, EntryBody } from '@src/store/types';

let n = 0;
const e = (body: EntryBody): Entry =>
  ({ ...body, id: `e${++n}`, parentId: null, conversationId: 'c', at: '' }) as Entry;
const result = (status: string) =>
  e({
    type: 'message',
    message: {
      role: 'tool',
      parts: [{ type: 'tool-result', toolCallId: 't', toolName: 'click', text: 'click · ok', isError: false }],
    },
    result: { ok: true, receipt: { postcondition: { status } } },
  } as EntryBody);

describe('runTrace', () => {
  it('counts actions whose expectation did not hold, so the run is not learned from', () => {
    expect(runTrace([result('met'), result('unmet')]).unmet).toBe(1);
    expect(runTrace([result('met')]).unmet).toBe(0);
  });
});
