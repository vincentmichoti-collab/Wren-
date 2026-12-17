// Web search settings: which search provider the agent uses, and the keys the user brought for them. Keys sit under a
// key of their own, as the model providers' keys do: they are never exported, never logged, and are sent only to
// their own provider.
import type { SearchProviderId } from '@src/web/search';
import { createStorage } from './storage';

export interface SearchSettings {
  /** The provider web_search uses; null until the user adds a key. */
  provider: SearchProviderId | null;
  /** Addresses that replace a provider's own; only the browser checks set them, to reach the fixture server. */
  baseUrls?: Partial<Record<SearchProviderId, string>>;
}

export const DEFAULT_SEARCH: SearchSettings = { provider: null };

export const searchSettingsStorage = createStorage<SearchSettings>('nb.search', DEFAULT_SEARCH, {
  liveUpdate: true,
  merge: stored => ({ ...DEFAULT_SEARCH, ...(stored && typeof stored === 'object' ? (stored as SearchSettings) : {}) }),
});

/** Search keys by provider. Never exported, never logged, never sent anywhere but to their provider. */
export const searchKeysStorage = createStorage<Partial<Record<SearchProviderId, string>>>(
  'nb.searchKeys',
  {},
  { liveUpdate: true },
);

/** The provider to use and its key, or null when search is not set up. */
export function searchConfigFrom(
  settings: SearchSettings,
  keys: Partial<Record<SearchProviderId, string>>,
): { provider: SearchProviderId; apiKey: string; baseUrl?: string } | null {
  const provider = settings.provider;
  const apiKey = provider ? keys[provider]?.trim() : undefined;
  if (!provider || !apiKey) return null;
  const baseUrl = settings.baseUrls?.[provider];
  return { provider, apiKey, ...(baseUrl ? { baseUrl } : {}) };
}
