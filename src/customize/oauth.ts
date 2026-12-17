// OAuth for remote connectors, on top of the MCP SDK's discovery and token code. The SDK finds the authorization server
// in the order the spec gives (the 401's resource_metadata, then the path-aware and root protected-resource metadata,
// then RFC 8414 and OpenID discovery), prefers a Client ID Metadata Document over dynamic registration when the server
// supports one, binds stored clients and tokens to their issuer, and sends PKCE S256. This provider adds what the
// SDK leaves to the client:
//  - PKCE with S256 is required: a server whose metadata does not offer it is refused (MCP 2025-11-25 and later).
//  - `state` is generated, kept and checked, and `iss` (RFC 9207) is checked against the issuer before the code is
//    redeemed (MCP 2026-07-28).
//  - The `resource` parameter (RFC 8707) is always sent: the protected resource's own value when its metadata names
//    one (checked against the server's URL), else the server's canonical URL.
//  - The sign-in in progress (state, verifier, the code once it is back) is stored, so a worker or page that stops
//    between the sign-in window and the token request finishes it on the next connect instead of asking again.
//  - Token refreshes run one at a time per token endpoint, across the worker and the pages (Web Locks): a refresh
//    token is rotated by each use, so two refreshes at once would lose the sign-in.
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { checkResourceAllowed } from '@modelcontextprotocol/sdk/shared/auth-utils.js';
import { getSecrets, setSecrets } from './store';
import type { ConnectorSecrets, PendingSignIn } from './types';

/** A sign-in whose code came back is finished within this time, or started again. */
export const PENDING_MAX_MS = 10 * 60_000;

export class NeedsAuth extends Error {
  constructor(message = 'Sign-in needed: open Settings → Customize → Connectors and press Connect.') {
    super(message);
  }
}

/** The sign-in window was closed or the user declined: the connector still needs sign-in, and Connect tries again. */
export const SIGN_IN_CLOSED = 'The sign-in window was closed before sign-in finished. Press Connect to try again.';

/** Chrome's sign-in window, passed in so tests can stand in for it. */
export interface IdentityPort {
  redirectUrl(): string;
  launch(url: string): Promise<string | undefined>;
}

export const chromeIdentity: IdentityPort = {
  redirectUrl: () => chrome.identity.getRedirectURL('oauth'),
  launch: url => chrome.identity.launchWebAuthFlow({ url, interactive: true }),
};

type OAuthStore = NonNullable<ConnectorSecrets['oauth']>;

function randomToken(bytes = 32): string {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...data))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** The server's URL as an RFC 8707 resource: no fragment, and no trailing slash on a bare origin. */
export function canonicalResource(serverUrl: string | URL): string {
  const url = new URL(String(serverUrl));
  url.hash = '';
  const text = url.href;
  return url.pathname === '/' && !url.search ? text.replace(/\/$/, '') : text;
}

/** OAuth state per connector in the secrets store. In interactive mode it opens Chrome's sign-in window. */
export class StoredOAuth implements OAuthClientProvider {
  code: string | null = null;
  /** True while Chrome's sign-in window is open: the connect timer waits for the user meanwhile. */
  authorizing = false;
  onAuthorizing?: () => void;

  constructor(
    readonly id: string,
    readonly interactive: boolean,
    readonly options: { identity?: IdentityPort; clientMetadataUrl?: string; via?: 'http' | 'sse' } = {},
  ) {}

  get identity(): IdentityPort {
    return this.options.identity ?? chromeIdentity;
  }

  get redirectUrl(): string {
    return this.identity.redirectUrl();
  }

  /** A Client ID Metadata Document, used when the authorization server supports them (preferred to registration). */
  get clientMetadataUrl(): string | undefined {
    return this.options.clientMetadataUrl;
  }

  get clientMetadata() {
    return {
      client_name: 'Wren',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      // An extension's redirect is an https URL Chrome owns, so the client registers as a web client.
      application_type: 'web',
    };
  }

  async #oauth(): Promise<OAuthStore> {
    return (await getSecrets(this.id)).oauth ?? {};
  }

  async #save(patch: Partial<OAuthStore>): Promise<void> {
    await setSecrets(this.id, s => ({ ...s, oauth: { ...s.oauth, ...patch } }));
  }

  async #savePending(patch: Partial<PendingSignIn>): Promise<void> {
    await setSecrets(this.id, s => {
      const pending = { ...(s.oauth?.pending ?? { state: '', startedAt: Date.now() }), ...patch };
      return { ...s, oauth: { ...s.oauth, pending } };
    });
  }

  /**
   * The registered client, unless it was registered for another redirect address: an unpacked extension loaded from
   * another folder has another ID, and the server would refuse every sign-in. Such a client is forgotten, so the SDK
   * registers again for the current address.
   */
  async clientInformation() {
    const client = (await this.#oauth()).client as { redirect_uris?: unknown } | undefined;
    const uris = client?.redirect_uris;
    if (Array.isArray(uris) && uris.length && !uris.includes(this.redirectUrl)) {
      await this.#save({ client: undefined });
      return undefined as never;
    }
    return client as never;
  }
  async saveClientInformation(client: unknown) {
    await this.#save({ client: client as Record<string, unknown> });
  }
  async tokens() {
    return (await this.#oauth()).tokens as never;
  }
  async saveTokens(tokens: unknown) {
    await this.#save({ tokens: tokens as Record<string, unknown> });
  }
  async discoveryState() {
    return (await this.#oauth()).discovery as never;
  }
  async saveDiscoveryState(state: unknown) {
    await this.#save({ discovery: state as Record<string, unknown> });
  }

  /** A new `state` for each sign-in, stored with the sign-in in progress. */
  async state(): Promise<string> {
    const state = randomToken();
    await this.#save({ pending: { state, startedAt: Date.now(), via: this.options.via } });
    return state;
  }

  async saveCodeVerifier(verifier: string) {
    await this.#savePending({ verifier });
  }
  async codeVerifier() {
    const v = (await this.#oauth()).pending?.verifier;
    if (!v) throw new Error('No sign-in is in progress.');
    return v;
  }

  /** The resource indicator, always sent: the metadata's own value (checked), else the server's canonical URL. */
  async validateResourceURL(serverUrl: string | URL, resource?: string): Promise<URL | undefined> {
    if (resource) {
      if (!checkResourceAllowed({ requestedResource: serverUrl, configuredResource: resource }))
        throw new Error(`The server's metadata names another resource (${resource}); Wren will not sign in to it.`);
      // Sent verbatim: a URL object would add a slash to a bare origin, which exact-match servers refuse.
      return resource as unknown as URL;
    }
    return canonicalResource(serverUrl) as unknown as URL;
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (scope === 'all')
      return this.#save({ tokens: undefined, client: undefined, pending: undefined, discovery: undefined });
    if (scope === 'tokens') return this.#save({ tokens: undefined });
    if (scope === 'client') return this.#save({ client: undefined });
    if (scope === 'verifier') return this.#save({ pending: undefined });
    return this.#save({ discovery: undefined });
  }

  /** Forgets the sign-in in progress, once it is finished or given up. */
  async clearPending(): Promise<void> {
    await this.#save({ pending: undefined });
  }

  async redirectToAuthorization(url: URL): Promise<void> {
    if (!this.interactive) throw new NeedsAuth();
    const stored = await this.#oauth();
    const metadata = (stored.discovery?.authorizationServerMetadata ?? {}) as {
      issuer?: string;
      code_challenge_methods_supported?: string[];
      authorization_response_iss_parameter_supported?: boolean;
    };
    // PKCE S256 is required: metadata that does not offer it (or no metadata at all) is refused.
    if (!metadata.code_challenge_methods_supported?.includes('S256')) {
      await this.clearPending();
      throw new Error(
        "The service's sign-in server does not say it supports PKCE (S256), which MCP requires. Wren does not sign in to it.",
      );
    }
    this.authorizing = true;
    this.onAuthorizing?.();
    let redirected: string | undefined;
    try {
      redirected = await this.identity.launch(url.toString());
    } catch (error) {
      const message = String((error as Error)?.message ?? error);
      // Nothing came back: the sign-in in progress is dropped, and the next Connect starts a new one.
      await this.clearPending();
      if (/did not approve|closed|cancel/i.test(message)) throw new NeedsAuth(SIGN_IN_CLOSED);
      throw new Error(message);
    } finally {
      this.authorizing = false;
      this.onAuthorizing?.();
    }
    if (!redirected) {
      await this.clearPending();
      throw new NeedsAuth(SIGN_IN_CLOSED);
    }
    const back = new URL(redirected);
    const pending = (await this.#oauth()).pending;
    const sentState = url.searchParams.get('state');
    if (!sentState || !pending || pending.state !== sentState || back.searchParams.get('state') !== sentState) {
      await this.clearPending();
      throw new Error('Sign-in failed: the reply did not match the sign-in Wren started (state).');
    }
    const iss = back.searchParams.get('iss');
    if (iss !== null ? iss !== metadata.issuer : metadata.authorization_response_iss_parameter_supported) {
      await this.clearPending();
      throw new Error('Sign-in failed: the reply came from another authorization server (iss).');
    }
    const error = back.searchParams.get('error');
    if (error) {
      await this.clearPending();
      // The user pressed Cancel or Deny on the service's page: as if the window was closed.
      if (error === 'access_denied') throw new NeedsAuth(SIGN_IN_CLOSED);
      throw new Error(`Sign-in failed: ${back.searchParams.get('error_description') ?? error}`);
    }
    const code = back.searchParams.get('code');
    if (!code) throw new Error('Sign-in returned no code.');
    this.code = code;
    // Kept until the token request is done: a restart in between finishes the sign-in without asking again.
    await this.#savePending({ code });
  }
}

/** The sign-in in progress whose code came back, if it is recent enough to finish. */
export async function pendingCode(id: string): Promise<PendingSignIn | null> {
  const pending = (await getSecrets(id)).oauth?.pending;
  if (!pending?.code || !pending.verifier) return null;
  if (Date.now() - pending.startedAt > PENDING_MAX_MS) return null;
  return pending;
}

const memoryLocks = new Map<string, Promise<unknown>>();

/** Runs `task` alone for `key`: across the extension's contexts with Web Locks, else within this one. */
export async function withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;
  if (locks?.request) return locks.request(key, task) as Promise<T>;
  const previous = memoryLocks.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.catch(() => undefined);
  memoryLocks.set(key, tail);
  try {
    return await run;
  } finally {
    if (memoryLocks.get(key) === tail) memoryLocks.delete(key);
  }
}

function bodyParams(body: unknown): URLSearchParams | null {
  if (body instanceof URLSearchParams) return body;
  if (typeof body === 'string') return new URLSearchParams(body);
  return null;
}

/** Access tokens a server answered 401 to, newest last: only these are worth spending a refresh token on. */
const rejected: string[] = [];
const REJECTED_MAX = 50;

function bearerOf(init: RequestInit | undefined): string | undefined {
  const header = new Headers(init?.headers).get('authorization');
  return /^Bearer (.+)$/i.exec(header ?? '')?.[1];
}

/**
 * A fetch for one connector's transport that runs token refreshes one at a time per token endpoint. A refresh that
 * waited while another one rotated the token gets the new tokens instead of sending the spent refresh token, and the
 * new tokens are stored before the lock is let go. Requests sent at the same time with the same expired access token
 * each get a 401 and each ask for a refresh, some only after the first one stored new tokens: the server rejected the
 * old access token, not the new one, so those get the new tokens too and the refresh token is rotated once.
 */
export function refreshOnce(id: string, base: FetchLike = (input, init) => fetch(input, init)): FetchLike {
  return async (input, init) => {
    const params = init?.method === 'POST' ? bodyParams(init.body) : null;
    if (params?.get('grant_type') !== 'refresh_token') {
      const response = await base(input, init);
      const bearer = response.status === 401 ? bearerOf(init) : undefined;
      if (bearer && !rejected.includes(bearer)) {
        rejected.push(bearer);
        if (rejected.length > REJECTED_MAX) rejected.shift();
      }
      return response;
    }
    const endpoint = new URL(String(input instanceof Request ? input.url : input));
    return withLock(`wren-oauth-refresh:${endpoint.origin}${endpoint.pathname}`, async () => {
      const stored = (await getSecrets(id)).oauth?.tokens as Record<string, unknown> | undefined;
      const sent = params.get('refresh_token');
      const current = typeof stored?.access_token === 'string' && !rejected.includes(stored.access_token);
      if (stored?.access_token && stored.refresh_token && (stored.refresh_token !== sent || current)) {
        // The issuer is kept with the secrets, not sent back to the caller.
        const tokens: Record<string, unknown> = { ...stored };
        delete tokens.issuer;
        return new Response(JSON.stringify(tokens), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      const response = await base(input, init);
      if (!response.ok) return response;
      const text = await response.text();
      try {
        const tokens = JSON.parse(text) as Record<string, unknown>;
        if (typeof tokens.access_token === 'string') {
          await setSecrets(id, s => ({
            ...s,
            oauth: {
              ...s.oauth,
              tokens: {
                ...tokens,
                refresh_token: tokens.refresh_token ?? stored?.refresh_token,
                issuer: stored?.issuer,
              },
            },
          }));
        }
      } catch {
        // Not JSON: the SDK reports it.
      }
      return new Response(text, { status: response.status, headers: response.headers });
    });
  };
}

/**
 * Revokes a sign-in at the authorization server (RFC 7009), when its metadata names a revocation endpoint: the refresh
 * token, which ends the whole grant at servers that tie the access tokens to it, then the access token. Best effort and
 * bounded: signing out has already forgotten the tokens here, whatever the server answers.
 */
export async function revokeTokens(
  oauth: ConnectorSecrets['oauth'],
  base: FetchLike = (input, init) => fetch(input, init),
): Promise<number> {
  const metadata = (oauth?.discovery?.authorizationServerMetadata ?? {}) as { revocation_endpoint?: string };
  const client = (oauth?.client ?? {}) as {
    client_id?: string;
    client_secret?: string;
    token_endpoint_auth_method?: string;
  };
  const tokens = (oauth?.tokens ?? {}) as { access_token?: string; refresh_token?: string };
  if (!metadata.revocation_endpoint || !client.client_id) return 0;
  let revoked = 0;
  const pairs: Array<[string | undefined, string]> = [
    [tokens.refresh_token, 'refresh_token'],
    [tokens.access_token, 'access_token'],
  ];
  for (const [token, hint] of pairs) {
    if (!token) continue;
    const body = new URLSearchParams({ token, token_type_hint: hint });
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
    if (client.client_secret && client.token_endpoint_auth_method === 'client_secret_basic') {
      headers.authorization = `Basic ${btoa(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`)}`;
    } else {
      body.set('client_id', client.client_id);
      if (client.client_secret) body.set('client_secret', client.client_secret);
    }
    try {
      const response = await base(metadata.revocation_endpoint, {
        method: 'POST',
        headers,
        body: body.toString(),
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) revoked++;
    } catch {
      // Unreachable or refused: the tokens are forgotten here all the same.
    }
  }
  return revoked;
}
