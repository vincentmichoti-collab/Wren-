import { describe, expect, it } from 'vitest';
import { datesIn, Evidence } from '../grounding';

describe('grounding', () => {
  it('reads dates in common formats as the same day', () => {
    expect([...datesIn('Release date: Dec. 8, 2026')]).toEqual(['2026-12-08']);
    expect([...datesIn('on 2026-12-07')]).toEqual(['2026-12-07']);
    expect([...datesIn('December 8th, 2026 and 7 December 2026')]).toEqual(['2026-12-08', '2026-12-07']);
  });

  it('names the dates no tool result showed', () => {
    const e = new Evidence();
    e.add('Python 3.15.3 · Release date: Dec. 8, 2026');
    expect(e.unsupported('3.15.3, released on December 8, 2026')).toEqual([]);
    expect(e.unsupported('3.15.3, released on 2024-09-03')).toEqual(['2024-09-03']);
  });

  it('does not judge a run that read nothing', () => {
    expect(new Evidence().unsupported('on 2024-09-03')).toEqual([]);
  });
});
