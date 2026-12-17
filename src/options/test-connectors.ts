// For the connector sign-in UI check, in autorun builds only (WXT_AUTORUN_URL set; normal builds skip it): when the
// check has set FIXTURE_CONNECTORS_KEY, the catalogue gets a card for the fixture server's OAuth-protected MCP server,
// and Chrome's sign-in window is replaced by one that follows the authorize redirect with fetch (a headless browser
// cannot show the window). `{ cancel: true }` in the key makes the next sign-in act as if the user closed the window.
import { FEATURED } from '@src/customize/featured';
import { mcpPorts } from '@src/customize/mcp';

export const FIXTURE_CONNECTORS_KEY = 'nb.test.fixtureConnectors';
export const FIXTURE_CONNECTOR_TITLE = 'Fixture sign-in';

export async function installConnectorFixtures(): Promise<void> {
  const origin = import.meta.env.WXT_AUTORUN_URL as string | undefined;
  if (!origin) return;
  const flag = (await chrome.storage.local.get(FIXTURE_CONNECTORS_KEY))[FIXTURE_CONNECTORS_KEY];
  if (!flag) return;
  FEATURED.unshift({
    key: 'featured:fixture-signin',
    name: 'fixture-signin',
    title: FIXTURE_CONNECTOR_TITLE,
    description: 'An MCP server behind OAuth sign-in, from the fixture server.',
    website: origin,
    remote: { transport: 'http', url: `${origin}/__mcp/oauth-legacy`, headers: [] },
  });
  mcpPorts.identity = {
    redirectUrl: () => `${origin}/__oauth/callback`,
    async launch(url) {
      const now = (await chrome.storage.local.get(FIXTURE_CONNECTORS_KEY))[FIXTURE_CONNECTORS_KEY] as
        { cancel?: boolean } | undefined;
      if (now?.cancel) {
        await chrome.storage.local.set({ [FIXTURE_CONNECTORS_KEY]: { ...now, cancel: false } });
        throw new Error('The user did not approve access.');
      }
      return (await fetch(url)).url;
    },
  };
}
