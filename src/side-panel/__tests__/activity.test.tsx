// The activity block's status line: Thinking…, Working… or Waiting for you… with the time so far while the run works,
// then "Worked for", from when the run began to its last reply.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { elapsed, modelsLine, phaseOf, stepTime, stepsSummary } from '../Activity';
import { Transcript } from '../Transcript';
import type { DisplayEntry, ToolRow } from '@src/ui/protocol';

const row = (status: ToolRow['status']): ToolRow => ({ toolCallId: status, tool: 'click', args: {}, status });
const user = (id: string, at: string): DisplayEntry => ({ kind: 'user', id, text: 'Hi', at });
const reply = (id: string, at: string, extra: Partial<Extract<DisplayEntry, { kind: 'assistant' }>> = {}) =>
  ({ kind: 'assistant', id, text: '', at, tools: [], ...extra }) as DisplayEntry;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

afterEach(() => vi.useRealTimers());

describe('activity status line', () => {
  it('formats the elapsed time', () => {
    expect(elapsed(4_900)).toBe('4s');
    expect(elapsed(125_000)).toBe('2m 5s');
    expect(elapsed(3_780_000)).toBe('1h 3m');
    expect(elapsed(-50)).toBe('0s');
  });

  it('is Working while a tool runs, Waiting for you on a card, and Thinking otherwise', () => {
    expect(phaseOf([row('done'), row('running')], false)).toBe('working');
    expect(phaseOf([row('running'), row('waiting')], false)).toBe('waiting');
    expect(phaseOf([row('done')], true)).toBe('waiting');
    expect(phaseOf([row('done')], false)).toBe('thinking');
  });

  it('a finished run reads "Worked for", from when the run began to its last reply', () => {
    const html = renderToStaticMarkup(
      <Transcript
        entries={[
          user('u', '2026-10-08T10:00:00.000Z'),
          reply('a1', '2026-10-08T10:00:05.000Z', { runStartedAt: '2026-10-08T10:00:01.000Z', tools: [row('done')] }),
          reply('a2', '2026-10-08T10:01:13.000Z', { runStartedAt: '2026-10-08T10:00:01.000Z', text: 'Done.' }),
        ]}
        streaming={null}
      />,
    );
    expect(text(html)).toContain('Worked for 1m 12s');
    expect(html).toContain('aria-expanded="false"');
  });

  it('a reply stored without the run start counts from its model call', () => {
    const html = renderToStaticMarkup(
      <Transcript
        entries={[user('u', '2026-10-08T10:00:00.000Z'), reply('a', '2026-10-08T10:00:09.000Z', { durationMs: 3000 })]}
        streaming={null}
      />,
    );
    expect(text(html)).toContain('Worked for 3s');
    expect(html).not.toContain('aria-expanded');
  });

  it('a working run shows its phase and the time since it began', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-08T10:00:20.000Z'));
    const entries = [
      user('u', '2026-10-08T10:00:00.000Z'),
      reply('a', '2026-10-08T10:00:05.000Z', { runStartedAt: '2026-10-08T10:00:01.000Z', tools: [row('running')] }),
    ];
    const html = renderToStaticMarkup(<Transcript entries={entries} streaming={null} live={{ waiting: false }} />);
    expect(text(html)).toContain('Working… 19s');
    expect(text(html)).not.toContain('Worked for');
  });

  it('before the first reply the line stands alone, and a message sent during the run starts its own time', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-08T10:00:30.000Z'));
    const entries = [
      user('u1', '2026-10-08T10:00:00.000Z'),
      reply('a', '2026-10-08T10:00:05.000Z', { runStartedAt: '2026-10-08T10:00:01.000Z', tools: [row('done')] }),
      user('u2', '2026-10-08T10:00:26.000Z'),
    ];
    const html = renderToStaticMarkup(
      <Transcript
        entries={entries}
        streaming={{ id: 'next', text: '' }}
        live={{ startedAt: '2026-10-08T10:00:01.000Z', waiting: false }}
      />,
    );
    expect(text(html)).toContain('Worked for 4s');
    expect(text(html)).toContain('Thinking… 4s');
  });

  it('no block of a working run shows its answer line, also one a saved file split off', () => {
    const entries: DisplayEntry[] = [
      user('u', '2026-10-08T10:00:00.000Z'),
      reply('a1', '2026-10-08T10:00:05.000Z', { text: 'Saving the report.' }),
      { kind: 'download', id: 'd', name: 'report.md', downloadId: 1, bytes: 10, at: '2026-10-08T10:00:06.000Z' },
      reply('a2', '2026-10-08T10:00:08.000Z', { text: 'Still working.' }),
    ];
    const lines = (live?: { waiting: boolean }) =>
      renderToStaticMarkup(<Transcript entries={entries} streaming={null} live={live} />).match(
        /data-role="assistant"[\s\S]*?aria-label="Copy"/g,
      )?.length ?? 0;
    expect(lines({ waiting: false })).toBe(0);
    expect(lines()).toBe(2);
  });
});

describe('live step and timeline', () => {
  it('shows the running step open, in the present tense with its own time, and the finished ones as one line', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-08T10:00:20.000Z'));
    const running: ToolRow = {
      toolCallId: 'c2',
      tool: 'click',
      args: {},
      status: 'running',
      target: 'button «Send»',
      site: 'shop.example',
      startedAt: Date.parse('2026-10-08T10:00:17.000Z'),
    };
    const done: ToolRow = {
      toolCallId: 'c1',
      tool: 'snapshot',
      args: {},
      status: 'done',
      startedAt: 1000,
      endedAt: 2400,
    };
    const entries = [
      user('u', '2026-10-08T10:00:00.000Z'),
      reply('a', '2026-10-08T10:00:05.000Z', { runStartedAt: '2026-10-08T10:00:01.000Z', tools: [done, running] }),
    ];
    const html = renderToStaticMarkup(<Transcript entries={entries} streaming={null} live={{ waiting: false }} />);
    expect(html).toContain('data-role="live-step"');
    expect(text(html)).toContain('Clicking «Send» on shop.example 3s');
    expect(text(html)).toContain('Working… 19s · 1 step');
    // The finished steps are one summary line, before the status line at the bottom.
    const shown = text(html);
    expect(shown.indexOf('Looked at the page')).toBeGreaterThan(-1);
    expect(shown.indexOf('Looked at the page')).toBeLessThan(shown.indexOf('Working…'));
  });

  it('says the run is paused while the user holds the tab', () => {
    expect(phaseOf([row('running')], false, true)).toBe('held');
    const html = renderToStaticMarkup(
      <Transcript
        entries={[user('u', '2026-10-08T10:00:00.000Z')]}
        streaming={null}
        live={{ waiting: false, held: true }}
      />,
    );
    expect(text(html)).toContain('Paused while you have control');
  });

  it('times a step in tenths under ten seconds', () => {
    expect(stepTime(1400)).toBe('1.4s');
    expect(stepTime(75_000)).toBe('1m 15s');
  });
});

describe('models line', () => {
  it('names each model once, in order, with its turns and without the provider prefix', () => {
    expect(modelsLine(['meta/muse-ember-1.1:free', 'gemini-3.5-flash-lite', 'meta/muse-ember-1.1:free'])).toBe(
      'muse-ember-1.1:free ×2 · gemini-3.5-flash-lite',
    );
    expect(modelsLine([undefined, undefined])).toBe('');
  });
});

describe('a run shown as Claude Code shows it', () => {
  it("puts each reply's words before the steps it took, in order, with the status once at the end", () => {
    const step = (id: string, tool: string): ToolRow => ({ toolCallId: id, tool, args: {}, status: 'done' });
    const entries = [
      user('u', '2026-10-08T10:00:00.000Z'),
      reply('a', '2026-10-08T10:00:05.000Z', {
        runStartedAt: '2026-10-08T10:00:01.000Z',
        text: 'Checking the inbox.',
        tools: [step('c1', 'mcp__claude_ai_Gmail__search_threads')],
      }),
      reply('b', '2026-10-08T10:00:09.000Z', { text: 'You have 3 new emails.' }),
    ];
    const shown = text(renderToStaticMarkup(<Transcript entries={entries} streaming={null} />));
    const order = ['Checking the inbox.', 'Gmail · search threads', 'You have 3 new emails.', 'Worked for'].map(s =>
      shown.indexOf(s),
    );
    expect(order.every(i => i >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    expect(shown).not.toContain('mcp');
  });

  it('names the first two steps of a batch and how many more', () => {
    const rows = ['snapshot', 'snapshot', 'snapshot'].map((tool, i) => ({
      toolCallId: `c${i}`,
      tool,
      args: {},
      status: 'done' as const,
    }));
    expect(stepsSummary(rows)).toMatch(/, .* \+1$/);
  });
});

it("shows a model's note as its narration, not as a step", () => {
  const entries = [
    user('u', '2026-10-08T10:00:00.000Z'),
    reply('a', '2026-10-08T10:00:05.000Z', {
      runStartedAt: '2026-10-08T10:00:01.000Z',
      tools: [
        { toolCallId: 'n', tool: 'note', args: { text: 'Searching Wikipedia.' }, status: 'done' },
        { toolCallId: 's', tool: 'snapshot', args: {}, status: 'done' },
      ],
    }),
  ];
  const shown = text(renderToStaticMarkup(<Transcript entries={entries} streaming={null} />));
  expect(shown).toContain('Searching Wikipedia.');
  expect(shown).not.toContain('Used note');
  expect(shown).toContain('· 1 step');
});
