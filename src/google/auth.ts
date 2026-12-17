// Google Workspace, built in: Sheets, Docs, Drive and Calendar through Google's own APIs, with no MCP server between.
// Sign-in is Chrome's OAuth window (chrome.identity.launchWebAuthFlow) with the user's own OAuth client ID (Google
// does not let a client register itself), using the token flow: no client secret is needed or kept. The access token
// lives only in chrome.storage.session (memory, never exported or synced); when it expires it is renewed silently
// from the user's Google session in Chrome, and only a failed renewal asks the user to sign in again.
import { createStorage } from '@src/store/storage';
import type { ToolPolicy } from '@src/customize/types';
import { BRAND } from '@src/ui/brand';

export type GoogleService = 'gmail' | 'sheets' | 'docs' | 'drive' | 'calendar';
export const GOOGLE_SERVICES: GoogleService[] = ['gmail', 'sheets', 'docs', 'drive', 'calendar'];

export interface GoogleSettings {
  enabled: boolean;
  /** The OAuth client ID the user made in Google Cloud (a Web application client with Wren's redirect URI). */
  clientId?: string;
  services: Partial<Record<GoogleService, boolean>>;
  /** The signed-in account's address, once signed in; cleared on sign-out. */
  account?: string;
  /** Per-tool choices, as for connectors: a tool with none follows the default (reads run, writes follow the mode). */
  policies?: Record<string, ToolPolicy>;
  /** The last sign-in or renewal error, for Settings. */
  error?: string;
}

export const DEFAULT_GOOGLE: GoogleSettings = {
  enabled: false,
  services: { gmail: true, sheets: true, docs: true, drive: true, calendar: true },
};

export const googleStorage = createStorage<GoogleSettings>('nb.google', DEFAULT_GOOGLE, { liveUpdate: true });

export const SCOPES: Record<GoogleService, string> = {
  // Read mail, and write drafts and send: never delete mail for good.
  gmail: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose',
  sheets: 'https://www.googleapis.com/auth/spreadsheets',
  docs: 'https://www.googleapis.com/auth/documents',
  drive: 'https://www.googleapis.com/auth/drive.readonly',
  calendar: 'https://www.googleapis.com/auth/calendar.events',
};

/** Whether a service is on: a service added after the user saved their choices (Gmail) is on until turned off. */
export function serviceOn(settings: GoogleSettings, service: GoogleService): boolean {
  return settings.services?.[service] !== false;
}

/** The client ID sign-in uses: the user's own (advanced), else Wren's built-in one. */
export function clientIdOf(settings: GoogleSettings): string {
  return settings.clientId?.trim() || BRAND.googleClientId;
}

/** Why a pasted client ID cannot be one, or null: the commonest slip is pasting the redirect address. */
export function clientIdProblem(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) return 'redirect';
  if (!/\.apps\.googleusercontent\.com$/i.test(v)) return 'shape';
  return null;
}

/** The address Google sends the user back to; it must be listed in the OAuth client's authorized redirect URIs. */
export function googleRedirectUrl(): string {
  return chrome.identity.getRedirectURL('google');
}

const TOKEN_KEY = 'nb.google.token';

interface StoredToken {
  token: string;
  expiresAt: number;
  scopes: string;
}

/** The user must sign in (again) in Settings; nothing was sent. */
export class GoogleSignInNeeded extends Error {
  constructor(reason = 'Google needs the user to sign in (Settings → Customize → Connectors → Google Workspace).') {
    super(reason);
    this.name = 'GoogleSignInNeeded';
  }
}

function scopesOf(settings: GoogleSettings): string {
  return ['openid', 'email', ...GOOGLE_SERVICES.filter(s => serviceOn(settings, s)).map(s => SCOPES[s])].join(' ');
}

async function readToken(): Promise<StoredToken | null> {
  const got = await chrome.storage.session.get(TOKEN_KEY).catch(() => ({}) as Record<string, unknown>);
  return (got[TOKEN_KEY] as StoredToken | undefined) ?? null;
}

export async function forgetToken(): Promise<void> {
  await chrome.storage.session.remove(TOKEN_KEY).catch(() => undefined);
}

/** The authorization address for the token flow; `silent` asks Google not to show anything (prompt=none). */
export function authUrl(settings: GoogleSettings, redirect: string, state: string, silent: boolean): string {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', clientIdOf(settings));
  url.searchParams.set('redirect_uri', redirect);
  url.searchParams.set('response_type', 'token');
  url.searchParams.set('scope', scopesOf(settings));
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', state);
  if (silent) url.searchParams.set('prompt', 'none');
  else url.searchParams.set('prompt', 'consent select_account');
  if (settings.account) url.searchParams.set('login_hint', settings.account);
  return url.toString();
}

/** The token, its lifetime and the state from the address Google sent back, or the error it gave. */
export function parseRedirect(
  redirected: string,
  state: string,
): { token: string; expiresIn: number; scopes: string } | { error: string } {
  const hash = new URL(redirected).hash.replace(/^#/, '');
  const params = new URLSearchParams(hash || new URL(redirected).search.replace(/^\?/, ''));
  if (params.get('error')) return { error: params.get('error_description') ?? params.get('error')! };
  if (params.get('state') !== state) return { error: 'the sign-in answer did not match the request' };
  const token = params.get('access_token');
  if (!token) return { error: 'Google sent no token' };
  return { token, expiresIn: Number(params.get('expires_in') ?? 3600), scopes: params.get('scope') ?? '' };
}

let renewing: Promise<string> | null = null;

async function flow(settings: GoogleSettings, interactive: boolean): Promise<string> {
  if (!clientIdOf(settings)) throw new GoogleSignInNeeded('Enter your Google OAuth client ID first.');
  if (settings.clientId && clientIdProblem(settings.clientId)) {
    throw new GoogleSignInNeeded('The client ID is not valid: it ends in .apps.googleusercontent.com.');
  }
  const state = crypto.randomUUID();
  let redirected: string | undefined;
  try {
    redirected = await chrome.identity.launchWebAuthFlow({
      url: authUrl(settings, googleRedirectUrl(), state, !interactive),
      interactive,
      ...(interactive ? {} : { timeoutMsForNonInteractive: 8_000 }),
    } as chrome.identity.WebAuthFlowDetails);
  } catch (error) {
    throw new GoogleSignInNeeded(
      interactive
        ? `The Google sign-in window closed without signing in (${String((error as Error)?.message ?? error)}). If Google showed redirect_uri_mismatch, your client must list ${googleRedirectUrl()} under Authorized redirect URIs (see Advanced).`
        : `The hourly Google sign-in could not be renewed in the background (${String((error as Error)?.message ?? error).slice(0, 160)}). Sign in again once in Settings → Customize → Connectors.`,
    );
  }
  if (!redirected) throw new GoogleSignInNeeded();
  const answer = parseRedirect(redirected, state);
  if ('error' in answer) {
    if (interactive) throw new GoogleSignInNeeded(`Google refused the sign-in: ${answer.error}.`);
    throw new GoogleSignInNeeded(
      `Google did not renew the sign-in in the background (${answer.error}); it needs one click in Settings → Customize → Connectors.`,
    );
  }
  // A minute early, so a call never starts with a token about to expire.
  const stored: StoredToken = {
    token: answer.token,
    expiresAt: Date.now() + Math.max(answer.expiresIn - 60, 60) * 1000,
    scopes: scopesOf(settings),
  };
  await chrome.storage.session.set({ [TOKEN_KEY]: stored });
  return answer.token;
}

/**
 * A valid access token: the one in memory, or a new one from a silent renewal (one at a time). Throws
 * GoogleSignInNeeded when the user has to sign in in Settings.
 */
export async function googleToken(): Promise<string> {
  const settings = await googleStorage.get();
  if (!settings.account) throw new GoogleSignInNeeded();
  const stored = await readToken();
  if (stored && stored.expiresAt > Date.now() && stored.scopes === scopesOf(settings)) return stored.token;
  renewing ??= flow(settings, false).finally(() => {
    renewing = null;
  });
  return renewing;
}

/** Sign-in from Settings (a click): asks Google, keeps the account's address. */
export async function signInGoogle(): Promise<string> {
  const settings = await googleStorage.get();
  try {
    const token = await flow({ ...settings, account: undefined }, true);
    const info = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${token}` },
    }).then(r => (r.ok ? (r.json() as Promise<{ email?: string }>) : {}));
    const account = (info as { email?: string }).email ?? 'signed in';
    await googleStorage.set(s => ({ ...s, account, enabled: true, error: undefined }));
    return account;
  } catch (error) {
    await googleStorage.set(s => ({ ...s, error: String((error as Error)?.message ?? error) }));
    throw error;
  }
}

/** Signs out: forgets the token and the account, and revokes the token at Google. */
export async function signOutGoogle(): Promise<void> {
  const stored = await readToken();
  await forgetToken();
  await googleStorage.set(s => ({ ...s, account: undefined, error: undefined }));
  if (stored)
    // The token goes in the body, never in the address.
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: stored.token }).toString(),
    }).catch(() => undefined);
}
