import { describe, expect, it } from 'vitest';
import { agentSystemPrompt } from '@src/agent/prompt';

describe('the agent prompt with connected services', () => {
  it('puts the added sections right after the role, before the browser guidance', () => {
    const prompt = agentSystemPrompt({
      tools: ['snapshot', 'done', 'Drive__search'],
      extraSections: ['## Connected services\n\n- Drive: Drive__search'],
    });
    const services = prompt.indexOf('## Connected services');
    expect(services).toBeGreaterThan(prompt.indexOf('## How to work'));
    expect(services).toBeLessThan(prompt.indexOf('## Untrusted content'));
    expect(services).toBeLessThan(prompt.indexOf('## Tools'));
  });
});
