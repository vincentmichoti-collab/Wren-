import { describe, expect, it } from 'vitest';
import { activityLine, liveLine, maskArgs, shortTarget } from '../activity-label';
import type { ToolRow } from '@src/ui/protocol';
import { runRows } from '@src/ui/protocol';

const row = (tool: string, args: unknown, result?: unknown): ToolRow => ({
  toolCallId: 'x',
  tool,
  args,
  status: 'done',
  result,
});

describe('activity rows', () => {
  it('names the target without its ref, with the effect and how a write was allowed', () => {
    const line = activityLine(
      row(
        'click',
        {},
        {
          ok: true,
          receipt: {
            target: '[a2] button «Send»',
            sensitive: 'submit',
            allowedBy: 'site-rule',
            effect: { verdict: 'none', signals: [] },
          },
        },
      ),
    );
    expect(line.label).toBe('Clicked button «Send»');
    expect(line.tags).toEqual(['no effect', "submit · allowed by the site's rule"]);
  });

  it('marks an address the agent wrote', () => {
    expect(activityLine(row('navigate', { url: 'https://a.example/' })).details).toEqual([
      'Address written by the agent',
    ]);
    expect(activityLine(row('navigate', { action: 'back' })).details).toEqual([]);
  });

  it('shows requests seen during an unclassified action as a plain detail, never for a classified one', () => {
    const signals = ['request: POST «/api/search»', 'request: GET «/img.png»'];
    expect(
      activityLine(row('click', {}, { receipt: { target: 'x', effect: { verdict: 'changed', signals } } })).details,
    ).toEqual(['Observed POST /api/search during this action; no approval was requested.']);
    expect(
      activityLine(
        row('click', {}, { receipt: { target: 'x', sensitive: 'submit', effect: { verdict: 'changed', signals } } }),
      ).details,
    ).toEqual([]);
  });

  it('counts fill_form fields and names the error code', () => {
    const line = activityLine(
      row(
        'fill_form',
        { fields: [{}, {}, {}], submit: { ref: 'a1' } },
        { ok: false, error: { code: 'USER_STEP', message: '' } },
      ),
    );
    expect(line.label).toBe('Filled 3 fields and submitted');
    expect(line.tags).toEqual(['USER_STEP']);
  });

  it('masks typed values', () => {
    expect(maskArgs({ target: { ref: 'a1' }, value: 'hunter2' })).toEqual({
      target: { ref: 'a1' },
      value: '(7 characters)',
    });
    expect(maskArgs({ fields: [{ ref: 'a1', value: '4111' }] })).toEqual({
      fields: [{ ref: 'a1', value: '(4 characters)' }],
    });
  });

  it('names the page read when the run began', () => {
    expect(activityLine(row('opened', undefined)).label).toBe('Looked at the page');
  });

  it('says what a read took: the page, more of it, or one element', () => {
    expect(activityLine(row('read', {})).label).toBe("Read the page's text");
    expect(activityLine(row('read', { offset: 20_000 })).label).toBe("Read more of the page's text");
    expect(activityLine(row('read', { ref: 'a4' })).label).toBe('Read the text of one element');
  });
});

describe('the rows of a run', () => {
  const done = (status: ToolRow['status']): ToolRow => ({ toolCallId: status, tool: 'done', args: {}, status });

  it('puts the page read at the start first and leaves out a done that went through', () => {
    const rows = runRows([row('click', {}), done('done')], { messageId: 'u1' });
    expect(rows.map(r => r.tool)).toEqual(['opened', 'click']);
    expect(rows[0]).toMatchObject({ toolCallId: 'opened:u1', status: 'done' });
  });

  it('keeps a done that was refused or skipped, and shows nothing for a done alone', () => {
    expect(runRows([done('failed'), done('skipped')]).map(r => r.status)).toEqual(['failed', 'skipped']);
    expect(runRows([done('done')])).toEqual([]);
  });
});

describe('the step running now', () => {
  const live = (tool: string, args: unknown, extra: Partial<ToolRow> = {}): ToolRow => ({
    toolCallId: 'r',
    tool,
    args,
    status: 'running',
    ...extra,
  });

  it('reads in the present tense with its target and site, never with an empty target', () => {
    expect(liveLine(live('click', {}, { target: 'button «Send»', site: 'shop.example' }))).toBe(
      'Clicking «Send» on shop.example',
    );
    expect(liveLine(live('click', {}))).toBe('Clicking');
    expect(liveLine(live('type', {}, { target: '[a4] textbox «To»' }))).toBe('Typing into «To»');
    expect(liveLine(live('snapshot', {}, { site: 'shop.example' }))).toBe('Looking at the page on shop.example');
  });

  it('names every tool in plain words, read_url included', () => {
    expect(liveLine(live('navigate', { url: 'https://docs.example/a/b' }, { site: 'x.example' }))).toBe(
      'Going to docs.example',
    );
    expect(liveLine(live('read_url', { url: 'https://news.example/story' }))).toBe('Reading news.example');
    expect(liveLine(live('show_plan', {}))).toBe('Sharing a plan');
    expect(liveLine(live('mystery_tool', {}))).toBe('Working: mystery tool');
    expect(activityLine(row('read_url', { url: 'https://news.example/story' })).label).toBe('Read news.example');
    expect(activityLine(row('show_plan', {})).label).toBe('Shared a plan');
    expect(activityLine(row('mystery_tool', {})).label).toBe('Used mystery tool');
  });

  it('names web searches by their first query and research by its number of questions', () => {
    expect(liveLine(live('web_search', { queries: ['wren song', 'robin song'] }))).toBe(
      'Searching the web for «wren song» +1',
    );
    expect(activityLine(row('web_search', { queries: ['wren song'] })).label).toBe('Searched the web for «wren song»');
    expect(liveLine(live('research', { questions: ['a', 'b', 'c'] }))).toBe('Researching 3 questions');
    expect(activityLine(row('research', { questions: ['a', 'b'] })).label).toBe('Researched 2 questions');
  });

  it('keeps the quoted name of a target', () => {
    expect(shortTarget('[a2] button «Send»')).toBe('«Send»');
    expect(shortTarget('[a2] generic')).toBe('generic');
  });
});

describe('the fast hands, in plain words', () => {
  it('says what a point pressed and whether the page changed', () => {
    const line = activityLine(
      row('point', { x: 368, y: 466 }, { ok: true, data: { hit: 'div.l', name: '♙', action: 'click', changed: true } }),
    );
    expect(line.label).toBe('Clicked «♙»');
    expect(line.tags).toEqual(['the page changed']);
  });

  it('says how long a look waited and whether the page changed', () => {
    const changed = activityLine(
      row('look', { wait: 3000 }, { ok: true, data: { waited: 'changed after waiting 604 ms' } }),
    );
    expect(changed.label).toBe('Waited 0.6 s: the page changed');
    const still = activityLine(row('look', { wait: 3000 }, { ok: true, data: { waited: 'no change in 3040 ms' } }));
    expect(still.label).toBe('Waited 3.0 s: nothing changed');
    expect(activityLine(row('look', {}, { ok: true, data: {} })).label).toBe('Looked at the page');
  });

  it('says what key typed, without the text', () => {
    const line = activityLine(
      row('key', { text: 'hello', keys: 'Enter' }, { ok: true, data: { chars: 5, changed: true } }),
    );
    expect(line.label).toBe('Typed 5 characters, then Enter');
  });

  it('reads the running point in the present tense', () => {
    expect(liveLine({ ...row('point', { x: 10.4, y: 20 }), status: 'running' })).toBe('Clicking at 10, 20');
    expect(liveLine({ ...row('look', { wait: 2000 }), status: 'running' })).toBe(
      'Waiting up to 2.0 s for the page to change',
    );
  });
});
