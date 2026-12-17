// Guards against loops. A nudge is a note on the tool result that caused it; a stop ends the run with one salvage call.
// Counters belong to the run and are not reset by navigation.
import type { Result } from '@src/browser-control';
import type { GuardState } from '@src/store/types';
import { EMPTY_GUARDS } from '@src/store/types';

export const REPEAT_WINDOW = 10;
/**
 * A repeat is noted at 3 and insisted on from 5 (D guard/repeat-tool-reminder, H tool_guardrails). Advisory only, as in
 * both: a long run may read the same page many times on purpose.
 */
export const REPEAT_LIMIT = 3;
export const REPEAT_INSIST = 5;
export const NO_EFFECT_NUDGE = 2;
export const NO_EFFECT_STOP = 3;
export const ERROR_STOP = 5;

export interface GuardVerdict {
  nudge?: string;
  stop?: string;
  /** Which guard stopped the run. */
  guard?: 'errors' | 'no_effect' | 'repeat';
}

const NO_EFFECT_TOOLS = new Set(['click', 'set', 'type', 'press', 'fill_form']);
const OBSERVATION_TOOLS = new Set(['look', 'screenshot', 'read', 'snapshot']);

function targetKey(args: Record<string, unknown>): string | null {
  const target = args.target ?? args.submit;
  return target ? JSON.stringify(target) : null;
}

/**
 * The same call by what it acted on: a click on link «Latest LTS» is the same click whatever ref it was given, since
 * refs change with every snapshot.
 */
export function targetSignature(tool: string, result: Result | undefined): string | null {
  const target = result?.receipt?.target;
  if (!target) return null;
  const url = result?.page?.url ?? '';
  return `${tool} @ ${target} on ${url} → ${result?.receipt?.effect.verdict ?? 'ok'}`;
}

/** A cycle in the last calls: A,B,A,B or A,B,C,A,B,C, ending with the newest. */
export function cycleLength(recent: string[]): number {
  for (const period of [2, 3, 4]) {
    if (recent.length < period * 2) continue;
    const tail = recent.slice(-period * 2);
    if (new Set(tail.slice(0, period)).size < 2) continue;
    if (tail.slice(0, period).every((sig, i) => sig === tail[period + i])) return period;
  }
  return 0;
}

/** The signature of a call: tool, arguments (the agent's purpose left out) and what came of it. */
export function signature(
  tool: string,
  args: Record<string, unknown>,
  result: Result | undefined,
  isError: boolean,
): string {
  const rest = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'intent'));
  const outcome = result
    ? result.ok
      ? (result.receipt?.effect.verdict ?? 'ok')
      : (result.error?.code ?? 'error')
    : isError
      ? 'error'
      : 'ok';
  return `${tool} ${JSON.stringify(rest)} → ${outcome}`;
}

export class Guards {
  state: GuardState;

  constructor(state: GuardState = EMPTY_GUARDS) {
    this.state = structuredClone(state);
  }

  /** The same call (tool and arguments) failing in a row: how many times, and its last error. */
  #failing = new Map<string, { count: number; error: string }>();

  /** A call that failed twice in a row exactly as given: the refusal, so it is not sent a third time. */
  circuit(tool: string, args: Record<string, unknown>): string | null {
    const f = this.#failing.get(`${tool} ${JSON.stringify(args)}`);
    if (!f || f.count < 2) return null;
    return `refused: this exact ${tool} call failed ${f.count} times in a row (${f.error.slice(0, 200)}). It is not sent again: change the call or use another tool.`;
  }

  /** Records one call's outcome and says whether to nudge or stop. */
  record(
    tool: string,
    args: Record<string, unknown>,
    result: Result | undefined,
    isError: boolean,
    text = '',
  ): GuardVerdict {
    const callKey = `${tool} ${JSON.stringify(args)}`;
    if (isError) {
      const lines = text.split('\n');
      const error = lines.find(l => /error|failed|refused/i.test(l)) ?? lines[0] ?? '';
      this.#failing.set(callKey, { count: (this.#failing.get(callKey)?.count ?? 0) + 1, error });
    } else this.#failing.delete(callKey);
    const s = this.state;
    // Looking again is how a model waits for a page: observations that worked are not repeats to warn about.
    if (!isError && OBSERVATION_TOOLS.has(tool)) return {};
    const sig = signature(tool, args, result, isError);
    s.recent = [...s.recent, sig].slice(-REPEAT_WINDOW);
    s.errorsInRow = isError ? s.errorsInRow + 1 : 0;
    // Reported, not stopped: the model decides what a run of failures means. The turn cap still bounds the run.
    if (s.errorsInRow >= ERROR_STOP) return { nudge: `[report] ${s.errorsInRow} calls in a row have failed.` };
    const failed = isError ? this.#failing.get(callKey) : undefined;
    if (failed && failed.count >= 2) {
      return { nudge: `[report] this exact ${tool} call has failed ${failed.count} times in a row.` };
    }

    const key = NO_EFFECT_TOOLS.has(tool) ? targetKey(args) : null;
    if (
      key &&
      result?.ok &&
      result.receipt?.effect.verdict === 'none' &&
      result.receipt.postcondition?.status !== 'met'
    ) {
      const count = (s.noEffect[key] ?? 0) + 1;
      s.noEffect[key] = count;
      const signals = result.receipt.effect.signals.join(' · ') || 'no signal';
      // A report of what the hands felt; what it means, and what to try, is the model's call.
      return {
        nudge:
          count >= NO_EFFECT_NUDGE
            ? `[report] ${tool} on this target has had no effect ${count} times (${signals}).`
            : `[report] nothing on the page changed after this ${tool} (${signals}).`,
      };
    }
    const byTarget = targetSignature(tool, result);
    if (byTarget) s.recent = [...s.recent.slice(0, -1), sig, byTarget].slice(-REPEAT_WINDOW);
    const repeats = Math.max(
      s.recent.filter(r => r === sig).length,
      byTarget ? s.recent.filter(r => r === byTarget).length : 0,
    );
    if (repeats >= REPEAT_INSIST) {
      return {
        nudge: `this is the ${repeats}th time this call came back the same way. It will not work: change approach now (another tool, a direct URL, read_url, or ask the user).`,
      };
    }
    if (repeats >= REPEAT_LIMIT) {
      return {
        nudge: `you made the same call with the same outcome ${repeats} times in your last ${REPEAT_WINDOW} calls. Try something else, or ask the user.`,
      };
    }
    const period = cycleLength(s.recent.filter(r => !r.includes(' @ ')));
    if (period) {
      return {
        nudge: `your last ${period * 2} calls repeat a cycle of ${period} without progress. Step back and try another way.`,
      };
    }
    return {};
  }
}
