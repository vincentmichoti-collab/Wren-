// Code mode: `run_code` runs a program the agent writes, with the run's tools as an async SDK (`await tools.fetch({...})`).
// Adapted from DeepSeek Harness's programmatic tool calling (MIT, packages/core/tool-registry-ptc; see NOTICE).
//
// The program runs in a manifest sandbox page inside the offscreen document (entrypoints/sandbox), which has no
// extension APIs. Every tool call it makes comes back to the worker and runs through the agent's tool pipeline, exactly
// as a call from the model would: allowlist and policy, log, deadline, the stages after a call. Only what the program
// returns or logs goes to the model, and that passes the pipeline's result cap like any other result.
import type { AgentTool } from '@src/agent/tools';
import type { ToolProvider } from '@src/agent/tool-core';
import type { ToolCallRequest } from '@src/llm';
import { ensureOffscreen, holdOffscreen, releaseOffscreen } from './offscreen-doc';

/** Tool calls one program may make. */
export const MAX_SUB_CALLS = 15;
/** Wall-clock budget of one program. */
export const CODE_TIMEOUT_MS = 45_000;
/** Tools a program cannot call: they end or steer the run itself. */
const NOT_IN_SDK = new Set(['run_code', 'done', 'ask_user', 'show_plan']);

export const RUN_CODE_TOOL: AgentTool = {
  name: 'run_code',
  source: 'agent',
  group: 'working',
  description:
    'Runs JavaScript in a sandbox (no page: read pages through tools.page_js): the body of an async function with `tools` (every other tool of this run, as `await tools.<name>(args)`) and `console.log`. A tool call returns its data, not a Response (fetch: the body already parsed, an object for JSON, so no .json() or JSON.parse; page_js: the value; search: the results; page tools: their result) and throws on an error. Only what you `return` or log comes back. At most 15 tool calls and 45 s per program; independent calls can run together with Promise.all. A whole plan fits in one program, with its own fallbacks (if, try/catch): the steps run without waiting for another turn.',
  parameters: {
    type: 'object',
    properties: { code: { type: 'string' } },
    required: ['code'],
    additionalProperties: false,
  },
};

/** What a program's tool call runs: the pipeline, from the agent loop. */
export type SubCall = (
  call: ToolCallRequest,
  signal: AbortSignal,
) => Promise<{ text: string; isError: boolean; data?: unknown }>;

interface ActiveRun {
  parent: string;
  calls: number;
  signal: AbortSignal;
  subCall: SubCall;
  allowed: Set<string>;
}

const active = new Map<string, ActiveRun>();
let listening = false;

/** The worker's side of a program's tool calls: one listener for all runs. */
function listen(): void {
  if (listening) return;
  listening = true;
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.target !== 'code-call') return;
    const run = active.get(message.runId as string);
    if (!run) {
      reply({ ok: false, error: 'the program has ended' });
      return;
    }
    const tool = String(message.tool);
    if (!run.allowed.has(tool)) {
      reply({ ok: false, error: `${tool} is not a tool of this run` });
      return;
    }
    if (++run.calls > MAX_SUB_CALLS) {
      reply({ ok: false, error: `a program may make at most ${MAX_SUB_CALLS} tool calls` });
      return;
    }
    const call: ToolCallRequest = {
      toolCallId: `${run.parent}:code:${run.calls}`,
      toolName: tool,
      input: (message.args ?? {}) as Record<string, unknown>,
    };
    run
      .subCall(call, run.signal)
      .then(r =>
        reply(
          r.isError
            ? { ok: false, error: r.text.slice(0, 2_000) }
            : { ok: true, value: r.data !== undefined ? r.data : r.text },
        ),
      )
      .catch((error: unknown) => reply({ ok: false, error: String(error) }));
    return true;
  });
}

function show(value: unknown): string {
  if (value === null || value === undefined) return '(no value returned)';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 1);
}

/** The code-mode plugin. `tools`: the names of the run's tools; `subCall`: the pipeline. */
export function codeProvider(
  tools: readonly string[],
  subCall: SubCall,
): ToolProvider<ToolCallRequest, { text: string; isError: boolean }> {
  listen();
  const sdk = tools.filter(t => !NOT_IN_SDK.has(t));
  return {
    name: 'code',
    handles: name => name === 'run_code',
    // A program may act on pages: it runs alone.
    mode: () => 'exclusive',
    timeoutMs: () => CODE_TIMEOUT_MS + 5_000,
    async execute(call, signal) {
      const code = String(((call.input ?? {}) as Record<string, unknown>).code ?? '');
      if (!code.trim()) return { text: 'error INVALID_ARGUMENT\nGive the program in `code`.', isError: true };
      const id = `${call.toolCallId}-${Date.now()}`;
      const runSignal = AbortSignal.any([signal, AbortSignal.timeout(CODE_TIMEOUT_MS)]);
      active.set(id, { parent: call.toolCallId, calls: 0, signal: runSignal, subCall, allowed: new Set(sdk) });
      holdOffscreen('code');
      const started = Date.now();
      try {
        await ensureOffscreen();
        const stopped = new Promise<{ ok: false; error: string; logs: string[] }>(resolve =>
          runSignal.addEventListener('abort', () =>
            resolve({
              ok: false,
              error: signal.aborted ? 'stopped by the user' : `the program ran past ${CODE_TIMEOUT_MS / 1000} s`,
              logs: [],
            }),
          ),
        );
        const result = (await Promise.race([
          chrome.runtime.sendMessage({ target: 'code', type: 'run', id, code, tools: sdk }),
          stopped,
        ])) as { ok: boolean; value?: unknown; error?: string; logs?: string[] };
        // A program that did not finish is ended by replacing its frame.
        if (runSignal.aborted) await chrome.runtime.sendMessage({ target: 'code', type: 'reset' }).catch(() => null);
        const calls = active.get(id)?.calls ?? 0;
        const head = `run_code · ${calls} tool call${calls === 1 ? '' : 's'} · ${((Date.now() - started) / 1000).toFixed(1)} s`;
        const logs = result?.logs?.length ? [`console:\n${result.logs.join('\n')}`] : [];
        if (!result?.ok)
          return { text: [head, `error: ${result?.error ?? 'no answer'}`, ...logs].join('\n'), isError: true };
        return { text: [head, ...logs, `returned:\n${show(result.value)}`].join('\n'), isError: false };
      } finally {
        active.delete(id);
        await releaseOffscreen('code');
      }
    },
  };
}
