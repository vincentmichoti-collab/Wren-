// Connectors at run time: an MCP client per connector, kept open between runs and closed when idle. Remote servers are
// reached over Streamable HTTP or the older SSE transport, whichever answers (the one that worked is tried first next
// time), with OAuth through Chrome's sign-in window on either (oauth.ts); local servers run through the companion app
// (native messaging), which starts the command and relays its stdio.
//
// A pooled client that fails is dropped, and a call is sent again on a new connection once when it cannot have reached
// the server (or the tool only reads). Tool lists are kept on the connector and read again in the background when the
// server's `ttlMs` (MCP 2026-07-28) or our default runs out, so a run never waits for a connector (run.ts).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { auth as sdkAuth, UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { ModernClient, ModernRpcError, MODERN_VERSION } from './modern';
import type { FetchLike, Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { BRAND } from '@src/ui/brand';
import { getSecrets, saveTools, setSecrets, setStatus, statusStorage } from './store';
import type { Connector, ConnectorSecrets, ConnectorState, ConnectorTool } from './types';
import { NeedsAuth, StoredOAuth, pendingCode, refreshOnce, revokeTokens } from './oauth';
import type { IdentityPort } from './oauth';

export { NeedsAuth };

export const NATIVE_HOST = 'com.nanobrowser.connectors';
const CLIENT_INFO = { name: 'wren', version: '0.3.0' };
const CONNECT_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 120_000;
const IDLE_MS = 5 * 60 * 1000;
/** How long a tool list stays fresh when the server does not say. */
export const DEFAULT_LIST_TTL_MS = 5 * 60 * 1000;
const LIST_TTL_MAX_MS = 24 * 60 * 60 * 1000;

/** Test seams: the sign-in window and fetch. */
export const mcpPorts: { identity?: IdentityPort; fetch?: FetchLike } = {};

/**
 * Tool results are passed to the model as they are, so their output schemas are not checked here. The SDK's default
 * checker compiles schemas with `new Function`, which an extension page may not run.
 */
const noValidation = {
  getValidator: () => (input: unknown) => ({ valid: true as const, data: input as never, errorMessage: undefined }),
};

/** A local server through the companion app: one native port per process; JSON-RPC messages in both directions. */
class NativeTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  #port: chrome.runtime.Port | null = null;
  #chunks: string[] = [];

  constructor(
    readonly command: string,
    readonly args: string[],
    readonly env: Record<string, string>,
  ) {}

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      let started = false;
      const port = chrome.runtime.connectNative(NATIVE_HOST);
      this.#port = port;
      port.onMessage.addListener(
        (msg: { type: string; data?: unknown; message?: string; part?: string; last?: boolean }) => {
          if (msg.type === 'spawned') {
            started = true;
            resolve();
          } else if (msg.type === 'message') {
            this.onmessage?.(msg.data as JSONRPCMessage);
          } else if (msg.type === 'chunk') {
            // A message over the 1 MB native-messaging limit arrives in parts.
            this.#chunks.push(msg.part ?? '');
            if (msg.last) {
              const text = this.#chunks.join('');
              this.#chunks = [];
              try {
                this.onmessage?.(JSON.parse(text) as JSONRPCMessage);
              } catch (e) {
                this.onerror?.(e as Error);
              }
            }
          } else if (msg.type === 'error' || msg.type === 'exit') {
            const error = new Error(msg.message || 'The local server stopped.');
            if (!started) reject(error);
            else this.onerror?.(error);
          }
        },
      );
      port.onDisconnect.addListener(() => {
        const reason = chrome.runtime.lastError?.message;
        if (!started)
          reject(
            new Error(
              reason?.includes('not found')
                ? 'The companion app is not installed. Settings → Customize → Connectors explains how to install it.'
                : (reason ?? 'The companion app closed.'),
            ),
          );
        this.#port = null;
        this.onclose?.();
      });
      port.postMessage({ type: 'spawn', command: this.command, args: this.args, env: this.env });
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.#port) throw new Error('The local server is not running.');
    this.#port.postMessage({ type: 'send', data: message });
  }

  async close(): Promise<void> {
    try {
      this.#port?.postMessage({ type: 'kill' });
      this.#port?.disconnect();
    } catch {
      // Already gone.
    }
    this.#port = null;
    this.onclose?.();
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000}s.`)), ms);
    promise.then(
      v => (clearTimeout(timer), resolve(v)),
      e => (clearTimeout(timer), reject(e)),
    );
  });
}

/**
 * Like withTimeout, but the clock stops while the sign-in window is open, so a user taking their time to choose an
 * account is not cut off (which threw the sign-in away and made the next Connect ask again), and restarts after it.
 */
export function connectWithin<T>(
  promise: Promise<T>,
  ms: number,
  what: string,
  auth: { authorizing: boolean; onAuthorizing?: () => void },
): Promise<T> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      if (!auth.authorizing) timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000}s.`)), ms);
    };
    auth.onAuthorizing = arm;
    arm();
    promise.then(
      v => (clearTimeout(timer), resolve(v)),
      e => (clearTimeout(timer), reject(e)),
    );
  });
}

/**
 * Adds the routing headers of MCP 2026-07-28 (`Mcp-Method`, and `Mcp-Name` for a tool, prompt or resource) to each
 * JSON-RPC POST. Servers of earlier revisions ignore them.
 */
export function withRoutingHeaders(base: FetchLike): FetchLike {
  return (input, init) => {
    if (init?.method !== 'POST' || typeof init.body !== 'string') return base(input, init);
    let message: { method?: unknown; params?: { name?: unknown; uri?: unknown } } | null = null;
    try {
      message = JSON.parse(init.body);
    } catch {
      return base(input, init);
    }
    if (!message || typeof message.method !== 'string') return base(input, init);
    const headers = new Headers(init.headers);
    headers.set('Mcp-Method', message.method);
    const name = message.params?.name ?? message.params?.uri;
    // Header values are ASCII: a name with other characters is left to the body.
    if (typeof name === 'string' && /^[\x20-\x7e]{1,256}$/.test(name)) headers.set('Mcp-Name', name);
    return base(input, { ...init, headers });
  };
}

type Via = 'http' | 'sse';

/** The remote transports to try, in order: the one that worked last first. */
export function transportOrder(configured: 'http' | 'sse', remembered?: Via): Via[] {
  if (configured === 'sse') return ['sse'];
  return remembered === 'sse' ? ['sse', 'http'] : ['http', 'sse'];
}

/** A server that does not speak this transport (404 or 405), so the other one is tried. */
function wrongTransport(error: unknown): boolean {
  if (error instanceof StreamableHTTPError) return error.code === 404 || error.code === 405;
  return /\b(404|405)\b/.test(String((error as Error)?.message ?? error));
}

function isAuthError(error: unknown): boolean {
  return error instanceof UnauthorizedError || error instanceof NeedsAuth;
}

/** The state an error leaves a connector in. */
export function stateOf(error: unknown): ConnectorState {
  if (error instanceof NeedsAuth || error instanceof UnauthorizedError) return 'needs-auth';
  const text = String((error as Error)?.message ?? error);
  if (
    error instanceof TypeError ||
    (error instanceof McpError && error.code === ErrorCode.RequestTimeout) ||
    /took longer than|timed? ?out|fetch failed|failed to fetch|network|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|companion app is not installed|companion app closed/i.test(
      text,
    )
  )
    return 'unreachable';
  return 'error';
}

function remoteTransport(c: Connector, secrets: ConnectorSecrets, auth: StoredOAuth, via: Via): Transport {
  if (c.config.transport === 'stdio') throw new Error('not a remote connector');
  const url = new URL(c.config.url);
  const requestInit = { headers: secrets.headers ?? {} };
  const fetchFn = withRoutingHeaders(refreshOnce(c.id, mcpPorts.fetch));
  return via === 'sse'
    ? new SSEClientTransport(url, { authProvider: auth, requestInit, fetch: fetchFn })
    : new StreamableHTTPClientTransport(url, { authProvider: auth, requestInit, fetch: fetchFn });
}

/** A tool as the server lists it (the fields Wren reads). */
type ToolShape = Parameters<typeof toTool>[0];

/** What the connector code uses of a client: the SDK's Client for earlier servers, ModernClient for 2026-07-28 ones. */
export type ConnectorClient = {
  listTools(params?: { cursor?: string }): Promise<{ tools: ToolShape[]; nextCursor?: string; ttlMs?: number }>;
  callTool(
    params: { name: string; arguments?: Record<string, unknown> },
    schema?: unknown,
    options?: { signal?: AbortSignal; timeout?: number; resetTimeoutOnProgress?: boolean },
  ): Promise<unknown>;
  close(): Promise<void>;
  onclose?: (() => void) | undefined;
};

/**
 * A server of MCP 2026-07-28 answers `server/discover` (MUST, per the spec). An earlier server does not, and answers
 * with an error or a non-JSON reply, so this returns null and the SDK path is used. Sign-in is the same OAuth as the
 * SDK path; a sign-in that finishes here is redeemed by the SDK's own auth function.
 */
async function tryModern(
  c: Connector,
  secrets: ConnectorSecrets,
  interactive: boolean,
): Promise<ConnectorClient | null> {
  if (c.config.transport === 'stdio') return null;
  const url = new URL(c.config.url);
  const fetchFn = refreshOnce(c.id, mcpPorts.fetch);
  const make = (auth: StoredOAuth) =>
    new ModernClient({ url, provider: auth, headers: secrets.headers ?? {}, clientInfo: CLIENT_INFO, fetch: fetchFn });
  /** Whether the server answers server/discover as a modern one; an error a legacy server answers with means no. */
  const isModern = async (auth: StoredOAuth): Promise<boolean> => {
    try {
      const found = await connectWithin(make(auth).discover(), CONNECT_TIMEOUT_MS, `Connecting to ${c.name}`, auth);
      return !!found.supportedVersions?.includes(MODERN_VERSION);
    } catch (error) {
      if (error instanceof ModernRpcError) return false;
      throw error;
    }
  };
  let auth = authFor(c, interactive, 'http');
  let modern: boolean;
  try {
    modern = await isModern(auth);
  } catch (error) {
    if (!isAuthError(error)) throw error;
    // The sign-in ran in the window: redeem its code with the SDK's auth function, then ask again with the token.
    if (!interactive || !auth.code) throw error instanceof NeedsAuth ? error : new NeedsAuth();
    try {
      // The resource metadata URL the 401 named was kept with the discovery state by the first attempt.
      await sdkAuth(auth, { serverUrl: url, authorizationCode: auth.code, fetchFn });
    } finally {
      await auth.clearPending();
    }
    auth = authFor(c, false, 'http');
    // Asked again signed in. A server that protects every request (Notion, Linear) only now shows that it is a legacy
    // one, by answering server/discover with an error: the token is stored, and the SDK path connects with it.
    modern = await isModern(auth);
  }
  return modern ? (make(auth) as unknown as ConnectorClient) : null;
}

async function connectTransport(c: Connector, transport: Transport, auth: StoredOAuth): Promise<Client> {
  const client = new Client(CLIENT_INFO, { capabilities: {}, jsonSchemaValidator: noValidation as never });
  try {
    await connectWithin(client.connect(transport), CONNECT_TIMEOUT_MS, `Connecting to ${c.name}`, auth);
  } catch (error) {
    await transport.close().catch(() => undefined);
    throw error;
  }
  return client;
}

function authFor(c: Connector, interactive: boolean, via?: Via): StoredOAuth {
  return new StoredOAuth(c.id, interactive, {
    identity: mcpPorts.identity,
    clientMetadataUrl: BRAND.oauthClientMetadataUrl || undefined,
    via,
  });
}

/** Finishes a sign-in whose code came back before the page or worker that started it stopped. */
async function finishPending(c: Connector, secrets: ConnectorSecrets, order: Via[]): Promise<void> {
  const pending = await pendingCode(c.id);
  if (!pending?.code) return;
  const auth = authFor(c, false);
  const via = pending.via && order.includes(pending.via) ? pending.via : order[0];
  const transport = remoteTransport(c, secrets, auth, via) as StreamableHTTPClientTransport | SSEClientTransport;
  try {
    await transport.finishAuth(pending.code);
  } catch {
    // An expired or used code: the next connect asks again.
  } finally {
    await auth.clearPending();
  }
}

/** Opens a client, signing in first when the server asks and `interactive` allows it. */
async function open(c: Connector, interactive: boolean): Promise<{ client: ConnectorClient; via?: Via }> {
  const secrets = await getSecrets(c.id);
  if (c.config.transport === 'stdio') {
    if (!(await chrome.permissions.contains({ permissions: ['nativeMessaging'] }).catch(() => false))) {
      throw new Error(
        'Local connectors need permission to talk to the companion app. Allow it in Settings → Customize.',
      );
    }
    const transport = new NativeTransport(c.config.command, c.config.args, secrets.env ?? {});
    return { client: (await connectTransport(c, transport, authFor(c, false))) as unknown as ConnectorClient };
  }
  // A 2026-07-28 server is spoken to directly; an earlier one through the SDK, over the transports in turn.
  const modern = await tryModern(c, secrets, interactive);
  if (modern) return { client: modern, via: 'http' };
  const order = transportOrder(c.config.transport, (await statusStorage.get())[c.id]?.via);
  await finishPending(c, secrets, order);
  let last: unknown;
  for (const via of order) {
    const auth = authFor(c, interactive, via);
    const transport = remoteTransport(c, secrets, auth, via);
    try {
      return { client: (await connectTransport(c, transport, auth)) as unknown as ConnectorClient, via };
    } catch (error) {
      if (isAuthError(error)) {
        // The sign-in ran on this transport, so the code is redeemed and the connection made again on it.
        if (!interactive || !auth.code) throw error instanceof NeedsAuth ? error : new NeedsAuth();
        try {
          await (transport as StreamableHTTPClientTransport | SSEClientTransport).finishAuth(auth.code);
        } finally {
          await auth.clearPending();
        }
        const after = authFor(c, false, via);
        return {
          client: (await connectTransport(
            c,
            remoteTransport(c, secrets, after, via),
            after,
          )) as unknown as ConnectorClient,
          via,
        };
      }
      // An older server that only speaks SSE answers a Streamable HTTP request with 404 or 405, and the reverse.
      if (wrongTransport(error)) {
        last = error;
        continue;
      }
      throw error;
    }
  }
  throw last;
}

interface Pooled {
  key: string;
  client: Promise<ConnectorClient>;
  timer?: ReturnType<typeof setTimeout>;
}

const pool = new Map<string, Pooled>();

function poolKey(c: Connector): string {
  return JSON.stringify([c.config, c.updatedAt]);
}

function touch(id: string, entry: Pooled): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => void closeConnector(id), IDLE_MS);
}

/** The open client of a connector, connecting when needed. */
export async function clientFor(c: Connector, interactive = false): Promise<ConnectorClient> {
  const key = poolKey(c);
  let entry = pool.get(c.id);
  if (entry && entry.key !== key) {
    await closeConnector(c.id);
    entry = undefined;
  }
  if (!entry) {
    const created: Pooled = {
      key,
      client: open(c, interactive).then(async ({ client, via }) => {
        if (via) {
          const known = (await statusStorage.get())[c.id];
          if (known?.via !== via) await setStatus(c.id, { ...(known ?? { state: 'connected' }), via });
        }
        return client;
      }),
    };
    entry = created;
    pool.set(c.id, created);
    created.client.then(
      client => {
        // A connection that closes (the server went away, the companion app stopped) leaves the pool.
        client.onclose = () => {
          if (pool.get(c.id) === created) pool.delete(c.id);
        };
      },
      () => {
        if (pool.get(c.id) === created) pool.delete(c.id);
      },
    );
  }
  touch(c.id, entry);
  return entry.client;
}

export async function closeConnector(id: string): Promise<void> {
  const entry = pool.get(id);
  pool.delete(id);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  await entry.client.then(c => c.close()).catch(() => undefined);
}

/** Whether a connector has an open (or opening) client in this context. */
export function isPooled(id: string): boolean {
  return pool.has(id);
}

function toTool(t: {
  name: string;
  title?: string;
  description?: string;
  inputSchema: unknown;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string };
}): ConnectorTool {
  return {
    name: t.name,
    title: t.title ?? t.annotations?.title,
    description: t.description,
    inputSchema: (t.inputSchema ?? { type: 'object' }) as Record<string, unknown>,
    readOnly: t.annotations?.readOnlyHint,
    destructive: t.annotations?.destructiveHint,
  };
}

/** The time a list stays fresh: the server's `ttlMs` (MCP 2026-07-28) within bounds, or the default. */
export function listTtl(ttlMs: unknown): number {
  return typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs >= 0
    ? Math.min(ttlMs, LIST_TTL_MAX_MS)
    : DEFAULT_LIST_TTL_MS;
}

/** Whether a connector's stored tool list is due to be read again. */
export function listIsStale(status: { listedAt?: string; ttlMs?: number } | undefined, now = Date.now()): boolean {
  if (!status?.listedAt) return true;
  return now - Date.parse(status.listedAt) >= (status.ttlMs ?? DEFAULT_LIST_TTL_MS);
}

/**
 * Connects, lists every tool (all pages), stores them on the connector and records the state. Returns the tools, or
 * throws with the state recorded. `fresh` drops an open connection first (Reconnect).
 */
export async function refreshConnector(
  c: Connector,
  interactive = false,
  options: { fresh?: boolean } = {},
): Promise<ConnectorTool[]> {
  if (options.fresh) await closeConnector(c.id);
  await setStatus(c.id, { state: 'connecting' });
  try {
    const client = await clientFor(c, interactive);
    const tools: ConnectorTool[] = [];
    let cursor: string | undefined;
    let ttl: number | undefined;
    do {
      const page = await withTimeout(client.listTools(cursor ? { cursor } : {}), CONNECT_TIMEOUT_MS, 'Listing tools');
      tools.push(...page.tools.map(toTool));
      const pageTtl = (page as { ttlMs?: unknown }).ttlMs;
      if (typeof pageTtl === 'number') ttl = Math.min(ttl ?? Infinity, pageTtl);
      cursor = page.nextCursor;
    } while (cursor && tools.length < 500);
    await saveTools(c.id, tools);
    await setStatus(c.id, {
      state: 'connected',
      error: undefined,
      listedAt: new Date().toISOString(),
      ttlMs: listTtl(ttl),
    });
    return tools;
  } catch (error) {
    await closeConnector(c.id);
    const state = stateOf(error);
    await setStatus(c.id, {
      state,
      error:
        state === 'needs-auth'
          ? (error instanceof NeedsAuth ? error : new NeedsAuth()).message
          : String((error as Error)?.message ?? error),
    });
    throw state === 'needs-auth' && !(error instanceof NeedsAuth) ? new NeedsAuth() : error;
  }
}

const refreshing = new Map<string, Promise<unknown>>();

/** Reads a connector's tool list again in the background, once at a time; the result lands in the stores. */
export function refreshInBackground(c: Connector): Promise<unknown> {
  const running = refreshing.get(c.id);
  if (running) return running;
  const run = refreshConnector(c)
    .catch(() => undefined)
    .finally(() => refreshing.delete(c.id));
  refreshing.set(c.id, run);
  return run;
}

/**
 * Signs out: closes the connection, forgets the tokens and the registered client, and revokes the tokens at the
 * service when it offers revocation.
 */
export async function signOut(id: string): Promise<void> {
  await closeConnector(id);
  const { oauth } = await getSecrets(id);
  await setSecrets(id, s => ({ ...s, oauth: undefined }));
  await setStatus(id, { state: 'needs-auth', error: undefined });
  await revokeTokens(oauth, mcpPorts.fetch);
}

export interface ToolCallResult {
  text: string;
  isError: boolean;
}

const RESULT_MAX = 40_000;

/** A call that failed on the connection rather than in the tool; the message says what was done about it. */
export class ConnectorCallError extends Error {}

/**
 * Whether a failed call cannot have reached the server, so sending it again on a new connection is safe: the client
 * was already closed, the server forgot the session (404), or the request never left (a network error on send).
 */
export function notDelivered(error: unknown): boolean {
  if (error instanceof StreamableHTTPError) return error.code === 404;
  if (error instanceof McpError) return false;
  if (error instanceof TypeError) return true;
  return /not connected|session not found|ECONNREFUSED|companion app closed|local server is not running/i.test(
    String((error as Error)?.message ?? error),
  );
}

/** An error the server sent for the call (bad arguments, unknown tool): the connection is fine. */
function fromServer(error: unknown): boolean {
  return (
    error instanceof McpError && error.code !== ErrorCode.ConnectionClosed && error.code !== ErrorCode.RequestTimeout
  );
}

type CallResult = {
  content?: Array<{
    type: string;
    text?: string;
    mimeType?: string;
    resource?: { uri?: string; text?: string };
    uri?: string;
    name?: string;
  }>;
  structuredContent?: unknown;
  isError?: boolean;
};

/**
 * Calls a tool and turns its result into text for the model. A connection that fails is dropped from the pool; the
 * call is made once more on a new connection when it cannot have reached the server, or when the tool only reads.
 */
export async function callConnectorTool(
  c: Connector,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  options: { readOnly?: boolean } = {},
): Promise<ToolCallResult> {
  let result: CallResult | undefined;
  for (let attempt = 0; !result; attempt++) {
    let client: ConnectorClient;
    try {
      client = await clientFor(c);
    } catch (error) {
      const state = stateOf(error);
      await setStatus(c.id, { state, error: String((error as Error)?.message ?? error) });
      if (state === 'needs-auth') throw new NeedsAuth();
      throw new ConnectorCallError(
        `${c.name} could not be reached (${String((error as Error)?.message ?? error)}). Reconnect it in Settings → Customize → Connectors.`,
      );
    }
    try {
      result = (await client.callTool({ name, arguments: args }, undefined, {
        signal,
        timeout: CALL_TIMEOUT_MS,
        resetTimeoutOnProgress: true,
      })) as CallResult;
    } catch (error) {
      if (signal?.aborted || fromServer(error)) throw error;
      // The connection is not trusted again: it is closed, and the next call opens a new one.
      await closeConnector(c.id);
      if (isAuthError(error)) {
        await setStatus(c.id, { state: 'needs-auth', error: new NeedsAuth().message });
        throw new NeedsAuth();
      }
      const reason = String((error as Error)?.message ?? error);
      const safe = notDelivered(error) || !!options.readOnly;
      if (attempt === 0 && safe) continue;
      await setStatus(c.id, { state: stateOf(error), error: reason });
      throw new ConnectorCallError(
        safe
          ? `${c.name} failed twice, on a new connection too (${reason}).`
          : `${c.name} did not answer (${reason}). The connection was reset; the call was not sent again because it may already have changed something, so check before trying again.`,
      );
    }
  }
  const parts: string[] = [];
  for (const item of result.content ?? []) {
    if (item.type === 'text' && item.text) parts.push(item.text);
    else if (item.type === 'image' || item.type === 'audio')
      parts.push(`[${item.type} ${item.mimeType ?? ''} omitted]`);
    else if (item.type === 'resource') parts.push(item.resource?.text ?? `[resource ${item.resource?.uri ?? ''}]`);
    else if (item.type === 'resource_link') parts.push(`[link ${item.name ?? ''} ${item.uri ?? ''}]`);
  }
  if (!parts.length && result.structuredContent !== undefined)
    parts.push(JSON.stringify(result.structuredContent, null, 1));
  let text = parts.join('\n\n') || '(no content)';
  if (text.length > RESULT_MAX)
    text = `${text.slice(0, RESULT_MAX)}\n\n[truncated: ${text.length - RESULT_MAX} more characters]`;
  return { text, isError: !!result.isError };
}
