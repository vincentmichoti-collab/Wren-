// Showing where the agent acts and what it does, and letting the user step in:
// - the pointer cue for a layer action notice, and the sweep for a read of the page (drawn by border.ts);
// - when each step began and ended, stamped on the panel's tool rows for the live step and the timeline;
// - Take over: while the user holds the tab, the agent's next layer call waits, and an action that waited is not run
//   (the page may have changed under it) but answered so the agent looks again;
// - the plan: in Ask mode the agent may show a short plan; reads go on, and its first write waits for the user's answer.
import type { ActionNotice, Result } from '@src/browser-control';
import type { AgentTool } from '@src/agent/tools';
import type { AgentEvent } from '@src/ui/protocol';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';
import type { PointerCue } from './border';

const VERBS: Record<string, MessageKey> = {
  click: 'pointer.click',
  type: 'pointer.type',
  set: 'pointer.set',
  press: 'pointer.press',
  hover: 'pointer.hover',
  scroll: 'pointer.scroll',
  upload: 'pointer.upload',
  fill_form: 'pointer.fill',
};

const READS: Record<string, MessageKey> = {
  snapshot: 'pointer.read',
  read: 'pointer.read',
  find: 'pointer.find',
};

/** The part of a layer description worth a label: the quoted name, «Send», or the description cut short. */
export function targetName(description: string): string {
  const quoted = /«[^»]*»/.exec(description);
  const name = (quoted ? quoted[0] : description).trim();
  return name.length > 48 ? `${name.slice(0, 47)}…` : name;
}

/** The cue for an action notice: a cursor at the point and the box with "Clicking «Send»". */
export function cueOf(notice: ActionNotice): PointerCue {
  return {
    kind: 'act',
    x: notice.point.x,
    y: notice.point.y,
    box: notice.box,
    label: t(VERBS[notice.tool] ?? 'pointer.other', { target: targetName(notice.target) }),
  };
}

/** The cue for a tool that reads the page, or null for any other tool. */
export function readCue(tool: string): PointerCue | null {
  const key = READS[tool];
  return key ? { kind: 'read', label: t(key) } : null;
}

/**
 * Stamps a tool event's row with when the step began (ms since the epoch) and, at its end, when it ended. `starts`
 * keeps the beginnings between events. Other events pass through.
 */
export function stampRow(event: AgentEvent, starts: Map<string, number>, now = Date.now()): AgentEvent {
  if (
    event.type !== 'tool_execution_start' &&
    event.type !== 'tool_execution_update' &&
    event.type !== 'tool_execution_end'
  )
    return event;
  const id = event.row.toolCallId;
  if (event.type === 'tool_execution_start' || !starts.has(id)) starts.set(id, now);
  const startedAt = starts.get(id)!;
  if (event.type !== 'tool_execution_end') return { ...event, row: { ...event.row, startedAt } };
  starts.delete(id);
  return { ...event, row: { ...event.row, startedAt, endedAt: now } };
}

/** Tools that read or move: they never wait for a plan, as reading and moving never ask. */
const PLAN_HOLDS = new Set(['click', 'set', 'type', 'press', 'fill_form', 'upload']);

/** The page actions a Take over makes the agent look again before: everything but reading the page and the tabs. */
const LOOKS = new Set(['snapshot', 'read', 'find', 'screenshot', 'wait']);

/** A layer call answered without running it. Nothing was dispatched. */
export function notRun(message: string, hint: string): Result {
  return {
    ok: false,
    error: { code: 'CANCELLED', message, delivered: false, hint },
    text: `error CANCELLED (nothing dispatched)\n${message}\n${hint}`,
  };
}

/** One conversation's controls: Take over and the plan. */
export class RunControl {
  #held: { promise: Promise<void>; release: () => void } | null = null;
  /** The plan: none shown, waiting for the user, approved, or the user asked for a change. */
  #plan: 'none' | 'waiting' | 'approved' | 'changed' = 'none';
  #planAnswered: { promise: Promise<void>; release: () => void } | null = null;

  constructor(private readonly hooks: { mode: () => 'ask' | 'auto' | string } = { mode: () => 'ask' }) {}

  get held(): boolean {
    return this.#held !== null;
  }

  get plan(): 'none' | 'waiting' | 'approved' | 'changed' {
    return this.#plan;
  }

  /** Take over: true when the user now holds the tab (false when they already did). */
  takeOver(): boolean {
    if (this.#held) return false;
    let release = () => {};
    const promise = new Promise<void>(resolve => (release = resolve));
    this.#held = { promise, release };
    return true;
  }

  /** Give back: true when the user held the tab. */
  giveBack(): boolean {
    const held = this.#held;
    if (!held) return false;
    this.#held = null;
    held.release();
    return true;
  }

  /** A plan was shown: writes wait until it is answered. */
  planShown(): void {
    this.#plan = 'waiting';
    this.#planAnswered?.release();
    let release = () => {};
    const promise = new Promise<void>(resolve => (release = resolve));
    this.#planAnswered = { promise, release };
  }

  /** The user answered the plan card; a withdrawn card counts as no answer, and writes go on as without a plan. */
  planAnswered(answer: 'approve' | 'change' | 'withdrawn'): void {
    this.#plan = answer === 'approve' ? 'approved' : answer === 'change' ? 'changed' : 'none';
    this.#planAnswered?.release();
    this.#planAnswered = null;
  }

  /**
   * Runs a layer call through the controls: it waits while the user holds the tab, and a write waits for an open
   * plan. A page action that waited for a Take over, and a write after the user asked to change the plan, are answered
   * without being run.
   */
  async call(tool: string, run: () => Promise<Result>, signal?: AbortSignal): Promise<Result> {
    if (this.#held) {
      await until(this.#held.promise, signal);
      if (!LOOKS.has(tool)) {
        return notRun(
          'The user took over the tab while this call waited, and gave it back. The call was not run: the page may have changed.',
          'Take a snapshot to see the page as it is now, then go on with the task.',
        );
      }
    }
    if (PLAN_HOLDS.has(tool) && this.hooks.mode() === 'ask') {
      if (this.#plan === 'waiting' && this.#planAnswered) await until(this.#planAnswered.promise, signal);
      if (this.#plan === 'changed') {
        return notRun(
          'The user asked to change your plan before anything is changed on the page. Their message says what to change.',
          'Show the revised plan with show_plan, then wait for their answer before you change anything.',
        );
      }
    }
    return run();
  }
}

/** Resolves when `promise` does or the signal aborts, whichever is first. */
async function until(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return promise;
  if (signal.aborted) return;
  await new Promise<void>(resolve => {
    const done = () => {
      signal.removeEventListener('abort', done);
      resolve();
    };
    signal.addEventListener('abort', done);
    void promise.then(done);
  });
}

export const SHOW_PLAN = 'show_plan';

/** Plan steps from the model's arguments: plain one-line strings, at most eight, each cut to 160 characters. */
export function planSteps(args: Record<string, unknown>): string[] {
  const steps = Array.isArray(args.steps) ? args.steps : [];
  return steps
    .filter((s): s is string => typeof s === 'string')
    .map(s => s.replace(/\s+/g, ' ').trim().slice(0, 160))
    .filter(Boolean)
    .slice(0, 8);
}

/** The plan tool, offered in runs that start in Ask mode. */
export const SHOW_PLAN_TOOL: AgentTool = {
  name: SHOW_PLAN,
  source: 'agent',
  group: 'working',
  description:
    'Show the user a short plan before you change anything on a page. Use it for tasks that will submit, send, buy, delete, upload or fill in forms; skip it for tasks that only read. 2 to 6 steps in plain words. You can keep reading pages while the user looks at it; your first change on a page waits until they approve it. If they ask for a change, their message arrives as a user message: revise the plan and show it again.',
  parameters: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        items: { type: 'string', maxLength: 160 },
        minItems: 1,
        maxItems: 8,
        description: 'The steps, each one short sentence',
      },
    },
    required: ['steps'],
    additionalProperties: false,
  },
};
