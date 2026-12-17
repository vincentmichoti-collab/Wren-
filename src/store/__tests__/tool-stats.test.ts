import { describe, expect, it } from 'vitest';
import { foldStats, measuredSection, sampleOf } from '../tool-stats';

describe('measured tool physics', () => {
  it('turns calls into samples with their site and error code', () => {
    expect(
      sampleOf({
        tool: 'read_url',
        args: { url: 'https://www.github.com/a/b' },
        ok: false,
        ms: 5,
        text: 'error NEEDS_TAB\nx',
      }),
    ).toEqual({ tool: 'read_url', site: 'github.com', ok: false, ms: 5, error: 'NEEDS_TAB' });
    expect(
      sampleOf({
        tool: 'fetch',
        args: { url: 'https://api.github.com/x' },
        ok: false,
        ms: 700,
        text: 'fetch · GET https://api.github.com/x · 404 · application/json',
      })?.error,
    ).toBe('404');
    expect(sampleOf({ tool: 'done', args: {}, ok: true, ms: 1, text: '' })).toBeNull();
  });

  it('averages the time of calls that worked and shows the task site and the lessons', () => {
    const stats = foldStats({}, [
      { tool: 'fetch', site: 'api.github.com', ok: true, ms: 200 },
      { tool: 'fetch', site: 'api.github.com', ok: true, ms: 400 },
      { tool: 'fetch', site: 'api.github.com', ok: true, ms: 300 },
      { tool: 'read_url', site: 'github.com', ok: false, ms: 5, error: 'NEEDS_TAB' },
      { tool: 'read_url', site: 'nodejs.org', ok: true, ms: 500 },
    ]);
    expect(stats['api.github.com|fetch']).toMatchObject({ calls: 3, ok: 3, okMs: 300 });
    const text = measuredSection(stats, ['nodejs.org']);
    expect(text).toMatch(/Typical times: fetch 0\.3 s \(3\/3 worked\)/);
    expect(text).toMatch(/- nodejs\.org \(this task\): read_url 0\.5 s, worked 1\/1/);
    expect(text).toMatch(/- github\.com: read_url worked 0\/1 \(last failure: NEEDS_TAB\)/);
    expect(measuredSection({}, [])).toBe('');
  });
});
