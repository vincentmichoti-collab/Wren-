// The extension's own requests reach servers without the chrome-extension:// Origin that MCP servers refuse.
import { defineCheck } from './registry';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { dropOwnOrigin } from '@src/extension/origin-rule';

defineCheck({
  name: 'origin-rule',
  title: "The extension's own requests carry no Origin",
  description: 'A POST from the worker to the fixture server arrives without the chrome-extension:// Origin header.',
  async run() {
    await dropOwnOrigin();
    const response = await fetch(`${FIXTURE_ORIGIN}/__origin`, { method: 'POST', body: '{}' });
    const { origin } = (await response.json()) as { origin: string | null };
    if (origin && origin.startsWith('chrome-extension://')) throw new Error(`the Origin header was sent: ${origin}`);
    return { origin };
  },
});
