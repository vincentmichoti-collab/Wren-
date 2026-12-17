// read_url: the agent's fetch-first reader. It reads a public page over a plain request from the extension, with no
// tab and none of the user's cookies, which is faster and far cheaper than loading the page in a tab and observing it.
// The extension runs it (src/extension/read-url.ts); this file only describes it to the model. When the call carries a
// question and the user chose a fast model, that model answers it from the page, so the page text stays out of the
// main conversation.
import type { AgentTool } from './tools';

export const READ_URL_TOOL: AgentTool = {
  name: 'read_url',
  source: 'agent',
  group: 'reading',
  description:
    'Read a public page as text with a plain request: no tab, no cookies, much faster than a tab. Not for sign-in pages or pages you act on. Long pages come in parts: pass offset to read on. Give question to get only the answer from the page, not its text.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string' },
      offset: { type: 'integer', minimum: 0 },
      question: { type: 'string', description: 'What you need from the page' },
    },
    required: ['url'],
    additionalProperties: false,
  },
};
