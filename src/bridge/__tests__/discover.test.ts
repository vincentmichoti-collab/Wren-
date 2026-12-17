import { describe, expect, it } from 'vitest';
import { findProblems, healthNote, mergeProblems, problemsReport, readReported, reportProblem } from '../discover';
import { createBridgeHandler } from '../index';
import { bridgeTools } from '../client';
import type { DigestCall, RunDigest } from '../digest';

let n = 0;
const run = (calls: DigestCall[], over: Partial<RunDigest> = {}): RunDigest => ({
  v: 2,
  runId: `r${++n}`,
  conversationId: 'c',
  at: '2026-12-16T10:00:00.000Z',
  models: ['m'],
  status: 'done',
  ms: 20_000,
  replies: calls.length,
  soloReplies: 0,
  calls,
  images: 0,
  prompts: 0,
  usage: { input: 1000, output: 10, cacheRead: 0, cacheWrite: 0 },
  ...over,
});
const call = (tool: string, over: Partial<DigestCall> = {}): DigestCall => ({
  tool,
  ms: 200,
  chars: 100,
  ok: true,
  gapMs: 1500,
  ...over,
});

describe('discovery: problems found in run digests', () => {
  it('finds nothing in clean runs', () => {
    const runs = [1, 2, 3, 4].map(() => run([call('look'), call('batch')]));
    expect(findProblems(runs)).toEqual([]);
  });

  it('finds single-action replies, rereads, old tools and a repeated error, most costly first', () => {
    const runs = [1, 2, 3].map(() =>
      run(
        [
          call('look'),
          call('read', { chars: 5000 }),
          call('click'),
          call('point', { ok: false, error: 'OBSCURED' }),
          call('point'),
        ],
        { replies: 6, soloReplies: 5 },
      ),
    );
    const found = findProblems(runs);
    const ids = found.map(p => p.id);
    expect(ids).toEqual(
      expect.arrayContaining(['P2:solo-replies', 'P3:rereads', 'P4:old-tools', 'errors:point:OBSCURED']),
    );
    const costs = found.map(p => p.costSeconds);
    expect([...costs].sort((a, b) => b - a)).toEqual(costs);
    expect(found.find(p => p.id === 'P2:solo-replies')?.evidence[0]).toMatch(/15 of 18 replies/);
  });

  it('flags a slow tool, failing runs with one reason, and runs the user stopped', () => {
    const slow = [1, 2, 3, 4, 5].map(() => call('navigate', { ms: 6000 }));
    const runs = [
      run(slow),
      run([], { status: 'failed', reason: 'The model refused images.' }),
      run([], { status: 'failed', reason: 'The model refused images.' }),
      run([call('look')], { status: 'stopped' }),
      run([call('look')], { next: 'corrected' }),
    ];
    const ids = findProblems(runs).map(p => p.id);
    expect(ids).toEqual(
      expect.arrayContaining(['speed:navigate', 'P5:failed:The model refused images.', 'P5:unhappy']),
    );
  });

  it('keeps a known problem with its first date, marks new ones, and resolves those no longer found', () => {
    const runs = [1, 2, 3].map(() => run([call('click'), call('click')]));
    const first = mergeProblems([], findProblems(runs), '2026-12-16T10:00:00.000Z');
    expect(first[0]).toMatchObject({ id: 'P4:old-tools', state: 'new' });
    const again = mergeProblems(first, findProblems(runs), '2026-12-16T11:00:00.000Z');
    expect(again[0]).toMatchObject({ state: 'known', firstSeen: '2026-12-16T10:00:00.000Z' });
    const fixed = mergeProblems(again, [], '2026-12-16T12:00:00.000Z');
    expect(fixed[0]).toMatchObject({ state: 'resolved', lastSeen: '2026-12-16T12:00:00.000Z' });
    expect(mergeProblems(fixed, [], '2026-12-30T12:00:00.000Z')).toEqual([]);
    expect(problemsReport(fixed, 3)).toMatch(/0 open problems[\s\S]*Resolved: Older duplicate tools/);
  });
});

describe('the brain knows and reports Wren problems', () => {
  const stubStorage = () => {
    const store: Record<string, unknown> = {};
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: async (key: string) => ({ [key]: store[key] }),
          set: async (items: Record<string, unknown>) => Object.assign(store, items),
        },
      },
    };
    return store;
  };

  it('gives a short note of the open problems, none when all are resolved', async () => {
    const runs = [1, 2, 3].map(() => run([call('click'), call('point', { ok: false, error: 'OBSCURED' })]));
    const problems = mergeProblems([], findProblems(runs));
    const note = healthNote(problems);
    expect(note).toMatch(/^- /);
    expect(note).toMatch(/point keeps failing with OBSCURED/);
    expect(note.length).toBeLessThanOrEqual(600);
    expect(healthNote(problems.map(p => ({ ...p, state: 'resolved' as const })))).toBe('');
  });

  it('keeps a reported problem, counts the same title again, and drops it after a week', async () => {
    stubStorage();
    const first = await reportProblem({ title: 'look shows a stale page', evidence: 'after Enter the old URL' });
    expect(first).toMatchObject({ principle: 'brain', state: 'new', runs: 1 });
    const again = await reportProblem({ title: 'Look shows a stale page' });
    expect(again).toMatchObject({ state: 'known', runs: 2 });
    expect(await readReported()).toHaveLength(1);
    expect(await readReported(Date.now() + 8 * 86_400_000)).toHaveLength(0);
  });

  it('is offered as report_problem and recorded without running a page tool', async () => {
    stubStorage();
    expect(bridgeTools().map(t => t.name)).toContain('report_problem');
    const calls: string[] = [];
    const handle = createBridgeHandler({
      call: async name => {
        calls.push(name);
        return { text: '', isError: false };
      },
    });
    const out = (await handle('tools/call', {
      name: 'report_problem',
      arguments: { title: 'batch stops without saying why' },
    })) as { content: Array<{ text: string }>; isError: boolean };
    expect(out.isError).toBe(false);
    expect(out.content[0].text).toMatch(/Recorded: batch stops without saying why/);
    expect(calls).toEqual([]);
  });
});
