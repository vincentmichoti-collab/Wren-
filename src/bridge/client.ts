// The extension's end of the bridge: a native-messaging port to the bridge host (companion/bridge-host.mjs). While the
// port is open, Chrome keeps the service worker running. The host sends requests (tools/list, tools/call); each is
// answered with Wren's own tools and approvals, never with anything the host could decide itself.
import { allTools, CORE_TOOLS } from '@src/agent/tools';
import { BRIDGE_HOST, bridgeStorage } from './store';

/** The tools Claude Code may use: the browser tools of the agent, without those that need a person in the chat or
 *  return files a client cannot take. Screenshots go with their picture, so x/y targets work from Claude Code. */
const NOT_OFFERED = new Set(['ask_user', 'upload', 'done', 'read_attachment', 'save_file', 'read_url', 'show_plan']);

export interface BridgeTool {
  name: string;
  description: string;
  inputSchema: unknown;
}

/** Page tools beside the core set that only the bridge's clients can need. */
const BRIDGE_EXTRAS = new Set(['handle_dialog']);

/**
 * One way to do each thing, the same for every client: the page tools Wren's own models get (look, point, key and
 * the rest of the core set), not the older ones that do the same work. And `batch`, so what a client already knows it
 * will do goes out in one call.
 */
export function bridgeTools(): BridgeTool[] {
  return [
    ...allTools()
      .filter(
        t => t.source === 'layer' && !NOT_OFFERED.has(t.name) && (CORE_TOOLS.has(t.name) || BRIDGE_EXTRAS.has(t.name)),
      )
      .map(t => ({ name: t.name, description: t.description, inputSchema: t.parameters })),
    BATCH_TOOL,
    REPORT_TOOL,
  ];
}

export const REPORT_TOOL: BridgeTool = {
  name: 'report_problem',
  description:
    "Report a problem with Wren itself (not with the site): a tool result that was wrong or misleading, something that failed for no reason you could see, a step that was much slower than it should be. It is kept with Wren's own list of problems, which the next fix starts from. One short title, the evidence in a sentence.",
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', maxLength: 160 },
      evidence: { type: 'string', maxLength: 300 },
    },
    required: ['title'],
  },
};

export const BATCH_TOOL: BridgeTool = {
  name: 'batch',
  description:
    'Several page tools in one call, in order: e.g. point, point, then look with wait to see the reply. Stops at the first step that fails. Each step returns its usual result.',
  inputSchema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        maxItems: 20,
        items: {
          type: 'object',
          properties: { tool: { type: 'string' }, args: { type: 'object' } },
          required: ['tool'],
        },
      },
    },
    required: ['steps'],
  },
};

export function isBridgeTool(name: string): boolean {
  return bridgeTools().some(t => t.name === name);
}

export type BridgeHandler = (method: string, params: Record<string, unknown>) => Promise<unknown>;

let port: chrome.runtime.Port | null = null;
/** When the last attempt failed: the error it writes to the settings would otherwise start the next attempt at once. */
let failedAt = 0;
const RETRY_MS = 10_000;

/** Lets the next connectBridge try at once (the permission was just granted, or the switch turned on). */
export function retryBridgeNow(): void {
  failedAt = 0;
}

function failed(error: string | undefined): void {
  failedAt = Date.now();
  void bridgeStorage.set(s => ({ ...s, error }));
}

/** Opens the port to the host and answers its requests with `handle`. Records a failure to connect in the settings. */
export function connectBridge(handle: BridgeHandler): void {
  if (port || Date.now() - failedAt < RETRY_MS) return;
  // The permission is optional and asked for by the switch; an install from before that has the switch on without it.
  if (typeof chrome.runtime.connectNative !== 'function') {
    failed('Wren does not have the permission to start the bridge yet. Turn Claude Code access off and on again.');
    return;
  }
  let opened: chrome.runtime.Port;
  try {
    opened = chrome.runtime.connectNative(BRIDGE_HOST);
  } catch (error) {
    failed(String((error as Error)?.message ?? error));
    return;
  }
  port = opened;
  opened.onMessage.addListener(
    (message: { type?: string; id?: number; method?: string; params?: Record<string, unknown> }) => {
      if (message?.type === 'claude-event' || message?.type === 'claude-end') {
        const listener = message.id === undefined ? undefined : claudeRuns.get(message.id);
        if (listener) {
          if (message.type === 'claude-end') claudeRuns.delete(message.id!);
          listener(message as ClaudeMessage);
        }
        return;
      }
      if (message?.type !== 'request' || message.id === undefined || !message.method) return;
      const id = message.id;
      void handle(message.method, message.params ?? {}).then(
        result => opened.postMessage({ type: 'response', id, result }),
        error =>
          opened.postMessage({
            type: 'response',
            id,
            error: { code: -32000, message: String((error as Error)?.message ?? error) },
          }),
      );
    },
  );
  opened.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message;
    if (port === opened) port = null;
    // Runs of Claude Code end with the host that ran them.
    for (const [id, listener] of claudeRuns) {
      claudeRuns.delete(id);
      listener({ type: 'claude-end', id, code: -1, error: 'The companion program stopped.' });
    }
    // Chrome says "not found" when the host is not installed: Settings tells the user to run the installer.
    if (reason) failed(reason);
    else void bridgeStorage.set(s => ({ ...s, error: undefined }));
    console.warn('[bridge] disconnected', reason ?? '');
  });
  void bridgeStorage.set(s => ({ ...s, error: undefined }));
  console.info('[bridge] connected to the host');
}

export function disconnectBridge(): void {
  port?.disconnect();
  port = null;
}

export function bridgeConnected(): boolean {
  return port !== null;
}

/** What the host sends about a run of Claude Code: each line it writes, then its end. */
export type ClaudeMessage =
  | { type: 'claude-event'; id: number; event: Record<string, unknown> }
  | { type: 'claude-end'; id: number; code: number; error?: string };

const claudeRuns = new Map<number, (message: ClaudeMessage) => void>();
let nextClaudeRun = 1;

/**
 * Runs a task with the user's own Claude Code through the companion host. Returns a stop function. `onMessage` gets
 * every event and, last, the end. Throws when the bridge is not connected.
 */
export function runClaudeCode(
  task: { prompt: string; sessionId?: string; kind?: 'brain' | 'helper' },
  onMessage: (message: ClaudeMessage) => void,
): () => void {
  const open = port;
  if (!open) throw new Error('not connected');
  const id = nextClaudeRun++;
  claudeRuns.set(id, onMessage);
  open.postMessage({
    type: 'claude-run',
    id,
    prompt: task.prompt,
    ...(task.sessionId ? { sessionId: task.sessionId } : {}),
    ...(task.kind ? { kind: task.kind } : {}),
  });
  return () => {
    if (!claudeRuns.has(id)) return;
    port?.postMessage({ type: 'claude-stop', id });
  };
}

/**
 * One request to the user's claude.ai connectors (Gmail, Drive, Calendar, Docs, Sheets, Slides) through the companion's
 * connector helper: Claude Code with only those connectors, on a fast model. Answers with the helper's final text.
 */
export function askClaudeConnectors(
  request: string,
  signal?: AbortSignal,
): Promise<{ text: string; isError: boolean }> {
  return new Promise(resolve => {
    let done = false;
    const finish = (r: { text: string; isError: boolean }) => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(r);
    };
    let stop: () => void = () => undefined;
    const onAbort = () => {
      stop();
      finish({ text: 'stopped.', isError: true });
    };
    signal?.addEventListener('abort', onAbort);
    try {
      stop = runClaudeCode({ prompt: request, kind: 'helper' }, message => {
        if (message.type === 'claude-event') {
          const e = message.event;
          if (e.type === 'result')
            finish({ text: String(e.result ?? '').trim() || '(no answer)', isError: e.is_error === true });
        } else finish({ text: `error: ${message.error || 'the connector helper stopped.'}`, isError: true });
      });
    } catch {
      finish({ text: 'error: the companion program is not connected.', isError: true });
    }
  });
}
