import { describe, expect, it } from 'vitest';
import { RunTimer, timingLine, unionLength } from '../timing';
import type { ToolRow } from '@src/ui/protocol';

const row = (toolCallId: string, tool: string, status: ToolRow['status'] = 'done') =>
  ({ toolCallId, tool, args: {}, status }) as ToolRow;

describe('RunTimer', () => {
  it('splits a run into startup, model, tools and the rest', () => {
    let clock = 0;
    const timer = new RunTimer('c1', () => clock);
    clock = 300;
    timer.on({ type: 'agent_start', runId: 'r1' });
    timer.on({ type: 'turn_start', turn: 1 });
    clock = 700;
    timer.on({ type: 'message_update', id: 'm', text: 'Looking' });
    clock = 1_300;
    timer.on({ type: 'turn_end', turn: 1 });
    // Two reads in parallel, 1300–1500 and 1350–1600: 300 ms of tool time, not 450.
    timer.on({ type: 'tool_execution_start', messageId: 'm', row: row('a', 'snapshot') });
    clock = 1_350;
    timer.on({ type: 'tool_execution_start', messageId: 'm', row: row('b', 'find') });
    clock = 1_500;
    timer.on({ type: 'tool_execution_end', messageId: 'm', row: row('a', 'snapshot') });
    clock = 1_600;
    timer.on({ type: 'tool_execution_end', messageId: 'm', row: row('b', 'find') });
    clock = 1_700;
    timer.on({ type: 'turn_start', turn: 2 });
    clock = 2_200;
    timer.on({ type: 'turn_end', turn: 2 });
    clock = 2_250;
    const t = timer.finish();
    expect(t).toMatchObject({
      runId: 'r1',
      totalMs: 2_250,
      startupMs: 300,
      turns: 2,
      modelMs: 1_500,
      firstTextMs: 400,
      toolMs: 300,
      otherMs: 150,
    });
    expect(t.tools).toEqual([
      { tool: 'snapshot', ms: 200, status: 'done' },
      { tool: 'find', ms: 250, status: 'done' },
    ]);
    expect(timingLine(t)).toContain('slowest find 250, snapshot 200');
  });

  it('sums turns and tokens per model that answered', () => {
    const timer = new RunTimer('c1', () => 0);
    const reply = (id: string, model: string, input: number, cacheRead: number, output: number) =>
      timer.on({
        type: 'message_end',
        entry: {
          kind: 'assistant',
          id,
          text: '',
          at: '',
          tools: [],
          model: { providerId: 'p', model },
          usage: { input, output, cacheRead, cacheWrite: 0 },
        },
      } as Parameters<RunTimer['on']>[0]);
    reply('1', 'meta/muse-ember-1.1:free', 20_000, 0, 100);
    reply('2', 'gemini-3.5-flash-lite', 25_000, 15_000, 50);
    reply('3', 'meta/muse-ember-1.1:free', 22_000, 0, 80);
    const t = timer.finish();
    expect(t.models).toEqual([
      { model: 'meta/muse-ember-1.1:free', turns: 2, input: 42_000, cacheRead: 0, output: 180 },
      { model: 'gemini-3.5-flash-lite', turns: 1, input: 25_000, cacheRead: 15_000, output: 50 },
    ]);
    expect(timingLine(t)).toContain(
      'by model: meta/muse-ember-1.1:free 2 turns, in 42000 (cache 0) out 180; gemini-3.5-flash-lite 1 turns',
    );
  });

  it('counts overlapping spans once', () => {
    expect(
      unionLength([
        [0, 10],
        [5, 15],
        [20, 25],
      ]),
    ).toBe(20);
    expect(unionLength([])).toBe(0);
  });
});
