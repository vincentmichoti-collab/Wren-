// The tool core: one path for every tool call, and the scheduler for a reply's calls. Adapted from DeepSeek Harness
// (MIT, packages/core/tools: contracts.ts, pipeline.ts, batch.ts; see NOTICE): providers resolve a call; pre-execute
// listeners may refuse it; execution has a timeout; post-execute listeners transform the outcome in order; parallel
// calls run in a bounded pool, exclusive calls are barriers, and results keep the model's order. Wren adds one rule:
// calls on the same resource (a tab) never overlap, even when each is safe to run in parallel.
//
// The core is generic over the call and outcome types, so it knows nothing about the agent loop, the layer or Chrome.

/** A tool call as the model asked for it. */
export interface CallLike {
  toolCallId: string;
  toolName: string;
  input?: unknown;
}

export type ExecutionMode = 'parallel' | 'exclusive';

/** A plugin's share of the tools: the calls it answers and how they are scheduled and run. */
export interface ToolProvider<C extends CallLike, O> {
  name: string;
  handles(toolName: string): boolean;
  /** Parallel calls may overlap; exclusive ones run alone, in order. Default exclusive. */
  mode?(call: C): ExecutionMode;
  /** What the call works on ("tab:12"); calls on one resource never overlap. */
  resource?(call: C): string | undefined;
  /** A deadline for the call; it is aborted after it. */
  timeoutMs?(call: C): number | undefined;
  execute(call: C, signal: AbortSignal): Promise<O>;
}

/** A pre-execute listener's verdict: go on, or answer the call without running it. */
export type PreDecision<O> = { kind: 'allow' } | { kind: 'deny'; outcome: O };

export type PreListener<C, O> = (call: C) => Promise<PreDecision<O> | void> | PreDecision<O> | void;
export type PostListener<C, O> = (call: C, outcome: O) => Promise<O> | O;

export interface PipelineOptions<C extends CallLike, O> {
  /** The outcome for a call no provider answers. */
  unknown(call: C): O;
  /** The outcome for a call that threw or timed out. */
  failed(call: C, error: unknown, timedOut: boolean): O;
  /** The outcome with its duration set. */
  timed(outcome: O, ms: number): O;
}

/** The one path every call takes: pre-execute → execute (deadline) → post-execute. */
export class ToolPipeline<C extends CallLike, O> {
  readonly #providers: ToolProvider<C, O>[] = [];
  readonly #pre: Array<{ name: string; fn: PreListener<C, O> }> = [];
  readonly #post: Array<{ name: string; fn: PostListener<C, O> }> = [];

  constructor(readonly options: PipelineOptions<C, O>) {}

  /** Adds a plugin's tools. Earlier providers win for a name both answer; `first` puts it before the others. */
  provide(provider: ToolProvider<C, O>, options: { first?: boolean } = {}): () => void {
    if (options.first) this.#providers.unshift(provider);
    else this.#providers.push(provider);
    return () => this.#remove(this.#providers, provider);
  }

  /** Adds a listener before every call, run in the order added. */
  before(name: string, fn: PreListener<C, O>): () => void {
    const entry = { name, fn };
    this.#pre.push(entry);
    return () => this.#remove(this.#pre, entry);
  }

  /** Adds a listener after every call, run in the order added; each gets the outcome the last one returned. */
  after(name: string, fn: PostListener<C, O>): () => void {
    const entry = { name, fn };
    this.#post.push(entry);
    return () => this.#remove(this.#post, entry);
  }

  provider(call: C): ToolProvider<C, O> | undefined {
    return this.#providers.find(p => p.handles(call.toolName));
  }

  mode(call: C): ExecutionMode {
    return this.provider(call)?.mode?.(call) ?? 'exclusive';
  }

  resource(call: C): string | undefined {
    return this.provider(call)?.resource?.(call);
  }

  /** Runs one call through every stage. `started`: a run of the call that began early (a read while streaming). */
  async run(call: C, signal: AbortSignal, started?: Promise<O>): Promise<O> {
    for (const { fn } of this.#pre) {
      const decision = await fn(call);
      if (decision?.kind === 'deny') return this.#finish(call, decision.outcome);
    }
    const t0 = Date.now();
    let outcome: O;
    if (started) {
      outcome = await started;
    } else {
      const provider = this.provider(call);
      if (!provider) return this.#finish(call, this.options.unknown(call));
      const timeout = provider.timeoutMs?.(call);
      const deadline = timeout ? AbortSignal.timeout(timeout) : undefined;
      const callSignal = deadline ? AbortSignal.any([signal, deadline]) : signal;
      try {
        outcome = await provider.execute(call, callSignal);
      } catch (error) {
        outcome = this.options.failed(call, error, !!deadline?.aborted);
      }
    }
    return this.#finish(call, this.options.timed(outcome, Date.now() - t0));
  }

  async #finish(call: C, given: O): Promise<O> {
    let outcome = given;
    for (const { fn } of this.#post) outcome = await fn(call, outcome);
    return outcome;
  }

  #remove<T>(list: T[], item: T) {
    const i = list.indexOf(item);
    if (i >= 0) list.splice(i, 1);
  }
}

export const DEFAULT_MAX_PARALLEL = 10;

export interface BatchOptions<C extends CallLike, O> {
  signal: AbortSignal;
  maxParallel?: number;
  /** Runs one call (normally `pipeline.run`). */
  run(call: C): Promise<O>;
  /** Stores and shows an outcome; called in model order. */
  record(outcome: O): Promise<void>;
  /** The outcome for a call that is not run, with the reason. */
  skip(call: C, reason: string): O;
  /** Why an exclusive call may not run now (its target is gone), or null. */
  blocked?(call: C): string | null;
  /** After an exclusive call: why the rest of the batch stops (the page changed, the user wrote), or null. */
  stopAfter?(call: C, outcome: O, more: boolean): string | null | Promise<string | null>;
  /** The outcome ends the reply (`done`). */
  ends?(outcome: O): boolean;
  /** The reason given to calls skipped because the user stopped the run. */
  abortedReason: string;
}

/**
 * Runs a reply's calls. Consecutive parallel calls form a pool of at most `maxParallel`, in which calls on one
 * resource queue behind each other; an exclusive call waits for the pool to drain and runs alone. Every call gets an
 * outcome, recorded in model order.
 */
export async function runBatch<C extends CallLike, O>(
  calls: C[],
  pipeline: Pick<ToolPipeline<C, O>, 'mode' | 'resource'>,
  options: BatchOptions<C, O>,
): Promise<O[]> {
  const outcomes: O[] = [];
  const skipFrom = async (from: number, reason: string) => {
    for (const call of calls.slice(from)) {
      const o = options.skip(call, reason);
      outcomes.push(o);
      await options.record(o);
    }
  };
  let i = 0;
  while (i < calls.length) {
    if (options.signal.aborted) {
      await skipFrom(i, options.abortedReason);
      return outcomes;
    }
    const call = calls[i];
    if (pipeline.mode(call) === 'parallel') {
      let j = i;
      while (j < calls.length && pipeline.mode(calls[j]) === 'parallel') j++;
      const group = calls.slice(i, j);
      const running = pool(group, c => pipeline.resource(c), options.run, options.maxParallel ?? DEFAULT_MAX_PARALLEL);
      // Record in model order as soon as each earlier call has settled.
      for (const p of running) {
        const o = await p;
        outcomes.push(o);
        await options.record(o);
      }
      i = j;
      continue;
    }
    const reason = options.blocked?.(call);
    if (reason) {
      await skipFrom(i, reason);
      return outcomes;
    }
    const o = await options.run(call);
    outcomes.push(o);
    await options.record(o);
    i++;
    if (options.ends?.(o)) break;
    const stop = await options.stopAfter?.(call, o, i < calls.length);
    if (stop && i < calls.length) {
      await skipFrom(i, stop);
      return outcomes;
    }
  }
  return outcomes;
}

/** Starts calls with at most `limit` running; calls on one resource run one after another, in order. */
function pool<C, O>(
  calls: C[],
  resource: (c: C) => string | undefined,
  run: (c: C) => Promise<O>,
  limit: number,
): Promise<O>[] {
  let active = 0;
  const waiting: Array<() => void> = [];
  const slot = async () => {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve));
    active++;
  };
  const release = () => {
    active--;
    waiting.shift()?.();
  };
  const tails = new Map<string, Promise<unknown>>();
  return calls.map(call => {
    const key = resource(call);
    const before = key ? (tails.get(key) ?? Promise.resolve()) : Promise.resolve();
    const result = before.then(async () => {
      await slot();
      try {
        return await run(call);
      } finally {
        release();
      }
    });
    if (key)
      tails.set(
        key,
        result.catch(() => undefined),
      );
    return result;
  });
}
