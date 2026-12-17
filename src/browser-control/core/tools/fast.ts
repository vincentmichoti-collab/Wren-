// The fast path: a glance in milliseconds (look) and raw input sent at once (point, key), reported afterwards.
// The model decides what to look at and where to act; these tools carry it out and say what happened, with no checks
// between the decision and the input except the safety line: payments, access grants and secret fields stay the
// user's, a blocked destination is refused, and a write that the session would ask about goes the checked way.
import { LayerError } from '../../protocol/errors';
import type { KeyArgs, LookArgs, PointArgs } from '../../protocol/schemas';
import type { Glance, PointFacts, Where } from '../../probe';
import type { ToolContext, ToolOutcome } from '../controller';
import { checkCancelled } from '../controller';
import type { FrameRecord } from '../ports';
import { classify } from '../interaction/classify';
import { siteOf } from '../site';
import { quote } from '../text';
import { click } from './act';

const SETTLE_MS = 60;
/** After input, how long the page must be still before the result is read, and the most that is waited for it. */
const QUIET_MS = 120;
const SETTLE_MAX_MS = 600;

/** After input: a short wait, then while the page keeps changing, until it is quiet (at most SETTLE_MAX_MS). */
async function settle(ctx: ToolContext, frame: FrameRecord): Promise<Where | null> {
  const probe = ctx.tab().probe!;
  const t0 = performance.now();
  await sleep(SETTLE_MS);
  let last = await probe.callGlobal<Where>(frame, 'where').catch(() => null);
  let stillSince = performance.now();
  while (last && performance.now() - t0 < SETTLE_MAX_MS) {
    await sleep(40);
    const now = await probe.callGlobal<Where>(frame, 'where').catch(() => null);
    if (!now) return null;
    if (now.mutations !== last.mutations || now.url !== last.url) stillSince = performance.now();
    else if (performance.now() - stillSince >= QUIET_MS) return now;
    last = now;
  }
  return last;
}

type Attachment = Awaited<ReturnType<ToolContext['attach']>>;

async function topFrame(
  ctx: ToolContext,
): Promise<{ frame: FrameRecord; cdp: Attachment['cdp']; page: Attachment['page'] }> {
  const attachment = await ctx.attach();
  const frames = await attachment.topology.frames();
  const frame = frames.find(f => !f.parentFrameId) ?? frames[0];
  return { frame, cdp: attachment.cdp, page: attachment.page };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** One line per item: what it is, its name, where to point, and what is in the way. */
export function glanceText(g: Glance): string {
  const lines = [
    `look · ${g.title ? `«${g.title.slice(0, 80)}» ` : ''}${g.url.slice(0, 120)} · viewport ${g.viewport.width}×${g.viewport.height}, scrolled ${g.viewport.scrollY} of ${g.viewport.scrollHeight} px · ${g.ms} ms`,
  ];
  for (const l of g.layers) lines.push(`! ${l}`);
  for (const f of g.frames) lines.push(`~ ${f} (point into it with x/y)`);
  for (const it of g.items) {
    if (it.role === 'surface') {
      lines.push(
        `surface «${it.name}» box (${it.x},${it.y}) ${it.w}×${it.h}: drawn, no controls inside; point by geometry`,
      );
      continue;
    }
    const extra = [it.state, it.via ? `via ${it.via}` : '', it.covered ? `covered by ${it.covered}` : '']
      .filter(Boolean)
      .join(', ');
    lines.push(`${it.role} «${it.name}» @${it.x},${it.y}${extra ? ` (${extra})` : ''}`);
  }
  if (g.more) lines.push(`… ${g.more} more off this list; scroll or look with a higher max`);
  if (g.focus !== 'none') lines.push(`focus: ${g.focus}`);
  return lines.join('\n');
}

/** Waits until the page changes (a mutation, a new address or state), then until it is quiet for a moment. */
async function untilChanged(ctx: ToolContext, frame: FrameRecord, ms: number): Promise<string> {
  const probe = ctx.tab().probe!;
  const t0 = performance.now();
  const first = await probe.callGlobal<Where>(frame, 'where').catch(() => null);
  if (!first) return 'waited: the page went away';
  let last = first;
  let changedAt = 0;
  while (performance.now() - t0 < ms) {
    checkCancelled(ctx);
    await sleep(40);
    const now = await probe.callGlobal<Where>(frame, 'where').catch(() => null);
    if (!now) return `waited ${Math.round(performance.now() - t0)} ms: the page went away (a navigation)`;
    const moved = now.mutations !== last.mutations || now.url !== last.url || now.states !== last.states;
    if (moved) changedAt = performance.now();
    else if (changedAt && performance.now() - changedAt >= QUIET_MS) break;
    last = now;
  }
  const waited = Math.round(performance.now() - t0);
  if (!changedAt) return `no change in ${waited} ms`;
  const text = await newText(ctx, frame, first.mutations + 1);
  return `changed after waiting ${waited} ms${text ? `\n${text}` : ''}`;
}

export async function look(ctx: ToolContext, args: LookArgs): Promise<ToolOutcome> {
  const { frame } = await topFrame(ctx);
  const waited = args.wait ? await untilChanged(ctx, frame, Math.min(args.wait, 15_000)) : '';
  const g = await ctx.tab().probe!.callGlobal<Glance>(frame, 'glance', args.max ?? 60);
  // x/y given after a look are CSS pixels of the viewport (point always takes them so; click takes screenshot pixels).
  if (!args.quiet) {
    ctx.tab().lastShotScale = 1;
    ctx.tab().seenViewport = `${g.viewport.width}x${g.viewport.height}`;
  }
  return { lines: [waited ? `${waited}\n${glanceText(g)}` : glanceText(g)], data: { ...g, waited } };
}

/** The safety line for a press at a point: what is there, and whether it is the user's or needs asking. */
async function pressAllowed(ctx: ToolContext, facts: PointFacts): Promise<'fast' | 'checked'> {
  const session = ctx.session;
  const site = siteOf(facts.url);
  if (facts.frame) return 'checked';
  if (facts.nav && !ctx.controller.allowedFor(ctx.tab().tabId)(facts.nav.url)) {
    throw new LayerError(
      'URL_NOT_ALLOWED',
      `${facts.desc} leads to ${quote(facts.nav.url)}, which is not allowed. Nothing was sent.`,
      {
        delivered: false,
      },
    );
  }
  if (!facts.facts) return 'fast';
  const judged = classify({ mode: 'activate', name: facts.name, role: facts.role, facts: facts.facts, url: facts.url });
  if (!judged.category) return 'fast';
  if (session.handover && (judged.category === 'pay' || judged.category === 'grant')) {
    throw new LayerError(
      'USER_STEP',
      `${facts.desc} is ${judged.category === 'pay' ? 'a payment' : 'an access grant'} (${judged.reason}). It is the user's step: nothing was sent.`,
      { details: { reason: judged.category, target: facts.desc, site } },
    );
  }
  if (
    session.decideWrite &&
    (judged.category === 'submit' || judged.category === 'delete' || judged.category === 'upload')
  ) {
    const decision = await session.decideWrite({ category: judged.category, site, tabId: ctx.tab().tabId });
    return decision.decision === 'run' ? 'fast' : 'checked';
  }
  return session.confirmPolicy === 'never' ? 'fast' : 'checked';
}

/** The text the page added since a mutation count, as one line ("" when none): what changed, in the page's words. */
async function newText(ctx: ToolContext, frame: FrameRecord, mark: number): Promise<string> {
  const pieces = await ctx
    .tab()
    .probe!.callGlobal<string[]>(frame, 'addedSince', mark)
    .catch(() => [] as string[]);
  return pieces.length ? `new text: ${pieces.map(p => `«${p}»`).join(' · ')}` : '';
}

function changeLine(before: { url: string; mutations: number; states?: string }, after: Where, ms: number): string {
  const parts = [`${ms} ms`];
  if (after.url !== before.url) parts.push(`address → ${after.url.slice(0, 160)}`);
  const m = after.mutations - before.mutations;
  const stateMoved = !!before.states && !!after.states && before.states !== after.states;
  parts.push(
    m > 0
      ? `page changed (${m} mutations)`
      : stateMoved
        ? 'state changed (checked, selected, opened or a value)'
        : 'no change seen yet',
  );
  if (after.focus !== 'none') parts.push(`focus ${after.focus}`);
  return parts.join(' · ');
}

export async function point(ctx: ToolContext, args: PointArgs): Promise<ToolOutcome> {
  const t0 = performance.now();
  const { frame, cdp } = await topFrame(ctx);
  const probe = ctx.tab().probe!;
  const action = args.action ?? 'click';
  const x = Math.round(args.x);
  const y = Math.round(args.y);
  const presses =
    action === 'click' || action === 'double' || action === 'right' || action === 'down' || action === 'drag';
  const [facts, was] = await Promise.all([
    probe.callGlobal<PointFacts>(frame, 'pointFacts', x, y),
    probe.callGlobal<Where>(frame, 'where').catch(() => null),
  ]);
  // x/y read from a look or a screenshot at another viewport size point somewhere else now: say so, send nothing.
  const seen = ctx.tab().seenViewport;
  if (seen && was?.viewport && seen !== was.viewport) {
    throw new LayerError(
      'INVALID_ARGUMENT',
      `The viewport is ${was.viewport.replace('x', '×')} now, not ${seen.replace('x', '×')} as when you last looked: x/y from then point elsewhere. Nothing was sent; look or screenshot again.`,
      { delivered: false },
    );
  }
  if (presses && (await pressAllowed(ctx, facts)) === 'checked') {
    // The session asks before this kind of write, or the point is inside a frame: the checked click does both.
    const scale = ctx.tab().lastShotScale ?? 1;
    const checked = await click(ctx, {
      target: { x: x * scale, y: y * scale },
      button: action === 'right' ? 'right' : 'left',
      count: action === 'double' ? 2 : 1,
    } as never);
    return {
      ...checked,
      lines: [
        `point went the checked way (${facts.frame ? 'inside a frame' : 'a write the session asks about'})`,
        ...(checked.lines ?? []),
      ],
    };
  }
  checkCancelled(ctx);
  ctx.tab().actionSeq++;
  const mouse = (type: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}) =>
    cdp.send(undefined, 'Input.dispatchMouseEvent', { type, x: at.x, y: at.y, ...extra });
  const at = { x, y };
  const button = action === 'right' ? 'right' : 'left';
  const mask = button === 'right' ? 2 : 1;
  if (action === 'wheel') {
    await mouse('mouseMoved', at, { button: 'none' });
    await mouse('mouseWheel', at, { deltaX: args.dx ?? 0, deltaY: args.dy ?? 400 });
  } else if (action === 'move') {
    await mouse('mouseMoved', at, { button: 'none' });
  } else if (action === 'down') {
    await mouse('mouseMoved', at, { button: 'none' });
    await mouse('mousePressed', at, { button, buttons: mask, clickCount: 1 });
  } else if (action === 'up') {
    await mouse('mouseReleased', at, { button, buttons: 0, clickCount: 1 });
  } else if (action === 'drag') {
    if (!args.to) throw new LayerError('INVALID_ARGUMENT', 'drag needs `to` ({x, y}).');
    const to = { x: Math.round(args.to.x), y: Math.round(args.to.y) };
    const steps = args.steps ?? 10;
    await mouse('mouseMoved', at, { button: 'none' });
    await mouse('mousePressed', at, { button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      await mouse(
        'mouseMoved',
        { x: at.x + ((to.x - at.x) * i) / steps, y: at.y + ((to.y - at.y) * i) / steps },
        { button: 'left', buttons: 1 },
      );
    }
    await mouse('mouseReleased', to, { button: 'left', buttons: 0, clickCount: 1 });
  } else {
    const count = action === 'double' ? 2 : 1;
    await mouse('mouseMoved', at, { button: 'none' });
    for (let c = 1; c <= count; c++) {
      await mouse('mousePressed', at, { button, buttons: mask, clickCount: c });
      await mouse('mouseReleased', at, { button, buttons: 0, clickCount: c });
    }
  }
  const sent = Math.round(performance.now() - t0);
  const after = await settle(ctx, frame);
  const appeared = after && after.mutations > facts.mutations ? await newText(ctx, frame, facts.mutations + 1) : '';
  const head = `point ${action} @${x},${y}${action === 'drag' && args.to ? `→${Math.round(args.to.x)},${Math.round(args.to.y)}` : ''} · hit ${facts.desc}${facts.name ? ` «${facts.name.slice(0, 60)}»` : ''} · sent in ${sent} ms`;
  return {
    lines: [
      head,
      after
        ? changeLine({ ...facts, states: was?.states }, after, Math.round(performance.now() - t0))
        : 'the page went away (a navigation): look again',
      ...(appeared ? [appeared] : []),
    ],
    data: {
      hit: facts.desc,
      name: facts.name,
      sentMs: sent,
      action,
      x,
      y,
      changed: !!after && (after.url !== facts.url || after.mutations !== facts.mutations),
      ...(after && after.url !== facts.url ? { address: after.url } : {}),
    },
  };
}

/** Key names as the keyboard sends them: one word, a chord such as Control+A, and an optional repeat such as *3. */
function parseKeys(keys: string): Array<{ chord: string; times: number }> {
  return keys
    .split(/\s+/)
    .filter(Boolean)
    .map(k => {
      const m = k.match(/^(.+?)\*(\d+)$/);
      return m ? { chord: m[1], times: Math.min(Number(m[2]), 50) } : { chord: k, times: 1 };
    });
}

export async function key(ctx: ToolContext, args: KeyArgs): Promise<ToolOutcome> {
  const t0 = performance.now();
  if (!args.text && !args.keys) throw new LayerError('INVALID_ARGUMENT', 'key needs text, keys or both.');
  const { frame, cdp, page } = await topFrame(ctx);
  const probe = ctx.tab().probe!;
  const before = await probe.callGlobal<Where>(frame, 'where');
  if (args.text && before.focusSecret && ctx.session.handover) {
    throw new LayerError(
      'USER_STEP',
      `${before.focus} is a secret field (a password or a code). Typing into it is the user's step: nothing was sent.`,
      {
        details: { reason: 'secret', target: before.focus, site: siteOf(before.url) },
      },
    );
  }
  // Enter in a field submits its form: the same judgement a click on its button gets.
  if (args.keys && /(^|\s)Enter\b/.test(args.keys) && before.focusFacts) {
    const judged = classify({
      mode: 'enter',
      name: before.focus,
      role: 'textbox',
      facts: before.focusFacts,
      url: before.url,
    });
    if (judged.category === 'pay' || judged.category === 'grant') {
      if (ctx.session.handover)
        throw new LayerError(
          'USER_STEP',
          `Enter here is ${judged.category === 'pay' ? 'a payment' : 'an access grant'} (${judged.reason}). It is the user's step.`,
          {
            details: { reason: judged.category, target: before.focus, site: siteOf(before.url) },
          },
        );
    } else if (judged.category && ctx.session.decideWrite) {
      const decision = await ctx.session.decideWrite({
        category: judged.category === 'delete' ? 'delete' : 'submit',
        site: siteOf(before.url),
        tabId: ctx.tab().tabId,
      });
      if (decision.decision !== 'run')
        throw new LayerError(
          'NEEDS_USER',
          `Enter here ${judged.reason}; in this mode it is asked about first: use press with Enter, which asks.`,
          {
            delivered: false,
          },
        );
    }
  }
  checkCancelled(ctx);
  ctx.tab().actionSeq++;
  const port = page;
  // Keys that are not key names ("hello world" sent as keys) are typed as text, so the model's intent still happens.
  let keysAsText = '';
  if (args.keys && port) {
    try {
      for (const { chord } of parseKeys(args.keys)) port.chord(chord);
    } catch {
      keysAsText = args.keys;
    }
  }
  const text = (args.text ?? '') + keysAsText;
  if (text) await cdp.send(undefined, 'Input.insertText', { text });
  for (const { chord, times } of args.keys && !keysAsText ? parseKeys(args.keys) : []) {
    for (let i = 0; i < times; i++) {
      if (!port) throw new LayerError('INVALID_ARGUMENT', 'Keys need an attached page.');
      const { modifiers, key: main } = port.chord(chord);
      for (const m of modifiers) await port.keyDown(m);
      await port.keyDown(main);
      await port.keyUp(main);
      for (const m of [...modifiers].reverse()) await port.keyUp(m);
    }
  }
  const sent = Math.round(performance.now() - t0);
  const after = await settle(ctx, frame);
  const appeared = after && after.mutations > before.mutations ? await newText(ctx, frame, before.mutations + 1) : '';
  const what = [
    text ? `typed ${text.length} characters` : '',
    args.keys && !keysAsText ? `keys ${args.keys}` : '',
    keysAsText ? '(keys were not key names: typed as text)' : '',
  ]
    .filter(Boolean)
    .join(', ');
  return {
    lines: [
      `key · ${what} into ${before.focus} · sent in ${sent} ms`,
      after
        ? changeLine(before, after, Math.round(performance.now() - t0))
        : 'the page went away (a navigation): look again',
      ...(appeared ? [appeared] : []),
    ],
    data: {
      sentMs: sent,
      chars: args.text?.length ?? 0,
      keys: args.keys ?? '',
      into: before.focus,
      changed: !!after && (after.url !== before.url || after.mutations !== before.mutations),
    },
  };
}
