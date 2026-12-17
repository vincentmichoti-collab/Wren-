import { describe, expect, it } from 'vitest';
import type { Result } from '@src/browser-control';
import { cycleLength, Guards } from '../guards';

describe('repeats by target and cycles', () => {
  const clickOn = (label: string, url = 'https://a.test/'): Result =>
    ({
      ok: true,
      text: 'click',
      page: { tabId: 1, url },
      receipt: {
        action: 'click',
        target: label,
        mechanism: 'pointer',
        dispatched: true,
        effect: { verdict: 'changed', signals: [] },
      },
    }) as unknown as Result;

  it('counts clicks on the same element as repeats even when the ref changes', () => {
    const g = new Guards();
    expect(g.record('click', { target: { ref: 'g41' } }, clickOn('link «Latest LTS»'), false).nudge).toBeUndefined();
    expect(g.record('click', { target: { ref: 'g787' } }, clickOn('link «Latest LTS»'), false).nudge).toBeUndefined();
    expect(g.record('click', { target: { ref: 'g900' } }, clickOn('link «Latest LTS»'), false).nudge).toMatch(
      /3 times/,
    );
  });

  it('finds an A,B,A,B cycle', () => {
    expect(cycleLength(['x', 'a', 'b', 'a', 'b'])).toBe(2);
    expect(cycleLength(['a', 'a', 'a', 'a'])).toBe(0);
    expect(cycleLength(['a', 'b', 'c', 'a', 'b', 'c'])).toBe(3);
  });
});

describe('skills review answer', () => {
  it('reads a create and ignores a none', async () => {
    const { parseReview } = await import('../skills');
    expect(parseReview('{"action":"none"}')).toBeNull();
    const r = parseReview(
      'ok {"action":"create","name":"nodejs-latest","description":"Latest Node","domains":["nodejs.org"],"body":"fetch https://nodejs.org/dist/index.json"}',
    );
    expect(r?.name).toBe('nodejs-latest');
  });
});

describe('dates in API timestamps', () => {
  it('reads the day out of an ISO timestamp', async () => {
    const { datesIn } = await import('../grounding');
    expect([...datesIn('"date": "2026-12-09T12:35:58Z"')]).toEqual(['2026-12-09']);
    expect([...datesIn('v2026-12-091')]).toEqual([]);
  });
});
