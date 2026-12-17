import { describe, expect, it } from 'vitest';
import { delegateProvider, newJob, watchChanged, watchTask } from '../jobs';
import type { BackgroundRuns } from '../jobs';

function fakeRuns(answers: Record<string, string>, never = new Set<string>()) {
  const started: Array<{ task: string; mode: string; parentId?: string }> = [];
  const stopped: string[] = [];
  const runs: BackgroundRuns = {
    spawn: async (task, o) => {
      started.push({ task, mode: o.mode, parentId: o.parentId });
      return task;
    },
    waitRun: async id => !never.has(id),
    result: async id => ({ status: 'done', outcome: 'success', answer: answers[id] ?? '' }),
    stop: id => void stopped.push(id),
  };
  return { runs, started, stopped };
}

const call = (input: unknown) => ({ toolCallId: 'c', toolName: 'delegate', input });

describe('delegate', () => {
  it('runs every task in the parent mode and returns each answer', async () => {
    const { runs, started } = fakeRuns({ a: 'Answer A', b: 'Answer B' });
    const p = delegateProvider(runs, { conversationId: 'parent', mode: () => 'ask' });
    const out = await p.execute(call({ tasks: [{ task: 'a' }, { task: 'b' }] }), new AbortController().signal);
    expect(started).toEqual([
      { task: 'a', mode: 'ask', parentId: 'parent' },
      { task: 'b', mode: 'ask', parentId: 'parent' },
    ]);
    expect(out.text).toMatch(/Task 1: success[\s\S]*Answer A[\s\S]*Task 2: success[\s\S]*Answer B/);
  });

  it('stops a task that does not finish, and refuses too many tasks', async () => {
    const { runs, stopped } = fakeRuns({}, new Set(['slow']));
    const p = delegateProvider(runs, { conversationId: 'parent', mode: () => 'ask' });
    const out = await p.execute(call({ tasks: [{ task: 'slow' }] }), new AbortController().signal);
    expect(stopped).toEqual(['slow']);
    expect(out.text).toMatch(/did not finish/);
    const many = await p.execute(
      call({ tasks: Array.from({ length: 5 }, (_, i) => ({ task: `t${i}` })) }),
      new AbortController().signal,
    );
    expect(many.isError).toBe(true);
  });
});

describe('jobs', () => {
  it('checks a new job', () => {
    expect(newJob({ task: 'x', every_minutes: 1 })).toMatch(/at least 5/);
    expect(newJob({ task: 'x' })).toMatch(/every_minutes/);
    expect(newJob({ task: 'x', every_minutes: 30, watch: true }, 1000)).toMatchObject({
      kind: 'watch',
      everyMinutes: 30,
    });
    expect(newJob({ task: 'x', in_minutes: 10 }, 0)).toMatchObject({ kind: 'task', at: 600_000 });
  });

  it('asks a watch to compare with its last answer', () => {
    const job = { id: 'j', task: 'Price of X?', kind: 'watch' as const, createdAt: 0 };
    expect(watchTask(job)).toMatch(/FIRST/);
    expect(watchTask({ ...job, lastAnswer: '$5' })).toMatch(/«\$5»[\s\S]*CHANGED/);
    expect(watchChanged('CHANGED: now $6')).toBe(true);
    expect(watchChanged('**Changed** now $6')).toBe(true);
    expect(watchChanged('SAME: $5')).toBe(false);
  });
});
