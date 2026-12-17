// The write watch around one action: while the action's input runs, the tab's guard holds outgoing writes, and this
// decides each held one with the same rules as the confirmation gate (gate.ts). A payment is the user's step under a
// handover session; a send or a deletion goes to the host's write policy (Ask, Auto, site rules) or, without one, to
// the session's confirmation policy. A request the gate already judged and allowed for the same category goes on.
import { LayerError } from '../../protocol/errors';
import type { UserStepDetails } from '../../protocol/results';
import type { ToolContext, ToolOutcome } from '../controller';
import type { ConfirmAnswer, ConfirmRequest } from '../ports';
import type { HeldWrite } from '../navigation-guard';
import type { GateResult } from './gate';
import type { RequestJudgement } from './request-classify';
import { siteOf } from '../site';

let nextPrompt = 1;

export interface WriteWatchHandle {
  /** Ends the watch; returns lines for the receipt, and throws USER_STEP when a payment was stopped as the user's. */
  finish(): Promise<string[]>;
}

/** Asks the user about one held request, as the gate asks about an action. */
async function ask(
  ctx: ToolContext,
  judgement: RequestJudgement,
  site: string,
  origin: string,
  target: string,
  canRemember: boolean,
): Promise<boolean> {
  const prompt = ctx.controller.host.prompt;
  if (!prompt) return false;
  let destinationHost = '';
  try {
    destinationHost = siteOf(`https://${judgement.summary.split(' ')[1]}`);
  } catch {
    // keep none
  }
  const request: ConfirmRequest = {
    id: `w${nextPrompt++}`,
    tabId: ctx.tab().tabId,
    category: judgement.category,
    action: 'send request',
    target: `${judgement.summary} (after a click on ${target})`,
    origin,
    site,
    ...(destinationHost && destinationHost !== site ? { destinationHost } : {}),
    reason: `the page sent a request after the click, and ${judgement.reason}`,
    canRemember,
  };
  const tab = ctx.tab();
  const modal = { kind: 'confirmation' as const, detail: `${request.category}: ${request.target}` };
  tab.pending.push(modal);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  ctx.signal?.addEventListener('abort', onAbort);
  const timeoutMs = ctx.session.config.confirmTimeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = performance.now();
  ctx.controller.audit({
    at: new Date().toISOString(),
    sessionId: ctx.session.id,
    tool: '(request confirmation)',
    args: request,
    ok: true,
    tabId: request.tabId,
    ms: 0,
  });
  let answer: ConfirmAnswer | 'timeout' | 'cancelled';
  try {
    answer = await Promise.race([
      prompt.confirm(request, controller.signal),
      new Promise<'timeout'>(resolve => {
        if (Number.isFinite(timeoutMs)) timer = setTimeout(() => resolve('timeout'), timeoutMs);
      }),
      new Promise<'cancelled'>(resolve => controller.signal.addEventListener('abort', () => resolve('cancelled'))),
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    ctx.signal?.removeEventListener('abort', onAbort);
    tab.pending = tab.pending.filter(m => m !== modal);
  }
  ctx.controller.audit({
    at: new Date().toISOString(),
    sessionId: ctx.session.id,
    tool: '(request confirmation answer)',
    args: { id: request.id, category: request.category, answer },
    ok: answer === 'approve' || answer === 'approve-remember',
    tabId: request.tabId,
    ms: Math.round(performance.now() - start),
  });
  return answer === 'approve' || answer === 'approve-remember';
}

/**
 * Starts watching writes for an action whose input is about to be dispatched, or returns null when nothing would be
 * asked anyway (a session that confirms nothing) or the tab has no guard.
 */
export async function watchWrites(
  ctx: ToolContext,
  gate: GateResult,
  target: string,
): Promise<WriteWatchHandle | null> {
  const session = ctx.session;
  if (!session.decideWrite && session.confirmPolicy === 'never' && !session.handover) return null;
  const guard = ctx.tab().guard;
  if (!guard) return null;
  const tabUrl = (await ctx.controller.host.tabs.get(ctx.tab().tabId))?.url ?? '';
  const site = siteOf(tabUrl);
  let origin = tabUrl;
  try {
    origin = new URL(tabUrl).origin;
  } catch {
    // keep the raw URL
  }
  let userStep: RequestJudgement | null = null;

  const decide = async (judgement: RequestJudgement): Promise<'continue' | 'fail'> => {
    // The gate already judged this action as the same kind of write, and it was allowed: no second question.
    if (gate.category === judgement.category && (gate.confirmedByUser || gate.allowedBy)) return 'continue';
    if (judgement.category === 'pay') {
      if (session.handover) {
        userStep = judgement;
        return 'fail';
      }
      if (session.confirmPolicy === 'never') return 'continue';
      return (await ask(ctx, judgement, site, origin, target, false)) ? 'continue' : 'fail';
    }
    let canRemember = false;
    if (session.decideWrite) {
      const decision = await session.decideWrite({ category: judgement.category, site, tabId: ctx.tab().tabId });
      if (decision.decision === 'run') return 'continue';
      canRemember = decision.canRemember;
    } else if (session.confirmPolicy === 'never') {
      return 'continue';
    }
    return (await ask(ctx, judgement, site, origin, target, canRemember)) ? 'continue' : 'fail';
  };

  if (!(await guard.armWrites(decide))) return null;
  return {
    async finish() {
      const held: HeldWrite[] = await guard.disarmWrites();
      const lines = held.map(
        h =>
          `write watch: ${h.judgement.summary} (${h.judgement.category}) was ${
            h.outcome === 'sent' ? 'held, then sent' : 'stopped before it was sent'
          }.`,
      );
      if (userStep) {
        const step: RequestJudgement = userStep;
        throw new LayerError(
          'USER_STEP',
          `After the click on ${target}, the page tried to send ${step.summary}, and ${step.reason}. A payment is the user's step: the request was stopped before it was sent.`,
          { delivered: true, details: { reason: 'pay', target, site } satisfies UserStepDetails },
        );
      }
      return lines;
    },
  };
}

/**
 * Runs an action's dispatch inside a write watch, when `enabled`: the watch is armed after the gate and before the
 * input, and the held requests are reported in the outcome's lines. Used by click, by keys that may submit or activate
 * (Enter, Space) and by set on toggles and with submit.
 *
 * `run` gets `settled`: called once the input has settled, it ends the watch there, so the snapshot that follows does
 * not run with the page's requests paused behind the debugger. If `run` never calls it, the watch ends when it returns.
 */
export async function watched(
  ctx: ToolContext,
  gate: GateResult,
  description: string,
  enabled: boolean,
  run: (settled: () => Promise<void>) => Promise<ToolOutcome>,
): Promise<ToolOutcome> {
  const watch = enabled ? await watchWrites(ctx, gate, description) : null;
  let held: string[] = [];
  let ended = !watch;
  const settled = async () => {
    if (ended) return;
    ended = true;
    held = await watch!.finish();
  };
  let outcome: ToolOutcome;
  try {
    outcome = await run(settled);
  } finally {
    if (!ended) {
      ended = true;
      held = await watch!.finish();
    }
  }
  return held.length ? { ...outcome, lines: [...(outcome.lines ?? []), ...held] } : outcome;
}

/** Whether keys may submit a form or activate a control, so their dispatch is watched. */
export function keysMayWrite(keys: string): boolean {
  return /(?:^|\+)(?:Enter|NumpadEnter|Space| )$/i.test(keys) || keys.includes('\n') || keys.includes('\r');
}
