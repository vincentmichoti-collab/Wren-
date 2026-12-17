import { describe, expect, it } from 'vitest';
import { headerValue, META, ModernClient, ModernRpcError, MODERN_VERSION, parseEventStream } from '../modern';
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';

/** A provider that already holds a token, so no sign-in is needed. */
const provider = {
  tokens: async () => ({ access_token: 'tok-1', token_type: 'Bearer' }),
} as unknown as OAuthClientProvider;

interface Seen {
  headers: Record<string, string>;
  body: { id: number; method: string; params: Record<string, unknown> };
}

/** A fake modern server: answers each request with `reply`, and records what the client sent. */
function server(reply: (seen: Seen) => Response) {
  const seen: Seen[] = [];
  const fetch = async (_url: string | URL, init?: RequestInit) => {
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
    );
    const record = { headers, body: JSON.parse(String(init?.body)) } as Seen;
    seen.push(record);
    return reply(record);
  };
  return { seen, fetch: fetch as unknown as typeof globalThis.fetch };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const client = (fetch: typeof globalThis.fetch) =>
  new ModernClient({
    url: new URL('https://svc.example/mcp'),
    provider,
    headers: { 'x-team': 'a' },
    clientInfo: { name: 'wren', version: '0.3.0' },
    fetch: fetch as never,
  });

describe('ModernClient', () => {
  it('sends the version, client info and routing headers on every request, with no initialize', async () => {
    const { seen, fetch } = server(s =>
      json({ jsonrpc: '2.0', id: s.body.id, result: { resultType: 'complete', tools: [] } }),
    );
    await client(fetch).listTools();
    const [req] = seen;
    expect(req.body.method).toBe('tools/list');
    expect(req.headers['mcp-protocol-version']).toBe(MODERN_VERSION);
    expect(req.headers['mcp-method']).toBe('tools/list');
    expect(req.headers.authorization).toBe('Bearer tok-1');
    expect(req.headers['x-team']).toBe('a');
    expect(req.body.params._meta).toMatchObject({
      [META.protocolVersion]: MODERN_VERSION,
      [META.clientInfo]: { name: 'wren', version: '0.3.0' },
    });
    expect(seen.some(s => s.body.method === 'initialize')).toBe(false);
  });

  it('puts the tool name in Mcp-Name for tools/call, and returns its result', async () => {
    const { seen, fetch } = server(s =>
      json({
        jsonrpc: '2.0',
        id: s.body.id,
        result: { resultType: 'complete', content: [{ type: 'text', text: 'ok' }], isError: false },
      }),
    );
    const result = await client(fetch).callTool({ name: 'lookup', arguments: { q: 'x' } });
    expect(seen[0].headers['mcp-name']).toBe('lookup');
    expect(seen[0].body.params).toMatchObject({ name: 'lookup', arguments: { q: 'x' } });
    expect(result).toMatchObject({ isError: false });
  });

  it('turns a JSON-RPC error into a ModernRpcError with its code', async () => {
    const { fetch } = server(s =>
      json(
        {
          jsonrpc: '2.0',
          id: s.body.id,
          error: { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2026-07-28'] } },
        },
        400,
      ),
    );
    await expect(client(fetch).listTools()).rejects.toMatchObject({ code: -32022 });
    await expect(client(fetch).listTools()).rejects.toBeInstanceOf(ModernRpcError);
  });

  it('reads the reply from an event stream by its request id', async () => {
    const { fetch } = server(s => {
      const body = `event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\ndata: {"jsonrpc":"2.0","id":${s.body.id},"result":{"resultType":"complete","tools":[{"name":"a","inputSchema":{}}]}}\n\n`;
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    const page = await client(fetch).listTools();
    expect(page.tools.map(t => t.name)).toEqual(['a']);
  });

  it('closes once and tells the pool', async () => {
    const { fetch } = server(() => json({ jsonrpc: '2.0', id: 1, result: {} }));
    const c = client(fetch);
    let closed = 0;
    c.onclose = () => closed++;
    await c.close();
    await c.close();
    expect(closed).toBe(1);
    await expect(c.listTools()).rejects.toThrow(/closed/);
  });
});

describe('parseEventStream', () => {
  it('skips messages for other ids and fails when none answers', () => {
    expect(() => parseEventStream('data: {"id":2,"result":{}}\n\n', 1)).toThrow(/closed its stream/);
    expect(parseEventStream('data: {"id":1,"result":{"x":1}}\n\n', 1)).toMatchObject({ result: { x: 1 } });
  });
});

describe('headerValue (MCP 2026-07-28, Value Encoding)', () => {
  // The examples of the specification's table, checked as written there.
  it.each([
    ['us-west1', 'us-west1'],
    ['Hello, 世界', '=?base64?SGVsbG8sIOS4lueVjA==?='],
    [' padded ', '=?base64?IHBhZGRlZCA=?='],
    ['line1\nline2', '=?base64?bGluZTEKbGluZTI=?='],
    ['=?base64?literal?=', '=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?='],
  ])('encodes %j as %s', (value, expected) => {
    expect(headerValue(value)).toBe(expected);
  });
});
