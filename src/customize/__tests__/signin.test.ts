// Connector sign-in against the fixture server's OAuth 2.1 server (fixtures/server.mjs), in Node, with chrome.storage in
// memory and the sign-in window replaced by fetch following the authorize redirect. The browser checks
// connector-signin-legacy and connector-signin-modern run the same path in Chrome.
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const data: Record<string, unknown> = {};
vi.stubGlobal('chrome', {
  storage: {
    local: {
      get: async (keys: string[]) => Object.fromEntries(keys.filter(k => k in data).map(k => [k, data[k]])),
      set: async (items: Record<string, unknown>) => void Object.assign(data, structuredClone(items)),
      remove: async (keys: string[]) => keys.forEach(k => delete data[k]),
      onChanged: { addListener: () => undefined, removeListener: () => undefined },
    },
  },
});

const { startServer } = (await import('../../../fixtures/server.mjs')) as {
  startServer(port: number): Promise<Server>;
};
const mcp = await import('../mcp');
const store = await import('../store');
const { addConnector, remoteDraft } = await import('../actions');
const { NeedsAuth, SIGN_IN_CLOSED, refreshOnce, revokeTokens } = await import('../oauth');

let server: Server;
let origin = '';
const launched: string[] = [];

beforeAll(async () => {
  server = await startServer(0);
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>(r => server.close(() => r())));
beforeEach(() => {
  for (const k of Object.keys(data)) delete data[k];
  launched.length = 0;
  mcp.mcpPorts.identity = {
    redirectUrl: () => `${origin}/__oauth/callback`,
    async launch(url) {
      launched.push(url);
      return (await fetch(url)).url;
    },
  };
});

async function serverState(v: string) {
  return (await fetch(`${origin}/__oauth/${v}/state`)).json() as Promise<{
    codeGrants: number;
    refreshes: number;
    refreshReuse: number;
    revocations: number;
  }>;
}

describe.each(['legacy', 'modern'])('sign-in to the %s fixture server', v => {
  it('asks quietly, signs in once, calls, refreshes once, and signs out', async () => {
    await fetch(`${origin}/__oauth/${v}/reset`, { method: 'POST' });
    const c = await addConnector(remoteDraft({ name: v, url: `${origin}/__mcp/oauth-${v}` }), 'quiet');
    expect((await store.statusStorage.get())[c.id]?.state).toBe('needs-auth');
    expect(launched).toHaveLength(0);

    // A legacy server protects server/discover too, so it shows what it is only once signed in.
    const tools = await mcp.refreshConnector(c, true, { fresh: true });
    expect(tools.map(t => t.name)).toEqual(['whoami', 'echo']);
    expect(launched).toHaveLength(1);
    expect((await serverState(v)).codeGrants).toBe(1);

    const live = (await store.customizeStorage.get()).connectors.find(x => x.id === c.id)!;
    expect((await mcp.callConnectorTool(live, 'echo', { word: 'hi' })).text).toBe('echo: hi');

    // Two calls at once with an expired token rotate the refresh token once.
    await fetch(`${origin}/__oauth/${v}/expire`, { method: 'POST' });
    const texts = await Promise.all([
      mcp.callConnectorTool(live, 'whoami', {}),
      mcp.callConnectorTool(live, 'echo', { word: 'again' }),
    ]);
    expect(texts.map(t => t.text)).toEqual([`signed in as fixture-user (${v})`, 'echo: again']);
    expect(await serverState(v)).toMatchObject({ refreshes: 1, refreshReuse: 0 });

    await mcp.signOut(c.id);
    expect((await serverState(v)).revocations).toBeGreaterThan(0);
    await expect(mcp.callConnectorTool(live, 'echo', { word: 'x' })).rejects.toBeInstanceOf(NeedsAuth);
    expect(launched).toHaveLength(1);
    await mcp.closeConnector(c.id);
  });
});

describe('a closed sign-in window', () => {
  it('leaves the connector needing sign-in, with a message that says to press Connect', async () => {
    await fetch(`${origin}/__oauth/legacy/reset`, { method: 'POST' });
    mcp.mcpPorts.identity = {
      redirectUrl: () => `${origin}/__oauth/callback`,
      launch: async () => {
        throw new Error('The user did not approve access.');
      },
    };
    const c = await addConnector(remoteDraft({ name: 'closed', url: `${origin}/__mcp/oauth-legacy` }), false);
    const error = await mcp.refreshConnector(c, true).catch((e: Error) => e);
    expect(error).toBeInstanceOf(NeedsAuth);
    const status = (await store.statusStorage.get())[c.id];
    expect(status).toMatchObject({ state: 'needs-auth', error: SIGN_IN_CLOSED });
    expect((await store.getSecrets(c.id)).oauth?.pending).toBeUndefined();
  });
});

describe('refreshOnce', () => {
  const tokenUrl = 'https://auth.example/token';
  const form = (refresh: string) => ({
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh }),
  });

  it('refreshes only for an access token the server rejected', async () => {
    await store.setSecrets('c1', () => ({ oauth: { tokens: { access_token: 'A', refresh_token: 'rA' } } }));
    let n = 0;
    const base = vi.fn(async (input: string | URL) => {
      if (String(input) === tokenUrl) {
        n++;
        return Response.json({ access_token: `B${n}`, refresh_token: `rB${n}`, token_type: 'Bearer' });
      }
      return new Response('', { status: 401 });
    });
    const f = refreshOnce('c1', base);
    // Two requests with A are refused; both ask to refresh with rA.
    await f('https://mcp.example/', { headers: { authorization: 'Bearer A' } });
    await f('https://mcp.example/', { headers: { authorization: 'Bearer A' } });
    const [first, second] = await Promise.all([f(tokenUrl, form('rA')), f(tokenUrl, form('rA'))]);
    expect(n).toBe(1);
    expect((await first.json()).access_token).toBe('B1');
    expect((await second.json()).access_token).toBe('B1');
    // The first refresh's tokens were already stored when a late caller asks with the new refresh token.
    expect((await (await f(tokenUrl, form('rB1'))).json()).access_token).toBe('B1');
    expect(n).toBe(1);
    // Once B1 is refused too, a refresh goes out.
    await f('https://mcp.example/', { headers: new Headers({ authorization: 'Bearer B1' }) });
    expect((await (await f(tokenUrl, form('rB1'))).json()).access_token).toBe('B2');
    expect((await store.getSecrets('c1')).oauth?.tokens).toMatchObject({ access_token: 'B2', refresh_token: 'rB2' });
  });
});

describe('revokeTokens', () => {
  const oauth = (client: Record<string, unknown>) => ({
    discovery: { authorizationServerMetadata: { revocation_endpoint: 'https://auth.example/revoke' } },
    client,
    tokens: { access_token: 'A', refresh_token: 'R' },
  });

  it('revokes the refresh token, then the access token, as a public client', async () => {
    const sent: Array<{ body: string; auth: string | null }> = [];
    const base = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      sent.push({ body: String(init?.body), auth: new Headers(init?.headers).get('authorization') });
      return new Response('{}');
    });
    expect(await revokeTokens(oauth({ client_id: 'pub' }), base)).toBe(2);
    expect(sent.map(s => new URLSearchParams(s.body).get('token'))).toEqual(['R', 'A']);
    expect(new URLSearchParams(sent[0].body).get('client_id')).toBe('pub');
    expect(sent[0].auth).toBeNull();
  });

  it('authenticates a confidential client the way it registered', async () => {
    const auths: Array<string | null> = [];
    const base = async (_input: string | URL, init?: RequestInit) => {
      auths.push(new Headers(init?.headers).get('authorization'));
      return new Response('{}');
    };
    await revokeTokens(
      oauth({ client_id: 'c', client_secret: 's', token_endpoint_auth_method: 'client_secret_basic' }),
      base,
    );
    expect(auths[0]).toBe(`Basic ${btoa('c:s')}`);
  });

  it('does nothing without a revocation endpoint, and never throws', async () => {
    expect(await revokeTokens({ tokens: { access_token: 'A' } }, vi.fn())).toBe(0);
    const failing = async () => {
      throw new TypeError('offline');
    };
    expect(await revokeTokens(oauth({ client_id: 'x' }), failing)).toBe(0);
  });
});
