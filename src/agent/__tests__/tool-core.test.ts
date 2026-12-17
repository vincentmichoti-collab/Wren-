import { describe, expect, it } from 'vitest';
import { runBatch, ToolPipeline } from '../tool-core';

interface Call {
  toolCallId: string;
  toolName: string;
  input?: { tab?: number };
}
type Out = { id: string; text: string; ms?: number };

function pipelineWith(log: string[], opts: { exclusive?: string[]; perTab?: boolean } = {}) {
  const p = new ToolPipeline<Call, Out>({
    unknown: c => ({ id: c.toolCallId, text: 'unknown' }),
    failed: (c, _e, timedOut) => ({ id: c.toolCallId, text: timedOut ? 'timeout' : 'failed' }),
    timed: (o, ms) => ({ ...o, ms }),
  });
  p.provide({
    name: 't',
    handles: () => true,
    mode: c => (opts.exclusive?.includes(c.toolName) ? 'exclusive' : 'parallel'),
    resource: c => (opts.perTab && c.input?.tab !== undefined ? `tab:${c.input.tab}` : undefined),
    timeoutMs: c => (c.toolName === 'slow' ? 30 : undefined),
    execute: async (c, signal) => {
      log.push(`start ${c.toolCallId}`);
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, c.toolName === 'slow' ? 1_000 : 20);
        signal.addEventListener('abort', () => (clearTimeout(t), reject(new Error('aborted'))));
      });
      log.push(`end ${c.toolCallId}`);
      return { id: c.toolCallId, text: c.toolName };
    },
  });
  return p;
}

const batch = (p: ToolPipeline<Call, Out>, calls: Call[], recorded: string[]) =>
  runBatch(calls, p, {
    signal: new AbortController().signal,
    abortedReason: 'aborted',
    run: c => p.run(c, new AbortController().signal),
    record: async o => void recorded.push(o.id),
    skip: (c, reason) => ({ id: c.toolCallId, text: reason }),
  });

describe('tool core', () => {
  it('runs parallel calls together, exclusive ones alone, and records in model order', async () => {
    const log: string[] = [];
    const recorded: string[] = [];
    const p = pipelineWith(log, { exclusive: ['click'] });
    const calls = ['a', 'b', 'c'].map(id => ({ toolCallId: id, toolName: 'read' }));
    await batch(p, [...calls, { toolCallId: 'd', toolName: 'click' }], recorded);
    expect(log.slice(0, 3)).toEqual(['start a', 'start b', 'start c']);
    expect(log.indexOf('start d')).toBeGreaterThan(log.indexOf('end c'));
    expect(recorded).toEqual(['a', 'b', 'c', 'd']);
  });

  it('never overlaps calls on one resource', async () => {
    const log: string[] = [];
    const p = pipelineWith(log, { perTab: true });
    await batch(
      p,
      [
        { toolCallId: 'a', toolName: 'read', input: { tab: 1 } },
        { toolCallId: 'b', toolName: 'read', input: { tab: 1 } },
        { toolCallId: 'c', toolName: 'read', input: { tab: 2 } },
      ],
      [],
    );
    expect(log.indexOf('start b')).toBeGreaterThan(log.indexOf('end a'));
    expect(log.indexOf('start c')).toBeLessThan(log.indexOf('end a'));
  });

  it('times calls, stops them at their deadline, and lets listeners refuse or change outcomes', async () => {
    const p = pipelineWith([]);
    p.before('policy', c =>
      c.toolName === 'pay' ? { kind: 'deny', outcome: { id: c.toolCallId, text: 'refused' } } : undefined,
    );
    p.after('upper', (_c, o) => ({ ...o, text: o.text.toUpperCase() }));
    const ctl = new AbortController().signal;
    expect((await p.run({ toolCallId: 'x', toolName: 'pay' }, ctl)).text).toBe('REFUSED');
    const slow = await p.run({ toolCallId: 'y', toolName: 'slow' }, ctl);
    expect(slow.text).toBe('TIMEOUT');
    expect(slow.ms).toBeLessThan(900);
    const read = await p.run({ toolCallId: 'z', toolName: 'read' }, ctl);
    expect(read).toMatchObject({ text: 'READ' });
    expect(read.ms).toBeGreaterThanOrEqual(15);
  });
});
