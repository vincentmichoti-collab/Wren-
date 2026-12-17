// A client for MCP protocol revision 2026-07-28 (the "modern" revision). It has no initialize handshake: every request
// carries its protocol version, client info and capabilities in `_meta`, and the HTTP routing headers. The SDK in use
// (1.32.x) only speaks revisions up to 2025-11-25, so a modern server's answer to initialize is refused by it with
// "Server's protocol version is not supported: 2026-07-28". This client talks the modern revision directly and offers
// the same methods as the SDK's Client for what Wren uses (listTools, callTool, close), so the rest of the connector code
// does not change. Servers that do not answer as modern servers are left to the SDK path (mcp.ts).
//
// Spec: docs/specification/2026-07-28 (basic/versioning, basic/transports/streamable-http, server/discover, server/tools).
import { auth, extractWWWAuthenticateParams, UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';

export const MODERN_VERSION = '2026-07-28';
export const META = {
  protocolVersion: 'io.modelcontextprotocol/protocolVersion',
  clientInfo: 'io.modelcontextprotocol/clientInfo',
  clientCapabilities: 'io.modelcontextprotocol/clientCapabilities',
} as const;

/** A JSON-RPC error answered by a modern server, with its code and data. */
export class ModernRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/** The error code for "the server does not implement this protocol version", and "no such method". */
export const UNSUPPORTED_VERSION = -32022;
export const METHOD_NOT_FOUND = -32601;

export interface ModernOptions {
  url: URL;
  provider: OAuthClientProvider;
  headers: Record<string, string>;
  clientInfo: { name: string; version: string };
  fetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  /** The most time one request may take; the caller's own timers still apply. */
  timeoutMs?: number;
}

/** The first JSON-RPC response with this id in a text/event-stream body. */
export function parseEventStream(body: string, id: number | string): unknown {
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    let message: { id?: unknown };
    try {
      message = JSON.parse(data);
    } catch {
      continue;
    }
    if (message.id === id) return message;
  }
  throw new ModernRpcError(-32603, 'The server closed its stream without answering the request.');
}

/**
 * A value as an HTTP header carries it (MCP 2026-07-28, Value Encoding): visible ASCII and inner spaces as they are;
 * anything else, a leading or trailing space, or a value that looks like the sentinel, is Base64 of its UTF-8 bytes
 * inside `=?base64?...?=`. Works in a service worker (no Buffer).
 */
export function headerValue(value: string): string {
  const plain =
    /^[ -~]*$/.test(value) && !/^\s|\s$/.test(value) && !(value.startsWith('=?base64?') && value.endsWith('?='));
  if (plain) return value;
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `=?base64?${btoa(binary)}?=`;
}

export class ModernClient {
  /** Set by the connector pool: called when the connection is closed. */
  onclose?: () => void;
  #id = 0;
  #closed = false;

  constructor(private readonly options: ModernOptions) {}

  get url(): URL {
    return this.options.url;
  }

  /** The `_meta` every modern request carries. */
  #meta(): Record<string, unknown> {
    return {
      [META.protocolVersion]: MODERN_VERSION,
      [META.clientInfo]: this.options.clientInfo,
      [META.clientCapabilities]: {},
    };
  }

  /**
   * One JSON-RPC request. A 401 asks the provider to sign in (the SDK's auth flow) and retries once; an unsupported
   * version or method comes back as a ModernRpcError with its code, so the caller can tell a legacy server apart.
   */
  async request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    options: { retried?: boolean; signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    if (this.#closed) throw new ModernRpcError(-32000, 'The connection is closed.');
    const id = ++this.#id;
    const headers: Record<string, string> = {
      ...this.options.headers,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': MODERN_VERSION,
      'Mcp-Method': method,
    };
    const name = typeof params.name === 'string' ? params.name : undefined;
    if (method === 'tools/call' && name !== undefined) headers['Mcp-Name'] = headerValue(name);
    const token = (await this.options.provider.tokens())?.access_token;
    if (token) headers.authorization = `Bearer ${token}`;
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params: { ...params, _meta: { ...((params._meta as object) ?? {}), ...this.#meta() } },
    });
    const doFetch = this.options.fetch ?? ((input, init) => fetch(input, init));
    const timeout = AbortSignal.timeout(options.timeoutMs ?? this.options.timeoutMs ?? 30_000);
    const response = await doFetch(this.options.url, {
      method: 'POST',
      headers,
      body,
      signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
    });
    if (response.status === 401) {
      await response.body?.cancel().catch(() => undefined);
      if (options.retried) throw new UnauthorizedError('The service asked for a sign-in.');
      // The SDK's flow discovers the sign-in server and, interactively, opens the sign-in window; it returns
      // AUTHORIZED once a token is stored, and the request is then made again. The 401's resource_metadata and scope
      // are passed on, as the SDK's transports do: a server may publish its metadata only at the URL it names there.
      // The connector's fetch is used too, so a refresh takes the same lock as the other transports' refreshes.
      const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
      const outcome = await auth(this.options.provider, {
        serverUrl: this.options.url,
        resourceMetadataUrl,
        scope,
        fetchFn: this.options.fetch,
      });
      if (outcome !== 'AUTHORIZED') throw new UnauthorizedError('The service asked for a sign-in.');
      return this.request<T>(method, params, { ...options, retried: true });
    }
    const text = await response.text();
    let message: { id?: unknown; result?: T; error?: { code: number; message: string; data?: unknown } };
    if ((response.headers.get('content-type') ?? '').includes('text/event-stream')) {
      message = parseEventStream(text, id) as typeof message;
    } else {
      try {
        message = JSON.parse(text);
      } catch {
        throw new ModernRpcError(response.status, `The server answered ${response.status} without a JSON-RPC reply.`);
      }
    }
    if (message.error) {
      throw new ModernRpcError(message.error.code, message.error.message, message.error.data);
    }
    if (!response.ok) throw new ModernRpcError(response.status, `The server answered ${response.status}.`);
    return message.result as T;
  }

  /** server/discover: the versions and capabilities of a modern server. MUST be implemented by modern servers. */
  discover(): Promise<{ supportedVersions: string[]; capabilities: Record<string, unknown> }> {
    return this.request('server/discover', {});
  }

  /** tools/list, one page. The server's ttlMs and cacheScope come back in the result for the caller to honour. */
  listTools(params: { cursor?: string } = {}): Promise<{
    tools: Array<Record<string, unknown>>;
    nextCursor?: string;
    ttlMs?: number;
    cacheScope?: string;
  }> {
    return this.request('tools/list', params.cursor ? { cursor: params.cursor } : {});
  }

  /** tools/call. Its result has content, isError and optionally structuredContent. */
  callTool(
    params: { name: string; arguments?: Record<string, unknown> },
    _schema?: unknown,
    options: { signal?: AbortSignal; timeout?: number } = {},
  ): Promise<Record<string, unknown>> {
    return this.request(
      'tools/call',
      { name: params.name, arguments: params.arguments ?? {} },
      {
        signal: options.signal,
        timeoutMs: options.timeout,
      },
    );
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.onclose?.();
  }
}
