// web_search and research: the agent's tools for finding pages without opening tabs. web_search asks the search
// provider the user brought a key for and returns short results; research runs several questions at once, each in a
// worker that searches, reads the best pages and writes a short summary with a model, so only the summaries reach the
// main conversation. The extension runs both (src/extension/research.ts); this file only describes them to the model.
// A run has them only when a search provider and its key are set in Settings.
import type { AgentTool } from './tools';

export const WEB_SEARCH_TOOL: AgentTool = {
  name: 'web_search',
  source: 'agent',
  group: 'reading',
  description:
    'Search the web. Several queries run at once. Returns titles, addresses and snippets; read a result with read_url.',
  parameters: {
    type: 'object',
    properties: {
      queries: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5 },
      limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Results per query, default 5' },
    },
    required: ['queries'],
    additionalProperties: false,
  },
};

export const RESEARCH_TOOL: AgentTool = {
  name: 'research',
  source: 'agent',
  group: 'reading',
  description:
    'For questions that need several sources: 1-5 sub-questions are each searched, read and summarised in parallel, with sources. Faster than reading pages one by one.',
  parameters: {
    type: 'object',
    properties: {
      questions: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5 },
    },
    required: ['questions'],
    additionalProperties: false,
  },
};

/** The search tools, offered only when search is set up. */
export const SEARCH_TOOLS: readonly AgentTool[] = [WEB_SEARCH_TOOL, RESEARCH_TOOL];
export const SEARCH_TOOL_NAMES: ReadonlySet<string> = new Set(SEARCH_TOOLS.map(t => t.name));
