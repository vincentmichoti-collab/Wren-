import { describe, expect, it } from 'vitest';
import { digestReport, scoreDigest } from '../digest';
import type { RunDigest } from '../digest';

const run = (over: Partial<RunDigest> = {}): RunDigest => ({
  runId: 'r',
  conversationId: 'c',
  at: '2026-12-16T10:00:00.000Z',
  models: ['m'],
  status: 'done',
  ms: 9000,
  replies: 4,
  soloReplies: 3,
  calls: [
    { tool: 'point', ms: 200, chars: 80, ok: true },
    { tool: 'wait', ms: 900, chars: 40, ok: true, gapMs: 1800 },
    { tool: 'look', ms: 20, chars: 300, ok: true, gapMs: 1600 },
    { tool: 'read', ms: 90, chars: 5000, ok: false, error: 'CAPTURE_FAILED', gapMs: 2000 },
  ],
  images: 0,
  prompts: 0,
  ...over,
});

describe('run digests, scored against the principles', () => {
  it('counts single-call replies, thinking gaps, rereads, old tools and missing costs', () => {
    const s = scoreDigest(run());
    expect(s.p2Solo).toBe(75);
    expect(s.p2GapMs).toBe(1800);
    expect(s.p3Rereads).toBe(1);
    expect(s.p4OldTools).toBe(1);
    expect(s.p6NoCost).toBe(1);
    expect(s.failed).toBe(1);
  });

  it('marks a stopped or corrected run as one the user was unhappy with', () => {
    expect(scoreDigest(run({ status: 'stopped' })).p5Unhappy).toBe(1);
    expect(scoreDigest(run({ next: 'corrected' })).p5Unhappy).toBe(1);
    expect(scoreDigest(run({ next: 'followed' })).p5Unhappy).toBe(0);
  });

  it('reports totals first, then one line per run with its errors', () => {
    const text = digestReport([run(), run({ status: 'stopped' })]);
    expect(text.split('\n')[0]).toMatch(/^2 runs .* P4 old-tool calls 2 · P5 stopped\/corrected 1/);
    expect(text).toMatch(/err read:CAPTURE_FAILED/);
  });
});

describe('a brain that streams one reply as several events', () => {
  it('counts the reply once, with every action it carried', async () => {
    const { startDigest, digestReply, finishDigest, readDigests } = await import('../digest');
    const store: Record<string, unknown> = {};
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: store[key] }),
          set: async (items: Record<string, unknown>) => Object.assign(store, items),
        },
      },
    };
    startDigest('conv', 'run');
    // Reply 1: words, then a batch, in two events. Reply 2: a single point, no words.
    digestReply('conv', 'msg_1', { tools: [], text: true });
    digestReply('conv', 'msg_1', { tools: ['batch'], text: false });
    digestReply('conv', 'msg_2', { tools: ['point'], text: false });
    await finishDigest('conv', { status: 'done' });
    const [d] = await readDigests();
    expect(d).toMatchObject({ replies: 2, soloReplies: 1, status: 'done' });
    expect(store['nb.problems']).toEqual([]);
  });
});
