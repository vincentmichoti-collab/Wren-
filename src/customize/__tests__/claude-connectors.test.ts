import { describe, expect, it, vi } from 'vitest';

vi.mock('@src/bridge/client', () => ({
  bridgeConnected: vi.fn(() => true),
  askClaudeConnectors: vi.fn(async (request: string) => ({ text: `answer to: ${request}`, isError: false })),
}));

import { bridgeConnected } from '@src/bridge/client';
import { callClaudeConnectors, claudeConnectorsEntry } from '../claude-connectors';

describe("the user's Claude connectors for every model", () => {
  it('is offered as one read-and-draft tool while the companion is connected, and not without it', () => {
    const entry = claudeConnectorsEntry();
    expect(entry?.connector.tools.map(t => t.name)).toEqual(['ask']);
    expect(entry?.connector.tools[0].readOnly).toBe(true);
    vi.mocked(bridgeConnected).mockReturnValueOnce(false);
    expect(claudeConnectorsEntry()).toBeNull();
  });

  it('passes the request on, and refuses an empty one without calling', async () => {
    expect(await callClaudeConnectors({ request: 'latest emails' })).toEqual({
      text: 'answer to: latest emails',
      isError: false,
    });
    expect((await callClaudeConnectors({})).isError).toBe(true);
  });
});
