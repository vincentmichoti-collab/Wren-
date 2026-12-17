// What a run gets from the search and fast-model settings, built once at its start so its tool list stays the same:
// whether web_search and research are offered, how they run, and read_url's answer step. The fast model is resolved
// once, at the first call that needs it; a fast model that cannot be resolved leaves read_url returning the page text
// and research writing its summaries with the conversation's model.
import type { ResolvedModel } from '@src/agent/run';
import type { ContentSource } from '@src/browser-control';
import { searchConfigFrom, searchKeysStorage, searchSettingsStorage } from '@src/store/search';
import type { ModelRef } from '@src/store/types';
import { resolveModel } from './models';
import type { ExtractFn } from './read-url';
import { extractWith, research, webSearch } from './research';

export interface SearchTools {
  /** A provider and its key are set: the run offers web_search and research. */
  enabled: boolean;
  /** read_url's answer step; absent without a fast model. */
  extract?: ExtractFn;
  handles(tool: string): boolean;
  call(
    tool: string,
    args: Record<string, unknown>,
    context: { wrap: (text: string, source: ContentSource) => string; signal: AbortSignal },
  ): Promise<{ text: string; isError: boolean }>;
}

export async function searchTools(
  main: ResolvedModel,
  fastRef: ModelRef | null,
  blockedSites: () => readonly string[],
  deps: { resolve?: typeof resolveModel } = {},
): Promise<SearchTools> {
  const [settings, keys] = await Promise.all([
    searchSettingsStorage.get().catch(() => null),
    searchKeysStorage.get().catch(() => ({})),
  ]);
  const config = settings ? searchConfigFrom(settings, keys) : null;
  let fast: Promise<ResolvedModel | null> | null = null;
  const fastModel = () =>
    (fast ??= fastRef
      ? (deps.resolve ?? resolveModel)({ model: fastRef, reasoning: 'none' }).catch(() => null)
      : Promise.resolve(null));
  const extract: ExtractFn | undefined = fastRef
    ? async (input, signal) => {
        const model = await fastModel();
        return model ? extractWith(model)(input, signal) : '';
      }
    : undefined;
  return {
    enabled: !!config,
    ...(extract ? { extract } : {}),
    handles: tool => tool === 'web_search' || tool === 'research',
    async call(tool, args, { wrap, signal }) {
      if (!config) return { text: 'error UNAVAILABLE\nWeb search is not set up in Settings.', isError: true };
      if (tool === 'web_search') return webSearch(args, { config, wrap, signal });
      return research(args, {
        config,
        wrap,
        signal,
        model: (await fastModel()) ?? main,
        read: { blockedSites, wrap },
      });
    },
  };
}
