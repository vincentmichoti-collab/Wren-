// The Google Workspace tools: one direct API request (or two) each, so a sheet edit is one call instead of twenty
// clicks in a page that draws its own grid. Reads are marked read-only and run without asking; writes go through the
// same approval as connector tools (src/customize/run.ts).
import { appliedSummary, looksLikeMarkdown, markdownToDocs } from './markdown-docs';
import type { ConnectorTool } from '@src/customize/types';
import { forgetToken, googleToken, GoogleSignInNeeded } from './auth';
import type { GoogleService } from './auth';

export interface GoogleTool extends ConnectorTool {
  service: GoogleService;
}

const RESULT_MAX = 40_000;

const str = (description: string) => ({ type: 'string', description });
const SHEET_ID = str('The spreadsheet: its ID or its docs.google.com link');
const DOC_ID = str('The document: its ID or its docs.google.com link');
const VALUES = {
  type: 'array',
  description: 'Rows of cells, such as [["Name","Age"],["Ann",42]]; text starting with = is a formula',
  items: { type: 'array', items: {} },
};

const schema = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const MAIL = {
  to: str('Recipients, comma-separated addresses'),
  subject: str('The subject'),
  body: str('The message, plain text'),
  cc: str('Copy to, comma-separated addresses'),
};

export const GOOGLE_TOOLS: GoogleTool[] = [
  {
    service: 'gmail',
    name: 'gmail_search',
    description:
      'Find emails in the user’s Gmail with Gmail search words (from:ann is:unread newer_than:2d); without words, the newest in the inbox. Returns sender, subject, date, a snippet and each message’s ID.',
    inputSchema: schema({ query: str('Gmail search words'), max: { type: 'integer', minimum: 1, maximum: 25 } }, []),
    readOnly: true,
  },
  {
    service: 'gmail',
    name: 'gmail_read',
    description: 'Read one email in full (headers and text), by its ID from gmail_search.',
    inputSchema: schema({ message: str('The message ID') }, ['message']),
    readOnly: true,
  },
  {
    service: 'gmail',
    name: 'gmail_draft',
    description: 'Save an email as a draft in the user’s Gmail, without sending it.',
    inputSchema: schema(MAIL, ['to', 'subject', 'body']),
  },
  {
    service: 'gmail',
    name: 'gmail_send',
    description: 'Send an email from the user’s Gmail.',
    inputSchema: schema(MAIL, ['to', 'subject', 'body']),
  },
  {
    service: 'sheets',
    name: 'sheets_info',
    description: "A spreadsheet's title and its sheets (tabs) with their sizes.",
    inputSchema: schema({ spreadsheet: SHEET_ID }, ['spreadsheet']),
    readOnly: true,
  },
  {
    service: 'sheets',
    name: 'sheets_read',
    description:
      'Read cells of a spreadsheet, as shown (formatted). Range in A1 notation, such as Sheet1!A1:D20 or A:C.',
    inputSchema: schema({ spreadsheet: SHEET_ID, range: str('A1 range, such as Sheet1!A1:D20') }, [
      'spreadsheet',
      'range',
    ]),
    readOnly: true,
  },
  {
    service: 'sheets',
    name: 'sheets_write',
    description:
      'Write cells of a spreadsheet, starting at the range’s top-left cell; overwrites what is there. Values are entered as if typed (numbers, dates, formulas).',
    inputSchema: schema(
      { spreadsheet: SHEET_ID, range: str('A1 range or start cell, such as Sheet1!A1'), values: VALUES },
      ['spreadsheet', 'range', 'values'],
    ),
    destructive: true,
  },
  {
    service: 'sheets',
    name: 'sheets_append',
    description: 'Add rows after the last row of a table in a spreadsheet (range names the table, such as Sheet1!A:D).',
    inputSchema: schema({ spreadsheet: SHEET_ID, range: str('The table, such as Sheet1!A:D'), values: VALUES }, [
      'spreadsheet',
      'range',
      'values',
    ]),
  },
  {
    service: 'sheets',
    name: 'sheets_create',
    description: 'Create a new spreadsheet in the user’s Drive, optionally with rows starting at A1. Returns its link.',
    inputSchema: schema({ title: str('Its title'), values: VALUES }, ['title']),
  },
  {
    service: 'docs',
    name: 'docs_read',
    description: 'Read the text of a Google Doc (tables as rows of cells).',
    inputSchema: schema({ document: DOC_ID }, ['document']),
    readOnly: true,
  },
  {
    service: 'docs',
    name: 'docs_create',
    description:
      'Create a new Google Doc in the user’s Drive, optionally with text. Write the text in Markdown (# headings, - bullets, 1. lists, **bold**, *italic*, [links](url)): it becomes real Docs formatting. Returns its link and what was formatted.',
    inputSchema: schema({ title: str('Its title'), text: str('Its text, in Markdown') }, ['title']),
  },
  {
    service: 'docs',
    name: 'docs_append',
    description:
      'Add text at the end of a Google Doc, in Markdown (# headings, - bullets, 1. lists, **bold**, *italic*, [links](url)): it becomes real Docs formatting. Returns what was formatted.',
    inputSchema: schema({ document: DOC_ID, text: str('The text to add, in Markdown; each line is a paragraph') }, [
      'document',
      'text',
    ]),
  },
  {
    service: 'docs',
    name: 'docs_replace',
    description: 'Replace every occurrence of a text in a Google Doc.',
    inputSchema: schema(
      {
        document: DOC_ID,
        find: str('The text to find'),
        replace: str('What to put instead (empty deletes it)'),
        match_case: { type: 'boolean' },
      },
      ['document', 'find', 'replace'],
    ),
    destructive: true,
  },
  {
    service: 'drive',
    name: 'drive_search',
    description:
      'Find files in the user’s Google Drive by words in their name or content; without words, the most recent files. Returns names, types, IDs and links.',
    inputSchema: schema(
      {
        query: str('Words to look for'),
        type: { type: 'string', enum: ['any', 'sheet', 'doc', 'slides', 'folder', 'pdf'] },
        max: { type: 'integer', minimum: 1, maximum: 50 },
      },
      [],
    ),
    readOnly: true,
  },
  {
    service: 'drive',
    name: 'drive_read',
    description:
      'Read a Drive file’s content as text: Docs and Slides as text, Sheets as CSV (first sheet), text files as they are; others give their details only.',
    inputSchema: schema({ file: str('The file: its ID or link') }, ['file']),
    readOnly: true,
  },
  {
    service: 'calendar',
    name: 'calendar_list',
    description:
      'List events of the user’s calendar between two times (default: the next 7 days), optionally matching words.',
    inputSchema: schema(
      {
        from: str('Start, ISO date or date-time (default now)'),
        to: str('End, ISO date or date-time (default 7 days later)'),
        query: str('Words to match'),
        max: { type: 'integer', minimum: 1, maximum: 100 },
      },
      [],
    ),
    readOnly: true,
  },
  {
    service: 'calendar',
    name: 'calendar_create',
    description:
      'Create an event in the user’s primary calendar. Times are ISO date-times with offset (2026-12-05T14:00:00+03:00), or dates (2026-12-05) for all-day events. Guests are not emailed.',
    inputSchema: schema(
      {
        title: str('The event’s title'),
        start: str('Start'),
        end: str('End'),
        description: str('Details'),
        location: str('Where'),
        guests: { type: 'array', items: { type: 'string' }, description: 'Guests’ email addresses' },
      },
      ['title', 'start', 'end'],
    ),
  },
  {
    service: 'calendar',
    name: 'calendar_delete',
    description: 'Delete an event from the user’s primary calendar, by its ID (from calendar_list).',
    inputSchema: schema({ event_id: str('The event’s ID') }, ['event_id']),
    destructive: true,
  },
];

/** A file ID from an ID or a Google link (/d/<id>/, ?id=<id>). */
export function fileId(value: unknown): string {
  const text = String(value ?? '').trim();
  const path = /\/d\/([\w-]{10,})/.exec(text);
  if (path) return path[1];
  const query = /[?&]id=([\w-]{10,})/.exec(text);
  if (query) return query[1];
  if (/^[\w-]{10,}$/.test(text)) return text;
  throw new Error(`"${text.slice(0, 80)}" is not a Google file ID or link.`);
}

class GoogleApiError extends Error {}

/**
 * One request to a Google API with the user's token. A 401 means the token was refused before anything ran: it is
 * renewed silently and the request sent once more.
 */
async function api<T>(url: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const token = await googleToken();
    const response = await fetch(url, {
      ...init,
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
    if (response.status === 401 && attempt === 0) {
      await forgetToken();
      continue;
    }
    if (response.status === 401) throw new GoogleSignInNeeded();
    const text = await response.text();
    if (!response.ok) {
      let message = text.slice(0, 400);
      try {
        message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
      } catch {
        // Not JSON: the start of the body says enough.
      }
      // A sign-in from before a service was turned on (Gmail, added later) lacks its permission: say what fixes it.
      if (response.status === 403 && /insufficient|scope/i.test(message))
        throw new GoogleApiError(
          'Google refused: this sign-in does not include this service. Sign in with Google again in Settings → Customize → Connectors → Google Workspace.',
        );
      if (response.status === 403 && /has not been used|is disabled/i.test(message))
        throw new GoogleApiError(`Google refused: the API is not enabled in your Google Cloud project. ${message}`);
      throw new GoogleApiError(`Google answered ${response.status}: ${message}`);
    }
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  }
}

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DOCS = 'https://docs.googleapis.com/v1/documents';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const CALENDAR = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

interface MailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: MailPart[];
}
interface Mail {
  id: string;
  snippet?: string;
  labelIds?: string[];
  payload?: MailPart & { headers?: Array<{ name: string; value: string }> };
}

/** Base64url text (Gmail's encoding) as a string. */
function fromB64url(data: string): string {
  const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

/** The message's text: its text/plain part, else its HTML part with the tags taken out. */
export function mailText(part: MailPart | undefined): string {
  const find = (p: MailPart | undefined, type: string): string | undefined =>
    p?.mimeType === type && p.body?.data ? fromB64url(p.body.data) : p?.parts?.map(c => find(c, type)).find(Boolean);
  const plain = find(part, 'text/plain');
  if (plain) return plain.trim();
  const html = find(part, 'text/html') ?? '';
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** An RFC 2822 message, base64url-encoded, as Gmail's API takes it. */
export function rawMail(a: Args): string {
  const lines = [
    `To: ${String(a.to ?? '')}`,
    ...(a.cc ? [`Cc: ${String(a.cc)}`] : []),
    `Subject: =?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(String(a.subject ?? ''))))}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    String(a.body ?? ''),
  ];
  const bytes = new TextEncoder().encode(lines.join('\r\n'));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const header = (m: Mail, name: string) =>
  m.payload?.headers?.find(h => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';

/** Rows of cells as text, one row a line with its number, cells separated by tabs. */
export function renderRows(range: string, rows: unknown[][] | undefined): string {
  if (!rows?.length) return `${range}: empty`;
  const start = Number(/[A-Z]+(\d+)/i.exec(range.split('!').pop() ?? '')?.[1] ?? 1);
  return [`${range}:`, ...rows.map((row, i) => `${start + i}\t${row.map(c => String(c ?? '')).join('\t')}`)].join('\n');
}

const rowsOf = (value: unknown): unknown[][] => {
  if (!Array.isArray(value)) throw new Error('values must be rows: an array of arrays of cells.');
  return value.map(row => (Array.isArray(row) ? row : [row]));
};

interface DocNode {
  paragraph?: { elements?: Array<{ textRun?: { content?: string } }> };
  table?: { tableRows?: Array<{ tableCells?: Array<{ content?: DocNode[] }> }> };
}

/** A document's body as plain text; a table becomes rows of cells separated by " | ". */
export function docText(content: DocNode[] | undefined): string {
  const out: string[] = [];
  for (const node of content ?? []) {
    if (node.paragraph) out.push((node.paragraph.elements ?? []).map(e => e.textRun?.content ?? '').join(''));
    else if (node.table)
      for (const row of node.table.tableRows ?? [])
        out.push(`${(row.tableCells ?? []).map(c => docText(c.content).trim().replace(/\n+/g, ' ')).join(' | ')}\n`);
  }
  return out.join('');
}

const DRIVE_TYPES: Record<string, string> = {
  sheet: 'application/vnd.google-apps.spreadsheet',
  doc: 'application/vnd.google-apps.document',
  slides: 'application/vnd.google-apps.presentation',
  folder: 'application/vnd.google-apps.folder',
  pdf: 'application/pdf',
};

const quoteQ = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** A Drive search expression for words and a type. */
export function driveQuery(words: string, type?: string): string {
  const parts = ['trashed = false'];
  const w = words.trim();
  if (w) parts.push(`(name contains ${quoteQ(w)} or fullText contains ${quoteQ(w)})`);
  if (type && DRIVE_TYPES[type]) parts.push(`mimeType = ${quoteQ(DRIVE_TYPES[type])}`);
  return parts.join(' and ');
}

/** An event time: a date for an all-day event, else a date-time. */
export function eventTime(value: string): { date: string } | { dateTime: string } {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? { date: value.trim() } : { dateTime: value.trim() };
}

const clip = (text: string) =>
  text.length > RESULT_MAX ? `${text.slice(0, RESULT_MAX)}\n[cut: ${text.length - RESULT_MAX} more characters]` : text;

const enc = encodeURIComponent;

type Args = Record<string, unknown>;

async function run(name: string, a: Args, signal?: AbortSignal): Promise<string> {
  switch (name) {
    case 'gmail_search': {
      const q = String(a.query ?? '').trim() || 'in:inbox';
      const max = Math.min(Number(a.max ?? 10) || 10, 25);
      const list = await api<{ messages?: Array<{ id: string }> }>(
        `${GMAIL}/messages?q=${enc(q)}&maxResults=${max}`,
        {},
        signal,
      );
      if (!list.messages?.length) return `No emails match "${q}".`;
      const fields = ['From', 'Subject', 'Date'].map(h => `metadataHeaders=${h}`).join('&');
      const mails = await Promise.all(
        list.messages.map(m => api<Mail>(`${GMAIL}/messages/${m.id}?format=metadata&${fields}`, {}, signal)),
      );
      return mails
        .map(
          m =>
            `- ${header(m, 'Date')} · ${header(m, 'From')}${m.labelIds?.includes('UNREAD') ? ' · unread' : ''}\n  ${header(m, 'Subject')}\n  ${m.snippet ?? ''}\n  ID ${m.id}`,
        )
        .join('\n');
    }
    case 'gmail_read': {
      const m = await api<Mail>(`${GMAIL}/messages/${enc(String(a.message ?? ''))}?format=full`, {}, signal);
      const head = ['From', 'To', 'Cc', 'Date', 'Subject']
        .map(h => (header(m, h) ? `${h}: ${header(m, h)}` : ''))
        .filter(Boolean)
        .join('\n');
      return clip(`${head}\n\n${mailText(m.payload)}`);
    }
    case 'gmail_draft': {
      const d = await api<{ id: string }>(
        `${GMAIL}/drafts`,
        { method: 'POST', body: JSON.stringify({ message: { raw: rawMail(a) } }) },
        signal,
      );
      return `Saved the draft (ID ${d.id}); it is in Drafts, not sent.`;
    }
    case 'gmail_send': {
      const m = await api<{ id: string }>(
        `${GMAIL}/messages/send`,
        { method: 'POST', body: JSON.stringify({ raw: rawMail(a) }) },
        signal,
      );
      return `Sent (message ID ${m.id}).`;
    }
    case 'sheets_info': {
      const id = fileId(a.spreadsheet);
      const s = await api<{
        properties: { title: string };
        sheets: Array<{ properties: { title: string; gridProperties?: { rowCount?: number; columnCount?: number } } }>;
      }>(`${SHEETS}/${id}?fields=properties.title,sheets.properties(title,gridProperties)`, {}, signal);
      return [
        `"${s.properties.title}" (https://docs.google.com/spreadsheets/d/${id}/edit)`,
        ...s.sheets.map(
          x =>
            `- ${x.properties.title}: ${x.properties.gridProperties?.rowCount ?? '?'} rows × ${x.properties.gridProperties?.columnCount ?? '?'} columns`,
        ),
      ].join('\n');
    }
    case 'sheets_read': {
      const id = fileId(a.spreadsheet);
      const r = await api<{ range: string; values?: unknown[][] }>(
        `${SHEETS}/${id}/values/${enc(String(a.range))}?valueRenderOption=FORMATTED_VALUE`,
        {},
        signal,
      );
      return renderRows(r.range, r.values);
    }
    case 'sheets_write': {
      const id = fileId(a.spreadsheet);
      const r = await api<{ updatedRange: string; updatedCells: number }>(
        `${SHEETS}/${id}/values/${enc(String(a.range))}?valueInputOption=USER_ENTERED`,
        { method: 'PUT', body: JSON.stringify({ values: rowsOf(a.values) }) },
        signal,
      );
      return `Wrote ${r.updatedCells} cells in ${r.updatedRange}.`;
    }
    case 'sheets_append': {
      const id = fileId(a.spreadsheet);
      const r = await api<{ updates?: { updatedRange?: string; updatedRows?: number } }>(
        `${SHEETS}/${id}/values/${enc(String(a.range))}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
        { method: 'POST', body: JSON.stringify({ values: rowsOf(a.values) }) },
        signal,
      );
      return `Added ${r.updates?.updatedRows ?? 0} rows at ${r.updates?.updatedRange ?? '?'}.`;
    }
    case 'sheets_create': {
      const s = await api<{
        spreadsheetId: string;
        spreadsheetUrl: string;
        sheets: Array<{ properties: { title: string } }>;
      }>(
        SHEETS,
        { method: 'POST', body: JSON.stringify({ properties: { title: String(a.title ?? 'Untitled') } }) },
        signal,
      );
      let wrote = '';
      if (a.values !== undefined) {
        const first = s.sheets[0]?.properties.title ?? 'Sheet1';
        const r = await api<{ updatedRange: string }>(
          `${SHEETS}/${s.spreadsheetId}/values/${enc(`'${first}'!A1`)}?valueInputOption=USER_ENTERED`,
          { method: 'PUT', body: JSON.stringify({ values: rowsOf(a.values) }) },
          signal,
        );
        wrote = ` Wrote ${r.updatedRange}.`;
      }
      return `Created "${String(a.title)}": ${s.spreadsheetUrl} (ID ${s.spreadsheetId}).${wrote}`;
    }
    case 'docs_read': {
      const id = fileId(a.document);
      const d = await api<{ title: string; body?: { content?: DocNode[] } }>(`${DOCS}/${id}`, {}, signal);
      return clip(`"${d.title}"\n\n${docText(d.body?.content).trim() || '(empty)'}`);
    }
    case 'docs_create': {
      const d = await api<{ documentId: string }>(
        DOCS,
        { method: 'POST', body: JSON.stringify({ title: String(a.title ?? 'Untitled') }) },
        signal,
      );
      let formatted = '';
      if (typeof a.text === 'string' && a.text) formatted = ` ${await writeDoc(d.documentId, a.text, 1, signal)}`;
      return `Created "${String(a.title)}": https://docs.google.com/document/d/${d.documentId}/edit${formatted}`;
    }
    case 'docs_append': {
      const id = fileId(a.document);
      // The body's end: its last element ends after the final newline, which text goes before.
      const d = await api<{ body?: { content?: Array<{ endIndex?: number }> } }>(
        `${DOCS}/${id}?fields=body.content(endIndex)`,
        {},
        signal,
      );
      const end = Math.max(1, (d.body?.content?.at(-1)?.endIndex ?? 2) - 1);
      const text = String(a.text ?? '');
      return `Added ${text.length} characters at the end of the document. ${await writeDoc(id, text, end, signal)}`;
    }
    case 'docs_replace': {
      const id = fileId(a.document);
      const r = await api<{ replies?: Array<{ replaceAllText?: { occurrencesChanged?: number } }> }>(
        `${DOCS}/${id}:batchUpdate`,
        {
          method: 'POST',
          body: JSON.stringify({
            requests: [
              {
                replaceAllText: {
                  containsText: { text: String(a.find ?? ''), matchCase: a.match_case === true },
                  replaceText: String(a.replace ?? ''),
                },
              },
            ],
          }),
        },
        signal,
      );
      return `Replaced ${r.replies?.[0]?.replaceAllText?.occurrencesChanged ?? 0} occurrences.`;
    }
    case 'drive_search': {
      const words = String(a.query ?? '');
      const max = Number.isInteger(a.max) ? (a.max as number) : 20;
      const params = new URLSearchParams({
        q: driveQuery(words, typeof a.type === 'string' ? a.type : undefined),
        pageSize: String(max),
        fields: 'files(id,name,mimeType,modifiedTime,webViewLink)',
      });
      // Drive cannot sort a full-text search; without words the newest come first.
      if (!words.trim()) params.set('orderBy', 'modifiedTime desc');
      const r = await api<{
        files: Array<{ id: string; name: string; mimeType: string; modifiedTime: string; webViewLink?: string }>;
      }>(`${DRIVE}?${params}`, {}, signal);
      if (!r.files.length) return 'No files matched.';
      return r.files
        .map(
          f =>
            `- ${f.name} · ${f.mimeType.replace('application/vnd.google-apps.', '')} · ${f.modifiedTime.slice(0, 10)} · ID ${f.id}${f.webViewLink ? ` · ${f.webViewLink}` : ''}`,
        )
        .join('\n');
    }
    case 'drive_read': {
      const id = fileId(a.file);
      const f = await api<{ name: string; mimeType: string; size?: string; webViewLink?: string }>(
        `${DRIVE}/${id}?fields=name,mimeType,size,webViewLink`,
        {},
        signal,
      );
      const exportAs: Record<string, string> = {
        'application/vnd.google-apps.document': 'text/plain',
        'application/vnd.google-apps.presentation': 'text/plain',
        'application/vnd.google-apps.spreadsheet': 'text/csv',
      };
      let body: string | null = null;
      if (exportAs[f.mimeType])
        body = await api<string>(`${DRIVE}/${id}/export?mimeType=${enc(exportAs[f.mimeType])}`, {}, signal);
      else if (/^text\/|json|xml|csv/.test(f.mimeType) && Number(f.size ?? 0) < 2_000_000)
        body = await api<string>(`${DRIVE}/${id}?alt=media`, {}, signal);
      const head = `"${f.name}" · ${f.mimeType}${f.webViewLink ? ` · ${f.webViewLink}` : ''}`;
      return clip(
        body === null
          ? `${head}\n(This kind of file cannot be read as text here.)`
          : `${head}\n\n${typeof body === 'string' ? body : JSON.stringify(body)}`,
      );
    }
    case 'calendar_list': {
      const from = typeof a.from === 'string' && a.from ? new Date(a.from) : new Date();
      const to = typeof a.to === 'string' && a.to ? new Date(a.to) : new Date(from.getTime() + 7 * 86_400_000);
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new Error('from and to must be ISO dates.');
      const params = new URLSearchParams({
        singleEvents: 'true',
        orderBy: 'startTime',
        timeMin: from.toISOString(),
        timeMax: to.toISOString(),
        maxResults: String(Number.isInteger(a.max) ? a.max : 50),
      });
      if (typeof a.query === 'string' && a.query) params.set('q', a.query);
      const r = await api<{
        items?: Array<{
          id: string;
          summary?: string;
          location?: string;
          start: { date?: string; dateTime?: string };
          end: { date?: string; dateTime?: string };
        }>;
      }>(`${CALENDAR}?${params}`, {}, signal);
      if (!r.items?.length) return `No events between ${from.toISOString()} and ${to.toISOString()}.`;
      return r.items
        .map(
          e =>
            `- ${e.start.dateTime ?? e.start.date} → ${e.end.dateTime ?? e.end.date} · ${e.summary ?? '(no title)'}${e.location ? ` · ${e.location}` : ''} · ID ${e.id}`,
        )
        .join('\n');
    }
    case 'calendar_create': {
      const body = {
        summary: String(a.title ?? ''),
        start: eventTime(String(a.start ?? '')),
        end: eventTime(String(a.end ?? '')),
        ...(typeof a.description === 'string' ? { description: a.description } : {}),
        ...(typeof a.location === 'string' ? { location: a.location } : {}),
        ...(Array.isArray(a.guests) ? { attendees: a.guests.map(email => ({ email: String(email) })) } : {}),
      };
      const e = await api<{ id: string; htmlLink: string }>(
        `${CALENDAR}?sendUpdates=none`,
        { method: 'POST', body: JSON.stringify(body) },
        signal,
      );
      return `Created the event: ${e.htmlLink} (ID ${e.id}).`;
    }
    case 'calendar_delete': {
      await api(`${CALENDAR}/${enc(String(a.event_id ?? ''))}?sendUpdates=none`, { method: 'DELETE' }, signal);
      return 'Deleted the event.';
    }
    default:
      throw new Error(`${name} is not a Google Workspace tool.`);
  }
}

/** Runs a Google tool; an error is the tool's answer, never a thrown error, except a sign-in the user must do. */
export async function callGoogleTool(
  name: string,
  args: Args,
  signal?: AbortSignal,
): Promise<{ text: string; isError: boolean }> {
  try {
    return { text: await run(name, args, signal), isError: false };
  } catch (error) {
    if (error instanceof GoogleSignInNeeded) throw error;
    return { text: `error: ${String((error as Error)?.message ?? error)}`, isError: true };
  }
}

/**
 * Inserts text at `index`: Markdown becomes real formatting (headings, lists, bold, links), in one batch so it lands
 * whole or not at all. A paragraph already at `index` is not restyled: the text starts on a new line there.
 */
async function writeDoc(id: string, text: string, index: number, signal?: AbortSignal): Promise<string> {
  const markdown = looksLikeMarkdown(text);
  const lead = index > 1 ? '\n' : '';
  const w = markdown ? markdownToDocs(text, index + lead.length) : null;
  // The document's own last newline ends the last paragraph, so none is added (no blank line at the end).
  const insert = lead + (w ? w.text : text).replace(/\n$/, '');
  await api(
    `${DOCS}/${id}:batchUpdate`,
    {
      method: 'POST',
      body: JSON.stringify({
        requests: [{ insertText: { location: { index }, text: insert } }, ...(w?.requests ?? [])],
      }),
    },
    signal,
  );
  return w ? appliedSummary(w.applied) : 'Plain text, no formatting.';
}
