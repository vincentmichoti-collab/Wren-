// Run timing: where a run's time went, from the loop's own events. It answers the question every speed change has to
// answer first: how long the model took, how long the tools took, and how long the run waited before the model was
// called at all. Each finished run's summary is logged to the worker's console and the last few are kept in
// chrome.storage.local (`nb.runTimings`) for checks and for comparing before and after a change. Nothing leaves the
// browser.
import type { AgentEvent } from '@src/ui/protocol';
import { createStorage } from '@src/store';

export interface ToolTiming {
  tool: string;
  ms: number;
  status: string;
}

export interface RunTiming {
  runId: string;
  conversationId: string;
  at: string;
  /** From the run request to the end of the loop. */
  totalMs: number;
  /** From the run request to the loop's start: session, connectors, prompt. */
  startupMs: number;
  turns: number;
  /** Time spent in model calls, summed over turns. */
  modelMs: number;
  /** Time to the first streamed text of each turn that streamed text, averaged; null when none did. */
  firstTextMs: number | null;
  /** Wall time while at least one tool ran (parallel calls overlap, so this is not their sum). */
  toolMs: number;
  /** The rest: building requests, records, guards, waiting between steps. */
  otherMs: number;
  tools: ToolTiming[];
  /** Browser actions (calls that send input), the CDP commands they made and how many ran script in the page. */
  cdp?: { actions: number; commands: number; pageCalls: number };
  /** The provider's own token counts for the run, when it reported them. */
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** Screenshots taken in the run (each is roughly 1,000–1,800 input tokens wherever it is sent). */
  screenshots?: number;
  /** Per model that answered a turn: its turns and the tokens the provider reported for them. */
  models?: ModelTiming[];
}

export interface ModelTiming {
  model: string;
  turns: number;
  input: number;
  cacheRead: number;
  output: number;
}

export const RUN_TIMINGS_KEPT = 20;
export const runTimingsStorage = createStorage<RunTiming[]>('nb.runTimings', []);

/** Collects one run's events into a RunTiming. `now` is injectable for tests. */
export class RunTimer {
  #start: number;
  #loopStart: number | null = null;
  #turnStart: number | null = null;
  #firstText: number | null = null;
  #modelMs = 0;
  #firstTexts: number[] = [];
  #turns = 0;
  #running = new Map<string, { tool: string; at: number }>();
  #tools: ToolTiming[] = [];
  #toolSpans: Array<[number, number]> = [];
  #runId = '';
  #cdp = { actions: 0, commands: 0, pageCalls: 0 };
  #models = new Map<string, ModelTiming>();

  constructor(
    readonly conversationId: string,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.#start = now();
  }

  on(event: AgentEvent): void {
    const t = this.now();
    switch (event.type) {
      case 'agent_start':
        this.#runId = event.runId;
        this.#loopStart ??= t;
        break;
      case 'turn_start':
        this.#turns++;
        this.#turnStart = t;
        this.#firstText = null;
        break;
      case 'message_update':
        if (this.#turnStart !== null && this.#firstText === null) this.#firstText = t - this.#turnStart;
        break;
      case 'turn_end':
        if (this.#turnStart !== null) this.#modelMs += t - this.#turnStart;
        if (this.#firstText !== null) this.#firstTexts.push(this.#firstText);
        this.#turnStart = null;
        break;
      case 'message_end': {
        const entry = event.entry;
        if (entry.kind !== 'assistant' || !entry.model) break;
        const m = this.#models.get(entry.model.model) ?? {
          model: entry.model.model,
          turns: 0,
          input: 0,
          cacheRead: 0,
          output: 0,
        };
        m.turns++;
        m.input += entry.usage?.input ?? 0;
        m.cacheRead += entry.usage?.cacheRead ?? 0;
        m.output += entry.usage?.output ?? 0;
        this.#models.set(m.model, m);
        break;
      }
      case 'tool_execution_start':
        this.#running.set(event.row.toolCallId, { tool: event.row.tool, at: t });
        break;
      case 'tool_execution_end': {
        const started = this.#running.get(event.row.toolCallId);
        if (!started) break;
        this.#running.delete(event.row.toolCallId);
        this.#tools.push({ tool: started.tool, ms: Math.round(t - started.at), status: event.row.status });
        this.#toolSpans.push([started.at, t]);
        break;
      }
    }
  }

  /** Adds one browser call's CDP counts (from the layer's audit entry); `action` when the call sent input. */
  cdp(counts: { commands: number; pageCalls: number }, action: boolean): void {
    this.#cdp.commands += counts.commands;
    this.#cdp.pageCalls += counts.pageCalls;
    if (action) this.#cdp.actions++;
  }

  #tokens: RunTiming['tokens'];

  /** The run's usage as the provider reported it; never estimated. */
  tokens(usage: { input: number; output: number; cacheRead: number; cacheWrite: number } | undefined): void {
    if (usage && (usage.input || usage.output))
      this.#tokens = {
        input: usage.input,
        output: usage.output,
        cacheRead: usage.cacheRead,
        cacheWrite: usage.cacheWrite,
      };
  }

  finish(): RunTiming {
    const end = this.now();
    const totalMs = end - this.#start;
    const startupMs = (this.#loopStart ?? end) - this.#start;
    const toolMs = unionLength(this.#toolSpans);
    const round = (n: number) => Math.round(n);
    return {
      runId: this.#runId,
      conversationId: this.conversationId,
      at: new Date().toISOString(),
      totalMs: round(totalMs),
      startupMs: round(startupMs),
      turns: this.#turns,
      modelMs: round(this.#modelMs),
      firstTextMs: this.#firstTexts.length
        ? round(this.#firstTexts.reduce((a, b) => a + b, 0) / this.#firstTexts.length)
        : null,
      toolMs: round(toolMs),
      otherMs: round(Math.max(0, totalMs - startupMs - this.#modelMs - toolMs)),
      tools: this.#tools,
      ...(this.#cdp.commands ? { cdp: { ...this.#cdp } } : {}),
      ...(this.#tokens ? { tokens: this.#tokens } : {}),
      screenshots: this.#tools.filter(x => x.tool === 'screenshot').length,
      ...(this.#models.size ? { models: [...this.#models.values()] } : {}),
    };
  }
}

/** The length of the union of time spans, so overlapping parallel tool calls are counted once. */
export function unionLength(spans: Array<[number, number]>): number {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  let total = 0;
  let current: [number, number] | null = null;
  for (const [a, b] of sorted) {
    if (!current || a > current[1]) {
      if (current) total += current[1] - current[0];
      current = [a, b];
    } else current[1] = Math.max(current[1], b);
  }
  if (current) total += current[1] - current[0];
  return total;
}

/** One line for the worker's console. */
export function timingLine(t: RunTiming): string {
  const slowest = [...t.tools].sort((a, b) => b.ms - a.ms).slice(0, 3);
  return (
    `[timing] run ${t.runId}: ${t.totalMs} ms total · startup ${t.startupMs} · model ${t.modelMs} over ${t.turns} turns` +
    `${t.firstTextMs !== null ? ` (first text ${t.firstTextMs})` : ''} · tools ${t.toolMs} · other ${t.otherMs}` +
    (slowest.length ? ` · slowest ${slowest.map(s => `${s.tool} ${s.ms}`).join(', ')}` : '') +
    (t.cdp ? ` · cdp ${t.cdp.commands} (page ${t.cdp.pageCalls}) over ${t.cdp.actions} actions` : '') +
    (t.tokens
      ? ` · tokens in ${t.tokens.input} (cache read ${t.tokens.cacheRead}, write ${t.tokens.cacheWrite}) out ${t.tokens.output}` +
        ` · ${t.turns ? Math.round(t.tokens.input / t.turns) : 0} in per turn`
      : '') +
    (t.screenshots ? ` · screenshots ${t.screenshots}` : '') +
    (t.models?.length
      ? ` · by model: ${t.models
          .map(m => `${m.model} ${m.turns} turns, in ${m.input} (cache ${m.cacheRead}) out ${m.output}`)
          .join('; ')}`
      : '')
  );
}

/** Logs and keeps a finished run's timing. Failures to store are ignored: timing never breaks a run. */
export async function keepTiming(t: RunTiming): Promise<void> {
  console.info(timingLine(t));
  await runTimingsStorage.set(list => [...list, t].slice(-RUN_TIMINGS_KEPT)).catch(() => undefined);
}
