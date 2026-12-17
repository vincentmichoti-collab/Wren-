// Showing where the agent acts, the step times, Take over and the plan gate.
import { describe, expect, it, vi } from 'vitest';
import type { ActionNotice, Result } from '@src/browser-control';
import type { AgentEvent, ToolRow } from '@src/ui/protocol';
import { RunControl, cueOf, planSteps, readCue, stampRow, targetName } from '../visibility';
import { PageBorder } from '../border';
import type { PointerCue } from '../border';
import { groupLook } from '../bindings';

// bindings.ts reads the panel's path from panel.ts, which registers Chrome listeners when loaded.
vi.mock('../panel', () => ({ PANEL_PATH: 'sidepanel.html' }));

const ok: Result = { ok: true, text: 'ok' };
const notice = (tool: string, target: string): ActionNotice => ({
  sessionId: 's1',
  tool,
  tabId: 1,
  frameId: 'main',
  point: { x: 40, y: 30 },
  box: { x: 10, y: 20, width: 60, height: 20 },
  target,
});
const row = (toolCallId: string): ToolRow => ({ toolCallId, tool: 'click', args: {}, status: 'running' });

describe('pointer cues', () => {
  it('label the action with the target’s quoted name, in the present tense', () => {
    expect(cueOf(notice('click', 'button «Send»'))).toEqual({
      kind: 'act',
      x: 40,
      y: 30,
      box: { x: 10, y: 20, width: 60, height: 20 },
      label: 'Clicking «Send»',
    });
    expect(cueOf(notice('type', 'textbox «Search»')).label).toBe('Typing into «Search»');
    expect(cueOf(notice('drag', 'link')).label).toBe('Working on link');
  });

  it('cut a long description, and keep one without a quoted name', () => {
    expect(targetName('generic')).toBe('generic');
    expect(targetName(`button «${'x'.repeat(80)}»`)).toHaveLength(48);
  });

  it('sweep the page for the tools that read it, and nothing else', () => {
    expect(readCue('snapshot')).toEqual({ kind: 'read', label: 'Reading the page' });
    expect(readCue('find')?.label).toBe('Searching the page');
    expect(readCue('click')).toBeNull();
  });
});

describe('PageBorder.cue', () => {
  function setup(enabled = true) {
    const cues: Array<[number, PointerCue]> = [];
    let release: () => void = () => undefined;
    const border = new PageBorder({
      conversationOf: async tabId => (tabId === 1 ? 'a' : null),
      tabsOf: async () => [1],
      scopedTabs: async () => [1],
      enabled: async () => enabled,
      inject: async (_tabId, state) => {
        if (state === 'hidden') await new Promise<void>(resolve => (release = resolve));
      },
      point: async (tabId, cue) => void cues.push([tabId, cue]),
    });
    return { border, cues, release: () => release() };
  }
  const cue: PointerCue = { kind: 'read', label: 'Reading the page' };

  it('draws every action, whoever drives the tab and whether or not the border switch is on', async () => {
    // A run in the panel, a tab of no run (Claude Code through the bridge), and a tab with the border switched off.
    const { border, cues } = setup();
    await border.cue(1, cue);
    await border.status('a', 'running');
    await border.cue(1, cue);
    await border.cue(2, cue);
    expect(cues).toEqual([
      [1, cue],
      [1, cue],
      [2, cue],
    ]);
    const off = setup(false);
    await off.border.cue(1, cue);
    expect(off.cues).toEqual([[1, cue]]);
  });

  it('fades a tab that has only a pointer layer before a screenshot, so the model never sees the pointer', async () => {
    const { border, release } = setup(false);
    await border.cue(1, cue);
    let hidden = false;
    const shot = border.around(1, async () => {
      hidden = true;
      return 'image';
    });
    await vi.waitFor(() => release());
    release();
    await shot;
    expect(hidden).toBe(true);
  });

  it('draws nothing while a screenshot of the tab is taken', async () => {
    const { border, cues, release } = setup();
    await border.status('a', 'running');
    let during = -1;
    const shot = border.around(1, async () => {
      await border.cue(1, cue);
      during = cues.length;
      return 'image';
    });
    await vi.waitFor(() => release());
    release();
    await shot;
    expect(during).toBe(0);
    await border.cue(1, cue);
    expect(cues).toHaveLength(1);
  });
});

describe('stampRow', () => {
  it('stamps when a step began, keeps it on updates, and adds its end', () => {
    const starts = new Map<string, number>();
    const start = stampRow({ type: 'tool_execution_start', messageId: 'm', row: row('c1') }, starts, 1000);
    const update = stampRow({ type: 'tool_execution_update', messageId: 'm', row: row('c1') }, starts, 1500);
    const end = stampRow(
      { type: 'tool_execution_end', messageId: 'm', row: { ...row('c1'), status: 'done' } },
      starts,
      2400,
    );
    expect((start as Extract<AgentEvent, { row: ToolRow }>).row.startedAt).toBe(1000);
    expect((update as Extract<AgentEvent, { row: ToolRow }>).row.startedAt).toBe(1000);
    expect((end as Extract<AgentEvent, { row: ToolRow }>).row).toMatchObject({ startedAt: 1000, endedAt: 2400 });
    expect(starts.size).toBe(0);
    const other: AgentEvent = { type: 'turn_start', turn: 1 };
    expect(stampRow(other, starts)).toBe(other);
  });
});

describe('RunControl: Take over', () => {
  it('holds the next call until Give back, then answers a page action without running it', async () => {
    const control = new RunControl();
    expect(control.takeOver()).toBe(true);
    expect(control.takeOver()).toBe(false);
    const run = vi.fn(async () => ok);
    const pending = control.call('click', run);
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
    expect(control.giveBack()).toBe(true);
    const result = await pending;
    expect(run).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.error).toMatchObject({ code: 'CANCELLED', delivered: false });
    expect(result.text).toContain('nothing dispatched');
    expect(control.giveBack()).toBe(false);
  });

  it('runs a read that waited, since it looks at the page as it is now', async () => {
    const control = new RunControl();
    control.takeOver();
    const pending = control.call('snapshot', async () => ok);
    control.giveBack();
    expect(await pending).toBe(ok);
  });

  it('lets Stop end the wait', async () => {
    const control = new RunControl();
    control.takeOver();
    const stop = new AbortController();
    const pending = control.call('click', async () => ok, stop.signal);
    stop.abort();
    expect((await pending).ok).toBe(false);
  });
});

describe('RunControl: the plan', () => {
  it('holds a write until the plan is approved, and lets reads and moves through', async () => {
    const control = new RunControl();
    control.planShown();
    expect(await control.call('snapshot', async () => ok)).toBe(ok);
    expect(await control.call('navigate', async () => ok)).toBe(ok);
    const run = vi.fn(async () => ok);
    const pending = control.call('click', run);
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
    control.planAnswered('approve');
    expect(await pending).toBe(ok);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('refuses writes after the user asked for a change, until a new plan is approved', async () => {
    const control = new RunControl();
    control.planShown();
    control.planAnswered('change');
    const refused = await control.call('type', async () => ok);
    expect(refused.error?.code).toBe('CANCELLED');
    expect(refused.text).toContain('show_plan');
    control.planShown();
    control.planAnswered('approve');
    expect(await control.call('type', async () => ok)).toBe(ok);
  });

  it('does not hold writes in Auto mode, or when the card was withdrawn', async () => {
    const auto = new RunControl({ mode: () => 'auto' });
    auto.planShown();
    expect(await auto.call('click', async () => ok)).toBe(ok);
    const ask = new RunControl();
    ask.planShown();
    ask.planAnswered('withdrawn');
    expect(await ask.call('click', async () => ok)).toBe(ok);
  });

  it('takes plain one-line steps, at most eight', () => {
    expect(planSteps({ steps: ['  Open\nthe form ', 3, '', 'Send'] })).toEqual(['Open the form', 'Send']);
    expect(planSteps({ steps: Array.from({ length: 12 }, (_, i) => `s${i}`) })).toHaveLength(8);
    expect(planSteps({})).toEqual([]);
  });
});

describe('groupLook', () => {
  it('is orange with ● while Wren drives, its own colour when the user holds it or the run is idle', () => {
    expect(groupLook('c1', 'running')).toEqual({ color: 'orange', prefix: '● ' });
    expect(groupLook('c1', 'running', true).color).not.toBe('orange');
    expect(groupLook('c1', 'running', true).prefix).toBe('Ⅱ ');
    expect(groupLook('c1', 'done').color).not.toBe('orange');
    expect(groupLook('c1', 'awaiting_user').prefix).toBe('! ');
  });
});
