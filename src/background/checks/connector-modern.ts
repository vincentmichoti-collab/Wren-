// A connector to a Model Context Protocol server of revision 2026-07-28, end to end in the product's worker: it connects
// without the SDK's initialize handshake (which that server refuses), lists its tool, and the tool's result comes back.
import { defineCheck } from './registry';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { addConnector, remoteDraft } from '@src/customize/actions';
import { customizeStorage, removeConnector, statusStorage } from '@src/customize/store';
import { callConnectorTool } from '@src/customize/mcp';

defineCheck({
  name: 'connector-modern',
  title: 'Connectors: a 2026-07-28 server connects and runs a tool',
  description:
    'A fixture server of revision 2026-07-28 connects without the SDK handshake, lists its tool and answers a call.',
  async run() {
    const connector = await addConnector(
      remoteDraft({ name: 'Fixture modern', url: `${FIXTURE_ORIGIN}/__mcp/modern` }),
      'interactive',
    );
    const report: Record<string, unknown> = {};
    try {
      const status = (await statusStorage.get())[connector.id];
      report.state = status?.state;
      if (status?.state !== 'connected') throw new Error(`not connected: ${status?.error ?? status?.state}`);
      const saved = (await customizeStorage.get()).connectors.find(c => c.id === connector.id);
      report.tools = saved?.tools.map(t => t.name);
      if (!saved?.tools.some(t => t.name === 'echo'))
        throw new Error(`the echo tool was not listed: ${JSON.stringify(report.tools)}`);
      const result = await callConnectorTool(saved!, 'echo', { word: 'hello' }, undefined, { readOnly: true });
      report.result = result;
      if (!JSON.stringify(result).includes('echo: hello'))
        throw new Error(`the tool did not answer: ${JSON.stringify(result)}`);
      return report;
    } finally {
      await removeConnector(connector.id).catch(() => undefined);
    }
  },
});
