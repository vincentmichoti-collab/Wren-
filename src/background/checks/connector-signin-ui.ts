// The sign-in a person does in Settings → Customize → Connectors, with the fixture server's OAuth-protected MCP server as
// a catalogue card (src/options/test-connectors.ts adds it, and stands in for Chrome's sign-in window, in autorun builds).
//
// One click on the card adds it and opens sign-in. The first time the window is closed: the card says it needs sign-in
// and offers Connect, not a dead end. Connect signs in, and the card shows it connected with its tools. Last, a
// "connecting" state left behind by a page closed mid sign-in offers Connect again after a reload instead of staying stuck.
import { defineCheck } from './registry';
import { sleep, waitForLoad } from './helpers';
import { FIXTURE_ORIGIN } from '../fixtures-config';
import { customizeStorage, removeConnector, statusStorage } from '@src/customize/store';
import type { Connector, ConnectorStatus } from '@src/customize/types';
import { SIGN_IN_CLOSED } from '@src/customize/oauth';
import { FIXTURE_CONNECTORS_KEY, FIXTURE_CONNECTOR_TITLE } from '@src/options/test-connectors';

const options = (op: string, extra: Record<string, unknown> = {}) =>
  chrome.runtime.sendMessage({ nbTest: 'options', op, ...extra }) as Promise<{ ok: boolean; body?: string }>;

async function fixtureConnector(): Promise<Connector | undefined> {
  return (await customizeStorage.get()).connectors.find(
    c => c.config.transport !== 'stdio' && c.config.url.endsWith('/__mcp/oauth-legacy'),
  );
}

/** Waits until the fixture connector exists and has a state other than connecting, recorded after `since`. */
async function settled(
  since: number,
  timeoutMs = 20_000,
): Promise<{ connector?: Connector; status?: ConnectorStatus }> {
  const end = Date.now() + timeoutMs;
  let connector: Connector | undefined;
  let status: ConnectorStatus | undefined;
  while (Date.now() < end) {
    connector = await fixtureConnector();
    status = connector ? (await statusStorage.get())[connector.id] : undefined;
    if (status && status.state !== 'connecting' && Date.parse(status.checkedAt) >= since) break;
    await sleep(200);
  }
  return { connector, status };
}

defineCheck({
  name: 'connector-signin-ui',
  title: 'Connectors: one click on a catalogue card signs in',
  description:
    'A catalogue card adds the connector and opens sign-in; a closed window leaves Connect on the card; Connect signs in and the card shows Connected.',
  async run() {
    for (const c of (await customizeStorage.get()).connectors)
      if (c.config.transport !== 'stdio' && c.config.url.endsWith('/__mcp/oauth-legacy')) await removeConnector(c.id);
    await fetch(`${FIXTURE_ORIGIN}/__oauth/legacy/reset`, { method: 'POST' });
    // The first sign-in window is closed by the user.
    await chrome.storage.local.set({ [FIXTURE_CONNECTORS_KEY]: { cancel: true } });
    const tab = await chrome.tabs.create({
      url: chrome.runtime.getURL('/options.html#customize?tab=connectors'),
      active: true,
    });
    const report: Record<string, unknown> = {};
    try {
      await waitForLoad(tab.id!);
      await sleep(1500);
      const clickedAt = Date.now();
      const clicked = await options('click', { label: `Add ${FIXTURE_CONNECTOR_TITLE}` });
      report.cardClicked = clicked.ok;
      const closed = await settled(clickedAt);
      await sleep(300);
      const afterClose = (await options('read')).body ?? '';
      report.closedWindow = {
        state: closed.status?.state,
        error: closed.status?.error,
        saysNeedsSignIn: afterClose.includes('Needs sign-in'),
        offersConnect: /(^|\n)Connect(\n|$)/.test(afterClose),
      };

      // Connect, from the card's button (or the sheet that opened with the error): signs in.
      const connectAt = Date.now();
      const connectClicked = await options('click', { label: 'Connect' });
      const connected = await settled(connectAt);
      await sleep(300);
      const afterConnect = (await options('read')).body ?? '';
      const server = (await (await fetch(`${FIXTURE_ORIGIN}/__oauth/legacy/state`)).json()) as {
        authorizations: number;
        codeGrants: number;
      };
      report.connect = {
        clicked: connectClicked.ok,
        state: connected.status?.state,
        error: connected.status?.error,
        tools: connected.connector?.tools.map(t => t.name),
        showsConnected: afterConnect.includes('Connected'),
        authorizations: server.authorizations,
        codeGrants: server.codeGrants,
      };
      const image = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });

      // A "connecting" state left behind by a closed page: after a reload, the card offers to connect again.
      const id = connected.connector!.id;
      await statusStorage.set(all => ({
        ...all,
        [id]: { ...all[id], state: 'connecting', checkedAt: new Date(Date.now() - 5 * 60_000).toISOString() },
      }));
      await chrome.tabs.reload(tab.id!);
      await waitForLoad(tab.id!);
      await sleep(1500);
      const leftBehind = (await options('read')).body ?? '';
      report.leftConnecting = { offersReconnect: /(^|\n)Reconnect(\n|$)/.test(leftBehind) };

      const ok =
        clicked.ok &&
        closed.status?.state === 'needs-auth' &&
        closed.status.error === SIGN_IN_CLOSED &&
        (report.closedWindow as { offersConnect: boolean }).offersConnect &&
        connected.status?.state === 'connected' &&
        !!connected.connector?.tools.some(t => t.name === 'echo') &&
        afterConnect.includes('Connected') &&
        server.authorizations === 1 &&
        server.codeGrants === 1 &&
        (report.leftConnecting as { offersReconnect: boolean }).offersReconnect;
      if (!ok)
        throw new Error(
          JSON.stringify(
            { ...report, afterClose: afterClose.slice(0, 1200), leftBehind: leftBehind.slice(0, 1200) },
            null,
            1,
          ),
        );
      return { ...report, image };
    } finally {
      await chrome.storage.local.remove(FIXTURE_CONNECTORS_KEY);
      const c = await fixtureConnector();
      if (c) await removeConnector(c.id);
      await chrome.tabs.remove(tab.id!).catch(() => undefined);
    }
  },
});
