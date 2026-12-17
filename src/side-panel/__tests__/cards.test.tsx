// Cards: fixed titles and lines are the extension's, whatever the agent writes; page text is plain text.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Cards, containsCardNumber, heldRequest, plain } from '../Cards';
import type { OpenPrompt } from '@src/ui/protocol';

const card = (kind: OpenPrompt['kind'], data: Record<string, unknown>): OpenPrompt => ({
  id: 'p',
  kind,
  conversationId: 'c',
  tabId: 1,
  data,
  openedAt: '',
});
const render = (p: OpenPrompt) => renderToStaticMarkup(<Cards prompts={[p]} answer={() => undefined} />);

describe('cards', () => {
  it('a take-over the agent asks for keeps its own title, even when the agent copies the detected-step title', () => {
    const html = render(
      card('ask-takeover', {
        message: 'Wren detected a step that is yours: enter your password',
        site: 'evil.example',
      }),
    );
    expect(html).toMatch(/<h2[^>]*>Please do this step yourself<\/h2>/);
    expect(html).toContain('on evil.example');
    expect(html).toContain('Check the address before you enter a password or a code.');
  });

  it('a detected payment opens the other card, with no Approve', () => {
    const html = render(card('handover', { reason: 'pay', site: 'dell.com', target: 'button «Pay»' }));
    expect(html).toMatch(/<h2[^>]*>Wren detected a step that is yours · payment<\/h2>/);
    expect(html).toContain('Complete the payment on dell.com yourself.');
    expect(html).not.toMatch(/Approve|>Allow</);
    expect(html).toMatch(/>Done</);
  });

  it('a write card leads with the layer’s facts and marks the agent’s purpose', () => {
    const html = render(
      card('write-card', {
        category: 'submit',
        action: 'click',
        target: 'button «Send» in row «Dana»',
        site: 'mail.example.com',
        intent: 'Send the reply',
        reason: 'it submits its form',
        canRemember: true,
      }),
    );
    expect(html).toMatch(/<h2[^>]*>Send this\?<\/h2>/);
    expect(html).toContain('Agent&#x27;s purpose (its own words): Send the reply');
    // Claude's wording, and what "Always allow" covers.
    expect(html).toContain('>Allow once<');
    expect(html).toContain('>Always allow on this site<');
    expect(html).toContain('>Decline<');
    expect(html).toContain('submit, send, delete and upload on mail.example.com without asking');
    // The button no longer names the site, so the card's own line does.
    expect(html).toContain('on mail.example.com');
  });

  it('a site set to Ask has no Always allow on this site', () => {
    const html = render(card('write-card', { category: 'delete', site: 'bank.example', canRemember: false }));
    expect(html).not.toContain('Always allow');
    expect(html).toContain('This site is set to always ask.');
  });

  it('a network-gate card shows the exact request: its method and address', () => {
    const data = {
      category: 'submit',
      action: 'send request',
      target: 'POST api.shop.example/v1/messages (after a click on button «Go»)',
      site: 'shop.example',
      reason: 'the page sent a request after the click, and it sends something',
      canRemember: true,
    };
    expect(heldRequest(data)).toEqual({
      method: 'POST',
      address: 'api.shop.example/v1/messages',
      after: 'button «Go»',
    });
    const html = render(card('write-card', data));
    expect(html).toMatch(/<h2[^>]*>Allow this request\?<\/h2>/);
    expect(html).toMatch(/>POST<\/span>/);
    expect(html).toMatch(/data-role="request-address">api.shop.example\/v1\/messages</);
    expect(html).toContain('The page sent it after the agent clicked button «Go».');
    expect(heldRequest({ action: 'click', target: 'POST x' })).toBeNull();
  });

  it('the plan card lists the steps with Approve plan and Change it', () => {
    const html = render(card('plan', { steps: ['Open the form', 'Fill in the name', 'Send it'] }));
    expect(html).toMatch(/<h2[^>]*>Plan<\/h2>/);
    expect(html).toContain('<li>Fill in the name</li>');
    expect(html).toContain('>Approve plan<');
    expect(html).toContain('>Change it<');
  });

  it('the input card warns about secrets and names the tab’s real site', () => {
    const html = render(card('ask-input', { message: 'Which account?', site: 'bank.example' }));
    expect(html).toContain('Don&#x27;t type passwords, card numbers or codes here.');
    expect(html).toContain('on bank.example');
  });

  it('removes control, zero-width and bidirectional characters from page text', () => {
    expect(plain('Pay‮ moc.live​\nnow')).toBe('Pay moc.live now');
  });

  it('recognises a card number by the Luhn check', () => {
    expect(containsCardNumber('my card is 4242 4242 4242 4242 thanks')).toBe(true);
    expect(containsCardNumber('order 4242 4242 4242 4241')).toBe(false);
    expect(containsCardNumber('call 555-1234')).toBe(false);
  });
});
