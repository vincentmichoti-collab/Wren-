// The code sandbox: a manifest sandbox page (no extension APIs, an opaque origin, `eval` allowed) inside the offscreen
// document's frame. It runs the agent's program as the body of an async function. The program's only way out is the
// `tools` object: each call is posted to the offscreen document, which asks the worker to run it through the agent's
// tool pipeline. Nothing here can reach a page, the network with the user's cookies, or storage on its own.
// The design follows DeepSeek Harness's programmatic tool calling (MIT, packages/core/tool-registry-ptc; see NOTICE).
type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

const pending = new Map<string, Pending>();
let seq = 0;

const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (
  ...args: string[]
) => (...a: unknown[]) => Promise<unknown>;

/** A value the worker can take: JSON-shaped, with a readable fallback. */
function plain(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

function describe(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

window.addEventListener('message', async event => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (message.type === 'callResult') {
    const p = pending.get(message.callId);
    if (!p) return;
    pending.delete(message.callId);
    if (message.ok) p.resolve(message.value);
    else p.reject(new Error(message.error));
    return;
  }
  if (message.type !== 'run') return;
  const runId = message.id as string;
  const logs: string[] = [];
  const call = (tool: string, args: unknown) =>
    new Promise((resolve, reject) => {
      const callId = `${runId}:${++seq}`;
      pending.set(callId, { resolve, reject });
      parent.postMessage({ type: 'call', id: runId, callId, tool, args: plain(args ?? {}) }, '*');
    });
  const tools: Record<string, (args?: unknown) => Promise<unknown>> = {};
  for (const name of message.tools as string[]) tools[name] = args => call(name, args);
  const log = (...parts: unknown[]) => void logs.push(parts.map(describe).join(' '));
  const consoleShim = { log, info: log, warn: log, error: log };
  try {
    // The program runs here, not in a web page: `document` and `window` say so instead of being this empty page.
    const notHere = (name: string) =>
      new Proxy(
        {},
        {
          get() {
            throw new Error(
              `${name} is not a web page here: run_code runs in a sandbox. Read a page with await tools.page_js({ tabId, code }).`,
            );
          },
        },
      );
    const fn = new AsyncFunction('tools', 'console', 'document', 'window', message.code as string);
    const value = await fn(tools, consoleShim, notHere('document'), notHere('window'));
    parent.postMessage({ type: 'done', id: runId, ok: true, value: plain(value), logs }, '*');
  } catch (error) {
    const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    parent.postMessage({ type: 'done', id: runId, ok: false, error: text, logs }, '*');
  }
});

parent.postMessage({ type: 'ready' }, '*');
