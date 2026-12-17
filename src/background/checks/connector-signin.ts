// Connector sign-in end to end, against the fixture's OAuth 2.1 server (fixtures/server.mjs) in front of an MCP server of
// each revision: legacy (2025-11-25, through the SDK) and modern (2026-07-28, Wren's own client). The real code path runs
// in the worker; only Chrome's sign-in window is replaced, by one that follows the authorize redirect with fetch, since
// a headless browser cannot show it.
//
// Each check: a quiet first connect asks for sign-in without opening a window; a connect from a click signs in once and
// lists the tools; a tool call runs; after the access tokens expire two calls at once refresh once (the refresh token
// rotates, and a spent one is never sent again, which the server punishes by revoking the sign-in); a fresh connection
// refreshes quietly too; signing out revokes the tokens at the server and leaves the connector asking for sign-in.
import { defineCheck } from './registry';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { addConnector, remoteDraft } from '@src/customize/actions';
import { customizeStorage, getSecrets, removeConnector, statusStorage } from '@src/customize/store';
import { NeedsAuth, callConnectorTool, closeConnector, mcpPorts, refreshConnector, signOut } from '@src/customize/mcp';
import type { IdentityPort } from '@src/customize/oauth';
import type { Connector } from '@src/customize/types';

type Variant = 'legacy' | 'modern';

interface ServerState {
  registrations: number;
  authorizations: number;
  codeGrants: number;
  refreshes: number;
  refreshReuse: number;
  revocations: number;
  liveRefreshTokens: number;
  lastAuthorize: Record<string, string> | null;
}

/** The stand-in for Chrome's sign-in window: the authorization server approves at once, and fetch follows its redirect. */
export function fetchIdentity(launched: string[]): IdentityPort {
  return {
    redirectUrl: () => `${FIXTURE_ORIGIN}/__oauth/callback`,
    async launch(url) {
      launched.push(url);
      const response = await fetch(url);
      return response.url;
    },
  };
}

function fail(message: string, report: Record<string, unknown>): never {
  throw new Error(`${message}\n${JSON.stringify(report, null, 1)}`);
}

async function runSignIn(v: Variant): Promise<Record<string, unknown>> {
  const base = `${FIXTURE_ORIGIN}/__oauth/${v}`;
  const server = async (): Promise<ServerState> => (await fetch(`${base}/state`)).json();
  await fetch(`${base}/reset`, { method: 'POST' });
  const launched: string[] = [];
  const before = mcpPorts.identity;
  mcpPorts.identity = fetchIdentity(launched);
  const report: Record<string, unknown> = {};
  const live = async (id: string): Promise<Connector> =>
    (await customizeStorage.get()).connectors.find(c => c.id === id)!;
  let connector: Connector | undefined;
  try {
    // 1. The first, quiet connect: the server asks for sign-in; no window opens.
    connector = await addConnector(
      remoteDraft({ name: `Fixture OAuth ${v}`, url: `${FIXTURE_ORIGIN}/__mcp/oauth-${v}` }),
      'quiet',
    );
    const first = (await statusStorage.get())[connector.id];
    report.first = { state: first?.state, error: first?.error, windows: launched.length };
    if (first?.state !== 'needs-auth') fail('the first connect did not ask for sign-in', report);
    if (launched.length) fail('a quiet connect opened the sign-in window', report);

    // 2. Sign-in from a click: one window, then connected with the tools listed.
    const tools = await refreshConnector(await live(connector.id), true, { fresh: true }).catch((e: Error) => {
      report.signInError = e.message;
      return null;
    });
    const afterSignIn = await server();
    const authorize = afterSignIn.lastAuthorize ?? {};
    report.signIn = {
      state: (await statusStorage.get())[connector.id]?.state,
      tools: tools?.map(t => t.name),
      windows: launched.length,
      registrations: afterSignIn.registrations,
      codeGrants: afterSignIn.codeGrants,
      authorize: {
        pkce: authorize.code_challenge_method,
        resource: authorize.resource,
        state: !!authorize.state,
        scope: authorize.scope,
      },
    };
    if (!tools) fail('sign-in failed', report);
    if (launched.length !== 1) fail('sign-in did not open exactly one window', report);
    if (afterSignIn.codeGrants !== 1) fail('the code was not redeemed exactly once', report);
    if (!tools.some(t => t.name === 'echo') || !tools.some(t => t.name === 'whoami'))
      fail('the tools were not listed', report);
    if ((await getSecrets(connector.id)).oauth?.pending) fail('the finished sign-in was left pending', report);

    // 3. A tool call.
    const echo = await callConnectorTool(await live(connector.id), 'echo', { word: 'hello' }, undefined, {
      readOnly: true,
    });
    report.call = echo;
    if (echo.text !== 'echo: hello') fail('the tool call did not answer', report);

    // 4. The access tokens expire; two calls at once refresh once, without a window.
    const refreshBefore = (await getSecrets(connector.id)).oauth?.tokens?.refresh_token;
    await fetch(`${base}/expire`, { method: 'POST' });
    const c = await live(connector.id);
    const both = await Promise.allSettled([
      callConnectorTool(c, 'whoami', {}, undefined, { readOnly: true }),
      callConnectorTool(c, 'echo', { word: 'again' }, undefined, { readOnly: true }),
    ]);
    const afterExpiry = await server();
    const refreshAfter = (await getSecrets(connector.id)).oauth?.tokens?.refresh_token;
    report.expiry = {
      results: both.map(r => (r.status === 'fulfilled' ? r.value.text : `error: ${(r.reason as Error)?.message}`)),
      refreshes: afterExpiry.refreshes,
      reuse: afterExpiry.refreshReuse,
      rotated: !!refreshAfter && refreshAfter !== refreshBefore,
      windows: launched.length,
    };
    if (both.some(r => r.status !== 'fulfilled')) fail('a call after the tokens expired failed', report);
    if (afterExpiry.refreshReuse) fail('a spent refresh token was sent again', report);
    if (afterExpiry.refreshes !== 1) fail('the tokens were not refreshed exactly once', report);
    if (refreshAfter === refreshBefore) fail('the new refresh token was not stored', report);
    if (launched.length !== 1) fail('a refresh opened the sign-in window', report);

    // 5. Expired again with no open connection (as after a worker restart): a quiet connect refreshes.
    await closeConnector(connector.id);
    await fetch(`${base}/expire`, { method: 'POST' });
    const quiet = await refreshConnector(await live(connector.id), false).catch((e: Error) => e);
    const afterQuiet = await server();
    report.quietRefresh = {
      ok: Array.isArray(quiet),
      error: quiet instanceof Error ? quiet.message : undefined,
      refreshes: afterQuiet.refreshes,
    };
    if (!Array.isArray(quiet)) fail('a quiet connect with expired tokens did not refresh', report);
    if (afterQuiet.refreshes !== 2 || afterQuiet.refreshReuse)
      fail('the quiet refresh was not a single rotation', report);

    // 6. Sign out: the tokens are revoked at the server and forgotten here; the connector asks for sign-in again.
    await signOut(connector.id);
    const afterOut = await server();
    const call = await callConnectorTool(await live(connector.id), 'echo', { word: 'out' }).catch((e: Error) => e);
    report.signOut = {
      state: (await statusStorage.get())[connector.id]?.state,
      tokens: !!(await getSecrets(connector.id)).oauth?.tokens,
      revocations: afterOut.revocations,
      liveRefreshTokens: afterOut.liveRefreshTokens,
      call: call instanceof Error ? call.message : call,
      windows: launched.length,
    };
    if (!(call instanceof NeedsAuth)) fail('a call after signing out did not ask for sign-in', report);
    if ((await statusStorage.get())[connector.id]?.state !== 'needs-auth') fail('the state is not needs-auth', report);
    if ((await getSecrets(connector.id)).oauth?.tokens) fail('the tokens were kept', report);
    if (!afterOut.revocations || afterOut.liveRefreshTokens) fail('the tokens were not revoked at the server', report);
    if (launched.length !== 1) fail('signing out opened a window', report);

    // 7. Signing in again works (a new registration, since signing out forgot the client).
    const again = await refreshConnector(await live(connector.id), true, { fresh: true }).catch((e: Error) => e);
    report.signInAgain = { ok: Array.isArray(again), error: again instanceof Error ? again.message : undefined };
    if (!Array.isArray(again)) fail('signing in again failed', report);
    return report;
  } finally {
    mcpPorts.identity = before;
    if (connector) {
      await closeConnector(connector.id).catch(() => undefined);
      await removeConnector(connector.id).catch(() => undefined);
    }
  }
}

for (const v of ['legacy', 'modern'] as const) {
  defineCheck({
    name: `connector-signin-${v}`,
    title: `Connectors: OAuth sign-in end to end (${v === 'legacy' ? 'MCP 2025-11-25' : 'MCP 2026-07-28'})`,
    description:
      'First connect asks for sign-in, sign-in lists the tools, a tool runs, expired tokens refresh once, signing out revokes them.',
    run: () => runSignIn(v),
  });
}
