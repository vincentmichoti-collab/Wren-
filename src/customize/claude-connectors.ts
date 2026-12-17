// The user's claude.ai connectors (Gmail, Drive, Calendar, Docs, Sheets, Slides) for every Wren model, the way Claude
// Code uses them: signed in once on claude.ai, no Google Cloud client, no sign-in in Wren. The companion's connector
// helper (Claude Code with only those connectors, on a fast model) does the request and answers with the data. It reads
// and drafts; sending, sharing and deleting are not offered, so they stay the user's step.
import { askClaudeConnectors, bridgeConnected } from '@src/bridge/client';
import type { Connector } from './types';

export const CLAUDE_CONNECTORS_ID = 'builtin-claude-connectors';
export const CLAUDE_CONNECTORS_NAME = 'Claude connectors';
export const CLAUDE_CONNECTORS_TOOL = 'ask';

/** The entry a run gets while the companion is connected, else null (nothing to offer). */
export function claudeConnectorsEntry(): { connector: Connector } | null {
  if (!bridgeConnected()) return null;
  const at = new Date(0).toISOString();
  return {
    connector: {
      id: CLAUDE_CONNECTORS_ID,
      name: CLAUDE_CONNECTORS_NAME,
      description: "Gmail, Drive, Calendar, Docs, Sheets and Slides through the user's Claude connectors.",
      config: { transport: 'http', url: 'https://claude.ai/' },
      enabled: true,
      source: { kind: 'created', label: 'Built in' },
      toolPolicies: {},
      tools: [
        {
          name: CLAUDE_CONNECTORS_TOOL,
          title: 'Gmail, Drive, Calendar, Docs, Sheets, Slides',
          description:
            "Do one request with the user's Gmail, Google Drive, Calendar, Docs, Sheets or Slides in plain words, e.g. " +
            '"the 5 latest unread emails: sender, subject, one-line gist" or "draft a reply to the last email from Dana ' +
            'saying …" or "create a Google Doc titled X with this text …". Returns the data. Reads and drafts only: ' +
            'sending, sharing and deleting stay the user’s step. Prefer this to opening those sites in a tab.',
          inputSchema: {
            type: 'object',
            properties: { request: { type: 'string', description: 'What to read, find, draft or create, in words.' } },
            required: ['request'],
          },
          readOnly: true,
        },
      ],
      installedAt: at,
      updatedAt: at,
    },
  };
}

export async function callClaudeConnectors(
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ text: string; isError: boolean }> {
  const request = typeof args.request === 'string' ? args.request.trim() : '';
  if (!request) return { text: 'error: say what to do in `request`.', isError: true };
  return askClaudeConnectors(request, signal);
}
