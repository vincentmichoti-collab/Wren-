// Plain-language rows of the activity block, built from the call's arguments and the layer's receipt. Page strings are
// kept as the layer quoted them («…») and rendered as text. A finished step reads in the past tense ("Clicked button
// «Send»"); the step running now reads in the present tense with its target and site ("Clicking «Send» on
// shop.example"), its target learned from the layer just before the input is sent.
import type { ToolRow } from '@src/ui/protocol';
import { t } from '@src/ui/i18n';
import type { MessageKey } from '@src/ui/i18n';

interface LeanResult {
  ok?: boolean;
  error?: { code: string; message: string; hint?: string };
  receipt?: {
    target?: string;
    sensitive?: string;
    allowedBy?: 'user' | 'site-rule' | 'auto';
    effect?: { verdict: string; signals: string[] };
    navigation?: { url: string };
    downloads?: Array<{ name: string; url: string }>;
  };
  page?: { url: string; title: string };
  data?: Record<string, unknown>;
}

export interface ActivityLine {
  label: string;
  /** "no effect", "submit · allowed by you" and the like. */
  tags: string[];
  /** Detail lines: an address the agent wrote, requests seen during an unclassified action. */
  details: string[];
}

const LABELS: Record<string, MessageKey> = {
  snapshot: 'act.snapshot',
  find: 'act.find',
  screenshot: 'act.screenshot',
  wait: 'act.wait',
  click: 'act.click',
  set: 'act.set',
  type: 'act.type',
  press: 'act.press',
  hover: 'act.hover',
  scroll: 'act.scroll',
  handle_dialog: 'act.dialog',
  ask_user: 'act.ask',
  done: 'act.done',
  upload: 'act.upload',
  read_attachment: 'act.readAttachment',
  save_file: 'act.saveFile',
  show_plan: 'act.plan',
};

/** The present tense of the same steps. */
const NOW: Record<string, MessageKey> = {
  snapshot: 'now.snapshot',
  opened: 'now.snapshot',
  screenshot: 'now.screenshot',
  wait: 'now.wait',
  click: 'now.click',
  set: 'now.set',
  type: 'now.type',
  hover: 'now.hover',
  scroll: 'now.scroll',
  handle_dialog: 'now.dialog',
  ask_user: 'now.ask',
  upload: 'now.upload',
  read_attachment: 'now.readAttachment',
  save_file: 'now.saveFile',
  show_plan: 'now.plan',
  read: 'now.read',
};

const num = (v: unknown) => String(Math.round(Number(v) || 0));

/** What the fast hands did, in plain words, from the result's facts: which thing was pressed and whether the page moved. */
const POINT_PAST: Record<string, MessageKey> = {
  click: 'act.pointClick',
  double: 'act.pointDouble',
  right: 'act.pointRight',
  move: 'act.pointMove',
  drag: 'act.pointDrag',
  wheel: 'act.pointWheel',
  down: 'act.pointDown',
  up: 'act.pointUp',
};
const POINT_NOW: Record<string, MessageKey> = {
  click: 'now.point',
  double: 'now.point',
  right: 'now.point',
  move: 'now.pointMove',
  drag: 'now.pointDrag',
  wheel: 'now.pointWheel',
};

function fastLine(
  tool: string,
  args: Record<string, unknown>,
  data: Record<string, unknown> | undefined,
): { label: string; tags: string[] } {
  const tags: string[] = [];
  if (tool === 'point') {
    const action = String(args.action ?? data?.action ?? 'click');
    const name = typeof data?.name === 'string' && data.name.trim() ? `«${data.name.trim().slice(0, 40)}»` : '';
    const what =
      name || (typeof data?.hit === 'string' ? data.hit.split(' ')[0] : '') || `${num(args.x)}, ${num(args.y)}`;
    const label = t(POINT_PAST[action] ?? 'act.pointClick', { what, x: num(args.x), y: num(args.y) });
    if (data && 'changed' in data)
      tags.push(
        data.address
          ? t('act.wentTo', { url: hostOf(String(data.address)) })
          : t(data.changed ? 'act.pageChanged' : 'act.noChangeYet'),
      );
    return { label, tags };
  }
  if (tool === 'look') {
    const waited = typeof data?.waited === 'string' ? data.waited : '';
    const ms = /(\d+) ms/.exec(waited)?.[1];
    const s = ms ? (Number(ms) / 1000).toFixed(1) : '?';
    const label = waited ? t(/^changed/.test(waited) ? 'act.lookChanged' : 'act.lookNoChange', { s }) : t('act.look');
    return { label, tags };
  }
  const chars = Number(data?.chars ?? (typeof args.text === 'string' ? args.text.length : 0));
  const keys = String(args.keys ?? '');
  const label = chars ? t(keys ? 'act.keyTextKeys' : 'act.keyText', { count: chars, keys }) : t('act.press', { keys });
  if (data && data.changed === false) tags.push(t('act.noChangeYet'));
  return { label, tags };
}

/** The host of an address, or the address itself when it has none. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** A target for a short line: the quoted name the layer gave («Send»), else the description without its ref. */
export function shortTarget(target: string): string {
  const plain = target.replace(/^\[[^\]]*\]\s*/, '').trim();
  const quoted = /«[^»]*»/.exec(plain);
  const name = quoted ? quoted[0] : plain;
  return name.length > 60 ? `${name.slice(0, 59)}…` : name;
}

/** The first of a list of queries, cut short, with how many more there are. */
function firstOf(list: unknown): string {
  const items = Array.isArray(list) ? list.filter((q): q is string => typeof q === 'string') : [];
  const first = items[0] ?? '';
  const cut = first.length > 60 ? `${first.slice(0, 59)}…` : first;
  return items.length > 1 ? `«${cut}» +${items.length - 1}` : `«${cut}»`;
}

const countOf = (list: unknown) => (Array.isArray(list) ? list.length : 0);

/**
 * The line of the step running now, in the present tense: "Clicking «Send» on shop.example". The target comes from the
 * layer's notice (`row.target`) once it is known, and the site from the tab.
 */
export function liveLine(row: ToolRow): string {
  const args = (row.args ?? {}) as Record<string, unknown>;
  const target = shortTarget(row.target ?? (row.result as LeanResult | undefined)?.receipt?.target ?? '');
  let step: string;
  if (row.tool === 'navigate') step = t('now.navigate', { url: hostOf(String(args.url ?? args.action ?? '')) });
  else if (row.tool === 'read_url') step = t('now.readUrl', { url: hostOf(String(args.url ?? '')) });
  else if (row.tool === 'web_search') step = t('now.webSearch', { query: firstOf(args.queries) });
  else if (row.tool === 'research') step = t('now.research', { count: countOf(args.questions) });
  else if (row.tool === 'tabs') {
    const action = String(args.action ?? 'list');
    step =
      action === 'open'
        ? t('now.tabOpen', { url: hostOf(String(args.url ?? '')) })
        : action === 'close'
          ? t('now.tabClose')
          : action === 'select'
            ? t('now.tabSelect')
            : t('now.tabList');
  } else if (row.tool === 'fill_form') {
    step = t('now.fill', { count: Array.isArray(args.fields) ? args.fields.length : 0 });
  } else if (row.tool === 'press') step = t('now.press', { keys: String(args.keys ?? '') });
  else if (row.tool === 'point')
    step = t(POINT_NOW[String(args.action ?? 'click')] ?? 'now.point', { x: num(args.x), y: num(args.y) });
  else if (row.tool === 'look')
    step = t(args.wait ? 'now.lookWait' : 'now.look', { s: (Number(args.wait ?? 0) / 1000).toFixed(1) });
  else if (row.tool === 'key') step = t(args.text ? 'now.keyText' : 'now.keyPress', { keys: String(args.keys ?? '') });
  else if (row.tool === 'find') step = t('now.find', { what: String(args.name ?? args.text ?? args.role ?? '') });
  else if (row.tool.includes('__')) {
    step = t('now.connector', connectorParts(row.tool));
  } else if (row.tool === 'use_skill') step = t('now.useSkill', { name: String(args.name ?? '') });
  else if (NOW[row.tool]) step = t(NOW[row.tool], { target });
  else step = t('now.other', { tool: row.tool.replace(/_/g, ' ') });
  // An action without its target yet reads "Clicking" rather than "Clicking " with nothing after it.
  step = step.replace(/\s+$/, '');
  return row.site && row.tool !== 'navigate' && row.tool !== 'read_url' && !row.tool.includes('__')
    ? t('now.onSite', { step, site: row.site })
    : step;
}

const ALLOWED: Record<string, MessageKey> = {
  user: 'act.allowedUser',
  'site-rule': 'act.allowedRule',
  auto: 'act.allowedAuto',
};

/** Typed values are masked in what the panel shows, as in the audit log. */
/**
 * A connector tool's service and action in words: "Google_Workspace__docs_create" is Google Workspace · docs create,
 * and Claude Code's "mcp__claude_ai_Gmail__search_threads" is Gmail · search threads (its mcp and claude.ai prefixes
 * say nothing to the user).
 */
export function connectorParts(tool: string): { connector: string; tool: string } {
  const parts = tool.split('__');
  if (parts[0] === 'mcp' && parts.length > 2) parts.shift();
  const connector = parts[0].replace(/^claude_ai_/, '');
  return { connector: connector.replace(/_/g, ' '), tool: parts.slice(1).join(' ').replace(/_/g, ' ') };
}

export function maskArgs(args: unknown): unknown {
  if (!args || typeof args !== 'object') return args;
  const out: Record<string, unknown> = { ...(args as Record<string, unknown>) };
  for (const key of ['value', 'text', 'promptText']) {
    if (typeof out[key] === 'string') out[key] = t('act.typedLength', { count: (out[key] as string).length });
  }
  if (Array.isArray(out.fields)) {
    out.fields = (out.fields as Array<Record<string, unknown>>).map(f => ({
      ...f,
      value: typeof f.value === 'string' ? t('act.typedLength', { count: f.value.length }) : f.value,
    }));
  }
  return out;
}

export function activityLine(row: ToolRow): ActivityLine {
  const args = (row.args ?? {}) as Record<string, unknown>;
  const result = row.result as LeanResult | undefined;
  const receipt = result?.receipt;
  // The receipt's target without its ref: "[a2] button «Send»" reads as "button «Send»".
  const target = (receipt?.target ?? '').replace(/^\[[^\]]*\]\s*/, '');
  const tags: string[] = [];
  const details: string[] = [];
  let label: string;
  if (row.tool === 'navigate') {
    const url = String(args.url ?? args.action ?? '');
    label = t('act.navigate', { url });
    // An address the agent wrote itself is marked as such.
    if (args.url) details.push(t('act.writtenByAgent'));
  } else if (row.tool === 'tabs') {
    const action = String(args.action ?? 'list');
    label =
      action === 'open'
        ? t('act.tabOpen', { url: String(args.url ?? '') })
        : action === 'close'
          ? t('act.tabClose', { tab: String(args.tabId ?? '') })
          : action === 'select'
            ? t('act.tabSelect', { tab: String(args.tabId ?? '') })
            : t('act.tabList');
    if (action === 'open' && args.url) details.push(t('act.writtenByAgent'));
  } else if (row.tool === 'fill_form') {
    const fields = Array.isArray(args.fields) ? args.fields.length : 0;
    label = t(args.submit ? 'act.fillSubmit' : 'act.fill', { count: fields });
  } else if (row.tool === 'press') {
    label = t('act.press', { keys: String(args.keys ?? '') });
  } else if (row.tool === 'point' || row.tool === 'look' || row.tool === 'key') {
    const fast = fastLine(row.tool, args, result?.data);
    label = fast.label;
    tags.push(...fast.tags);
  } else if (row.tool === 'opened') {
    // The outline the loop sent with the user's message when the run began, without the page's title.
    label = t('act.snapshot');
  } else if (row.tool === 'read') {
    label = t(args.ref ? 'act.readElement' : args.offset ? 'act.readMore' : 'act.read');
  } else if (row.tool === 'find') {
    label = t('act.find', { what: String(args.name ?? args.text ?? args.role ?? '') });
  } else if (row.tool.includes('__')) {
    // A connector tool, named <connector>__<tool>: shown as "Connector · tool".
    label = t('act.connector', connectorParts(row.tool));
  } else if (row.tool === 'use_skill') {
    label = t('act.useSkill', { name: String(args.name ?? '') });
  } else if (row.tool === 'read_url') {
    label = t('act.readUrl', { url: hostOf(String(args.url ?? '')) });
  } else if (row.tool === 'web_search') {
    label = t('act.webSearch', { query: firstOf(args.queries) });
  } else if (row.tool === 'research') {
    label = t('act.research', { count: countOf(args.questions) });
  } else {
    label = t(LABELS[row.tool] ?? 'act.other', {
      target: target || shortTarget(row.target ?? ''),
      tool: row.tool.replace(/_/g, ' '),
      title: result?.page?.title ?? '',
    });
  }
  if (receipt?.effect?.verdict === 'none') tags.push(t('act.noEffect'));
  if (receipt?.sensitive) {
    tags.push(receipt.allowedBy ? `${receipt.sensitive} · ${t(ALLOWED[receipt.allowedBy])}` : receipt.sensitive);
  } else if (receipt) {
    // For an action that was not classified, the requests the layer saw, as a plain detail.
    for (const signal of receipt.effect?.signals ?? []) {
      const request = /^request: (\w+) «([^»]*)»/.exec(signal);
      if (request && request[1] !== 'GET') details.push(t('act.observed', { method: request[1], path: request[2] }));
    }
  }
  // Downloads the page began are reported, not held: the file's name and where it came from.
  for (const d of receipt?.downloads ?? []) {
    let from = d.url;
    try {
      from = /^(blob|data):/.test(d.url) ? t('act.fromPage') : new URL(d.url).host;
    } catch {
      // keep the raw address
    }
    details.push(t('act.downloaded', { name: d.name, from }));
  }
  if (result?.error) tags.push(result.error.code);
  return { label, tags, details };
}
