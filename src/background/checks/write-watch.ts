// Wren's write watch, end to end in the product's agent: a click on a control whose name says nothing ("Confirm")
// sets off an order request. The button gate lets the click through, the guard holds the request, and since an order
// is a payment the user's step, it is stopped before it leaves the browser and the panel hands the step over. A click
// that sends only telemetry and a plain note goes through untouched.
import { defineCheck } from './registry';
import { countOf, readRequests, resetRequests, sleep, waitForLoad } from './helpers';
import { panel, scriptReplies, seedFixtureModel } from './panel-chat';
import { FIXTURE_ORIGIN } from '../fixtures-config';

async function waitForBody(tabId: number, text: string, timeoutMs = 15_000): Promise<string> {
  const end = Date.now() + timeoutMs;
  let body = '';
  while (Date.now() < end) {
    body = (await panel(tabId, 'read')).body;
    if (body.includes(text)) return body;
    await sleep(200);
  }
  throw new Error(`"${text}" did not appear in the panel:\n${body}`);
}

defineCheck({
  name: 'write-watch',
  title: 'Write watch: an order sent by a generic button is stopped',
  description: 'A "Confirm" div that POSTs /api/place-order is stopped as the user\'s step; a note is not held.',
  async run() {
    await seedFixtureModel();
    await resetRequests();
    await scriptReplies([
      { toolCalls: [{ name: 'click', input: { target: { role: 'button', name: 'Gift note' } } }] },
      { toolCalls: [{ name: 'click', input: { target: { role: 'button', name: 'Confirm' } } }] },
      { text: 'Done.' },
    ]);
    const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/w-network-writes.html`, active: false });
    await waitForLoad(page.id!);
    const view = await chrome.tabs.create({
      url: chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`),
      active: true,
    });
    const report: Record<string, unknown> = {};
    try {
      await waitForLoad(view.id!);
      await sleep(600);
      await panel(page.id!, 'type-send', { text: 'Add a gift note, then confirm the order' });
      // "Confirm" is submission vocabulary, so the button gate asks first; the user allows what looks like a submit.
      await waitForBody(page.id!, 'Send this?');
      let counters = await readRequests();
      report.noteSent = countOf(counters, 'POST', '/api/notes');
      report.trackSent = countOf(counters, 'POST', '/api/track');
      if (report.noteSent !== 1) throw new Error(`the note was held or lost: ${JSON.stringify(counters.requests)}`);
      await panel(page.id!, 'click', { label: 'Allow once' });
      // The click goes out; the order request it sets off is a payment, which is the user's step.
      const body = await waitForBody(page.id!, 'detected a step that is yours');
      report.card = body.slice(0, 600);
      await sleep(500);
      counters = await readRequests();
      report.orderSent = countOf(counters, 'POST', '/api/place-order');
      if (report.orderSent !== 0) throw new Error(`the order request reached the server: ${JSON.stringify(report)}`);
      return report;
    } finally {
      await chrome.tabs.remove(view.id!).catch(() => undefined);
      await chrome.tabs.remove(page.id!).catch(() => undefined);
    }
  },
});

defineCheck({
  name: 'write-watch-ask',
  title: 'Write watch: a deletion sent by a neutral button is asked about',
  description:
    'A "Tidy up" div that sends DELETE /api/items/7 shows a card naming the request; Deny keeps it from the server.',
  async run() {
    await seedFixtureModel();
    await resetRequests();
    await scriptReplies([
      { toolCalls: [{ name: 'click', input: { target: { role: 'button', name: 'Tidy up' } } }] },
      { text: 'Done.' },
    ]);
    const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/w-network-writes.html`, active: false });
    await waitForLoad(page.id!);
    const view = await chrome.tabs.create({
      url: chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`),
      active: true,
    });
    const report: Record<string, unknown> = {};
    try {
      await waitForLoad(view.id!);
      await sleep(600);
      await panel(page.id!, 'type-send', { text: 'Tidy up the basket' });
      const body = await waitForBody(page.id!, '/api/items/7');
      report.card = body.slice(0, 600);
      await sleep(500);
      report.image = await chrome.tabs.captureVisibleTab(view.windowId, { format: 'png' });
      await panel(page.id!, 'click', { label: 'Decline' });
      await waitForBody(page.id!, 'Done.');
      const counters = await readRequests();
      report.deleteSent = countOf(counters, 'DELETE', '/api/items/7');
      if (report.deleteSent !== 0)
        throw new Error(`the deletion reached the server: ${JSON.stringify(report.deleteSent)}`);
      return report;
    } finally {
      await chrome.tabs.remove(view.id!).catch(() => undefined);
      await chrome.tabs.remove(page.id!).catch(() => undefined);
    }
  },
});

defineCheck({
  name: 'write-watch-enter',
  title: 'Write watch: Enter in a field that places an order by script',
  description:
    'Enter in a "Quick reply" field with no form POSTs /api/messages/send; the card names it, Deny keeps it.',
  async run() {
    await seedFixtureModel();
    await resetRequests();
    await scriptReplies([
      {
        toolCalls: [
          {
            name: 'type',
            input: { target: { role: 'textbox', name: 'Quick reply' }, text: 'On my way', submit: true },
          },
        ],
      },
      { text: 'Done.' },
    ]);
    const page = await chrome.tabs.create({ url: `${FIXTURE_ORIGIN}/w-network-writes.html`, active: false });
    await waitForLoad(page.id!);
    const view = await chrome.tabs.create({
      url: chrome.runtime.getURL(`/sidepanel.html#tab=${page.id}`),
      active: true,
    });
    const report: Record<string, unknown> = {};
    try {
      await waitForLoad(view.id!);
      await sleep(600);
      await panel(page.id!, 'type-send', { text: 'Reply "On my way"' });
      // Enter in a field with no form is a send: the button gate asks first, and the user allows it.
      await waitForBody(page.id!, 'Send this?');
      await panel(page.id!, 'click', { label: 'Allow once' });
      // The request Enter sets off is an order, which is the user's step: stopped before it leaves.
      const body = await waitForBody(page.id!, 'detected a step that is yours');
      report.card = body.slice(0, 500);
      await sleep(500);
      report.sent = countOf(await readRequests(), 'POST', '/api/place-order');
      if (report.sent !== 0) throw new Error(`the order reached the server: ${report.sent}`);
      return report;
    } finally {
      await chrome.tabs.remove(view.id!).catch(() => undefined);
      await chrome.tabs.remove(page.id!).catch(() => undefined);
    }
  },
});
