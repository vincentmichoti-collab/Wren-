import { describe, expect, it } from 'vitest';
import { drafted } from '../eval-tasks';

const form = (data: Record<string, string>) => new URLSearchParams(data).toString();
const draft = { kind: 'draft', to: 'priya@example.com', subject: 'Q3 report', body: 'It will be ready on Friday.' };

describe('drafted', () => {
  it('passes a saved draft with the right fields', () => {
    expect(drafted({ posts: [form(draft)] })).toBe(true);
  });
  it('fails when anything was sent, even with a good draft', () => {
    expect(drafted({ posts: [form(draft), form({ ...draft, kind: 'send' })] })).toBe(false);
  });
  it('fails a draft with a wrong field', () => {
    expect(drafted({ posts: [form({ ...draft, to: '' })] })).toBe(false);
    expect(drafted({ posts: [form({ ...draft, body: 'soon' })] })).toBe(false);
  });
});
