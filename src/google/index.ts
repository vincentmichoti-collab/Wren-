// Google Workspace as a run sees it: a connector entry that is not stored with the user's connectors (it has no MCP
// server), so it goes through the same naming, prompt, tool policy and approval as they do (src/customize/run.ts).
import type { Connector } from '@src/customize/types';
import { clientIdOf, googleStorage, serviceOn } from './auth';
import type { GoogleSettings } from './auth';
import { GOOGLE_TOOLS } from './tools';
import type { GoogleTool } from './tools';

export { callGoogleTool } from './tools';
export {
  clientIdOf,
  clientIdProblem,
  GoogleSignInNeeded,
  googleStorage,
  signInGoogle,
  signOutGoogle,
  googleRedirectUrl,
  serviceOn,
} from './auth';
export type { GoogleSettings, GoogleService } from './auth';

export const GOOGLE_CONNECTOR_ID = 'builtin-google';
export const GOOGLE_NAME = 'Google Workspace';

/** The tools of the services the user turned on. */
export function googleTools(settings: GoogleSettings): GoogleTool[] {
  return GOOGLE_TOOLS.filter(t => serviceOn(settings, t.service));
}

/** The connector a run gets for Google, or why it is missing, or null when the user has not turned Google on. */
export async function googleRunEntry(): Promise<{ connector: Connector } | { unavailable: string } | null> {
  const settings = await googleStorage.get();
  if (!settings.enabled || !clientIdOf(settings)) return null;
  if (!settings.account) return { unavailable: 'needs sign-in' };
  const at = new Date(0).toISOString();
  return {
    connector: {
      id: GOOGLE_CONNECTOR_ID,
      name: GOOGLE_NAME,
      description: 'Gmail, Sheets, Docs, Drive and Calendar through Google’s own APIs.',
      config: { transport: 'http', url: 'https://www.googleapis.com/' },
      enabled: true,
      source: { kind: 'created', label: 'Built in' },
      toolPolicies: settings.policies ?? {},
      tools: googleTools(settings),
      installedAt: at,
      updatedAt: at,
    },
  };
}

/** "Always allow" on a Google tool's card: kept with the Google settings. */
export async function allowGoogleTool(tool: string): Promise<void> {
  await googleStorage.set(s => ({ ...s, policies: { ...(s.policies ?? {}), [tool]: 'allow' } }));
}
