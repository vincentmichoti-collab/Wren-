import { describe, expect, it } from 'vitest';
import { authUrl, parseRedirect } from '../auth';
import { docText, driveQuery, eventTime, fileId, mailText, rawMail, renderRows, GOOGLE_TOOLS } from '../tools';

const settings = {
  enabled: true,
  clientId: 'abc.apps.googleusercontent.com',
  services: { sheets: true, docs: false, drive: true, calendar: false },
};

describe('Google sign-in', () => {
  it('asks only for the services turned on, with the token flow and no secret', () => {
    const url = new URL(authUrl(settings, 'https://x.chromiumapp.org/google', 's1', false));
    expect(url.searchParams.get('response_type')).toBe('token');
    expect(url.searchParams.get('scope')).toContain('auth/spreadsheets');
    expect(url.searchParams.get('scope')).toContain('drive.readonly');
    expect(url.searchParams.get('scope')).not.toContain('documents');
    // Gmail, added later, is on for settings saved before it existed.
    expect(url.searchParams.get('scope')).toContain('gmail.readonly');
    expect(url.searchParams.has('client_secret')).toBe(false);
    expect(new URL(authUrl(settings, 'https://x/', 's', true)).searchParams.get('prompt')).toBe('none');
  });

  it('reads the token from the answer, and refuses a state that does not match', () => {
    const ok = parseRedirect('https://x.chromiumapp.org/google#access_token=T&expires_in=3599&state=s1', 's1');
    expect(ok).toEqual({ token: 'T', expiresIn: 3599, scopes: '' });
    expect(parseRedirect('https://x/#access_token=T&state=other', 's1')).toHaveProperty('error');
    expect(parseRedirect('https://x/#error=access_denied&state=s1', 's1')).toEqual({ error: 'access_denied' });
  });
});

describe('Google tools', () => {
  it('takes IDs and links', () => {
    expect(fileId('https://docs.google.com/spreadsheets/d/1EcSe7RgLlWlG-fpQc4h/edit#gid=0')).toBe(
      '1EcSe7RgLlWlG-fpQc4h',
    );
    expect(fileId('https://drive.google.com/open?id=1AbCdEfGhIjK')).toBe('1AbCdEfGhIjK');
    expect(() => fileId('not an id')).toThrow();
  });

  it('renders rows with their numbers, and documents as text', () => {
    expect(renderRows('Sheet1!A3:B4', [['a', 1], ['b']])).toBe('Sheet1!A3:B4:\n3\ta\t1\n4\tb');
    expect(
      docText([
        { paragraph: { elements: [{ textRun: { content: 'Hello\n' } }] } },
        {
          table: {
            tableRows: [
              {
                tableCells: [
                  { content: [{ paragraph: { elements: [{ textRun: { content: 'x\n' } }] } }] },
                  { content: [] },
                ],
              },
            ],
          },
        },
      ]),
    ).toBe('Hello\nx | \n');
  });

  it('escapes Drive queries, and tells all-day dates from times', () => {
    expect(driveQuery("Bob's plan", 'sheet')).toBe(
      String.raw`trashed = false and (name contains 'Bob\'s plan' or fullText contains 'Bob\'s plan') and mimeType = 'application/vnd.google-apps.spreadsheet'`,
    );
    expect(eventTime('2026-12-05')).toEqual({ date: '2026-12-05' });
    expect(eventTime('2026-12-05T14:00:00+03:00')).toEqual({ dateTime: '2026-12-05T14:00:00+03:00' });
  });

  it('marks reads read-only and overwrites destructive', () => {
    const by = Object.fromEntries(GOOGLE_TOOLS.map(t => [t.name, t]));
    for (const read of ['sheets_read', 'sheets_info', 'docs_read', 'drive_search', 'drive_read', 'calendar_list'])
      expect(by[read].readOnly).toBe(true);
    for (const write of [
      'sheets_write',
      'sheets_append',
      'sheets_create',
      'docs_append',
      'calendar_create',
      'calendar_delete',
    ])
      expect(by[write].readOnly).toBeFalsy();
    expect(by.sheets_write.destructive && by.calendar_delete.destructive && by.docs_replace.destructive).toBe(true);
  });
});

describe('Gmail', () => {
  const b64url = (text: string) =>
    btoa(String.fromCharCode(...new TextEncoder().encode(text)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_');

  it('reads the plain text part, else the HTML part as text', () => {
    const plain = {
      mimeType: 'multipart/alternative',
      parts: [{ mimeType: 'text/plain', body: { data: b64url('Hi Ann – ok') } }],
    };
    expect(mailText(plain)).toBe('Hi Ann – ok');
    expect(mailText({ mimeType: 'text/html', body: { data: b64url('<p>One</p><b>Two</b>') } })).toBe('One\nTwo');
  });

  it('writes a UTF-8 message Gmail can take', () => {
    const raw = rawMail({ to: 'a@b.c', subject: 'Héllo', body: 'Body' });
    const text = new TextDecoder().decode(
      Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)),
    );
    expect(text).toContain('To: a@b.c');
    expect(text).toContain('Subject: =?UTF-8?B?');
    expect(text.endsWith('\r\n\r\nBody')).toBe(true);
    expect(GOOGLE_TOOLS.find(t => t.name === 'gmail_send')?.readOnly).toBeFalsy();
  });
});
