// Resolve and revalidate a target at action time: a few CDP calls, never a snapshot.
import { LayerError } from '../../protocol/errors';
import type { Target } from '../../protocol/schemas';
import { isRefTarget, isSemanticTarget } from '../../protocol/schemas';
import type { ToolContext } from '../controller';
import { checkCancelled } from '../controller';
import type { FrameRecord } from '../ports';
import type { RefRecord } from '../refs';
import { lookupRef, shownName } from '../refs';
import { cleanText } from '../perception/ax';
import type { AXNode } from '../perception/ax';
import type { ONode } from '../perception/outline';
import type { Observation } from '../perception/observe';
import { observeTab, recentObservation } from '../tools/observe';
import { NodeArg } from '../probe-client';
import { fingerprint } from '../hash';
import { quote } from '../text';

export interface ResolvedTarget {
  record: RefRecord;
  frame: FrameRecord;
  frames: FrameRecord[];
  /** The node in the probe's world. Release it when done. */
  objectId: string;
  /** For receipts and prompts: 'button "Delete" in row "INV-1042 Acme Corp Delete"'. */
  description: string;
  /** How the target was named, for the receipt. */
  via: 'ref' | 'semantic' | 'point';
  /**
   * For a point target: the top viewport point (CSS pixels) to act at, instead of the element's centre. A canvas app's
   * cell has no element of its own, so the click goes where the agent pointed, on the element found there.
   */
  requested?: { x: number; y: number };
}

function walk(nodes: ONode[], visit: (n: ONode, ancestors: ONode[]) => void, ancestors: ONode[] = []): void {
  for (const n of nodes) {
    visit(n, ancestors);
    walk(n.children, visit, [...ancestors, n]);
  }
}

/**
 * A record as the observation that matched it showed it: revalidation compares with that print, not with the
 * registry's, which a later capture may have replaced.
 */
function asShown(ctx: ToolContext, observation: Observation, ref: string): RefRecord {
  const record = ctx.controller.registry.get(ref)!;
  const shown = observation.shown.get(ref);
  return shown ? { ...record, ...shown } : record;
}

/**
 * The ref of the one actionable node a semantic target names; it refuses to guess. `fresh` takes a new capture instead
 * of reusing a recent one, for `wait`, which looks for a change the page made on its own.
 */
async function resolveSemantic(
  ctx: ToolContext,
  target: { role: string; name?: string; nth?: number; within?: string },
  fresh = false,
): Promise<RefRecord> {
  const observation = fresh ? await observeTab(ctx) : await recentObservation(ctx);
  const tabId = ctx.tab().tabId;
  let roots = observation.tree;
  if (target.within) {
    let found: ONode | undefined;
    if (/^[a-z]*\d+$/i.test(target.within)) {
      const within = lookupRef(ctx.controller.registry, ctx.session.known, target.within, tabId);
      walk(roots, n => {
        if (!found && n.frameId === within.frameId && n.backendNodeId === within.backendNodeId) found = n;
      });
    } else {
      // A role ("dialog") rather than a ref: the last element of that role, the one opened most recently.
      const role = target.within.toLowerCase();
      walk(roots, n => {
        if (n.role.toLowerCase() === role && n.children.length) found = n;
      });
      if (!found) throw new LayerError('NO_MATCH', `No ${target.within} is on the page`);
    }
    if (!found) throw new LayerError('NODE_DETACHED', `Ref ${target.within} is no longer in the page`);
    roots = found.children;
  }
  const role = target.role.toLowerCase();
  const name = target.name === undefined ? undefined : cleanText(target.name);
  const matches: ONode[] = [];
  const inside = new Map<ONode, ONode[]>();
  walk(roots, (n, ancestors) => {
    if (!n.ref) return;
    if (n.role.toLowerCase() !== role && n.rawRole.toLowerCase() !== role) return;
    if (name !== undefined && n.name !== name) return;
    matches.push(n);
    inside.set(n, [...ancestors]);
  });
  // One control drawn as nested elements of the same role and name (Gmail's account button): the outermost is the
  // control. Chosen by rule before dispatch; the receipt names it.
  if (
    matches.length > 1 &&
    target.nth === undefined &&
    matches.slice(1).every(m => inside.get(m)?.includes(matches[0]))
  )
    matches.length = 1;
  // No exact name: one element of the role whose name contains the given words, case aside ("To" finds "To
  // recipients"). Chosen by rule before dispatch; the receipt names the element acted on.
  // No exact name: nothing is acted on by guess. Elements whose name contains the words are reported, with their refs,
  // so the model chooses (a partial match once opened an unrelated link that happened to contain the word).
  const near: ONode[] = [];
  if (!matches.length && name) {
    const want = name.toLowerCase();
    walk(roots, n => {
      if (!n.ref) return;
      if (n.role.toLowerCase() !== role && n.rawRole.toLowerCase() !== role) return;
      if (n.name.toLowerCase().includes(want)) near.push(n);
    });
  }
  const label = `${target.role}${name !== undefined ? ` ${quote(name)}` : ''}`;
  if (!matches.length)
    throw new LayerError(
      'NO_MATCH',
      near.length
        ? `No element is named exactly ${label}. Names that contain it: ${near
            .slice(0, 6)
            .map(m => `[${m.ref}] ${m.role} ${quote(m.name, 60)}`)
            .join(', ')}${near.length > 6 ? `, and ${near.length - 6} more` : ''}. Use one of these refs.`
        : `No element matches ${label}`,
    );
  if (target.nth !== undefined) {
    const pick = matches[target.nth];
    if (!pick)
      throw new LayerError(
        'NO_MATCH',
        `Only ${matches.length} elements match ${label}; nth ${target.nth} does not exist`,
      );
    return asShown(ctx, observation, pick.ref!);
  }
  if (matches.length > 1) {
    const list = matches.slice(0, 10).map(m => `[${m.ref}] ${m.role} ${quote(m.name, 60)}`);
    throw new LayerError(
      'AMBIGUOUS_TARGET',
      `${matches.length} elements match ${label}: ${list.join(', ')}${matches.length > 10 ? ', …' : ''}`,
    );
  }
  return asShown(ctx, observation, matches[0].ref!);
}

/** 'button "Delete" in row "…"', using the last observation for the enclosing row or list item. */
export function describeTarget(ctx: ToolContext, record: RefRecord): string {
  const role = record.print.role === 'Iframe' ? 'iframe' : record.print.role;
  const name = shownName(record.print);
  let text = `${role}${name ? ` ${quote(name)}` : ''}`;
  const tree = ctx.tab().last?.observation.tree;
  if (tree) {
    walk(tree, (n, ancestors) => {
      if (n.ref !== record.ref) return;
      const row = [...ancestors]
        .reverse()
        .find(a => ['row', 'listitem', 'article', 'treeitem'].includes(a.role) && a.name);
      if (row) text += ` in ${row.role} ${quote(row.name, 60)}`;
    });
  }
  return text;
}

/**
 * Revalidation: the ref is known and was shown; its frame still has the same document; the node still resolves; and
 * Chrome's accessibility tree still gives it the role and name the agent was shown.
 */
/** How long a role-and-name target may take to appear (a window still opening after the last action). */
export const APPEAR_BUDGET_MS = 1_500;
const APPEAR_POLL_MS = 100;

/**
 * A role-and-name target, waiting briefly for it to appear: the model may name an element the previous action is
 * still opening. Only "no match" waits; an ambiguous or detached target is reported at once.
 */
async function resolveAppearing(
  ctx: ToolContext,
  target: { role: string; name?: string; nth?: number; within?: string },
  fresh = false,
): Promise<RefRecord> {
  const start = performance.now();
  let again = fresh;
  for (;;) {
    try {
      return await resolveSemantic(ctx, target, again);
    } catch (error) {
      if (!(error instanceof LayerError) || error.code !== 'NO_MATCH') throw error;
      if (performance.now() - start + APPEAR_POLL_MS > APPEAR_BUDGET_MS) throw error;
      checkCancelled(ctx);
      await new Promise(resolve => setTimeout(resolve, APPEAR_POLL_MS));
      again = true;
    }
  }
}

export async function resolveTarget(
  ctx: ToolContext,
  target: Target,
  options: { fresh?: boolean } = {},
): Promise<ResolvedTarget> {
  const tab = ctx.tab();
  let record: RefRecord;
  let via: ResolvedTarget['via'];
  if (isRefTarget(target)) {
    record = lookupRef(ctx.controller.registry, ctx.session.known, target.ref, tab.tabId);
    via = 'ref';
  } else if (isSemanticTarget(target)) {
    record = await resolveAppearing(ctx, target, options.fresh);
    via = 'semantic';
  } else if ('x' in target && 'y' in target && ctx.session.capabilities.has('vision')) {
    const found = await resolvePoint(ctx, target);
    const resolved = await resolveRecord(ctx, found.record, 'point');
    return { ...resolved, requested: found.point };
  } else {
    const capability = 'selector' in target ? 'selector' : 'vision';
    throw new LayerError('CAPABILITY_DISABLED', `This target form needs the "${capability}" capability`);
  }
  return resolveRecord(ctx, record, via);
}

/**
 * A point of the last viewport screenshot, as the element under it: Chrome's hit test at that point (in CSS pixels, the
 * screenshot's pixels divided by its scale), registered as a ref the session is shown, so the action, its gate and its
 * receipt name the element like any other. A point over an embedded frame is the element the hit test finds there.
 */
async function resolvePoint(
  ctx: ToolContext,
  target: { x: number; y: number },
): Promise<{ record: RefRecord; point: { x: number; y: number } }> {
  const tab = ctx.tab();
  const scale = tab.lastShotScale;
  if (!scale) {
    throw new LayerError(
      'INVALID_ARGUMENT',
      'A point target ({x, y}) is in pixels of the last screenshot of this tab: take a screenshot first.',
    );
  }
  const point = { x: target.x / scale, y: target.y / scale };
  const attachment = await ctx.attach();
  const frames = await attachment.topology.frames();
  const top = frames.find(f => !f.parentFrameId) ?? frames[0];
  let hit: { backendNodeId: number; frameId?: string };
  try {
    // The element that would receive a real click at this point: an icon with pointer-events none (Gmail's buttons
    // are full of them) is passed through to the button under it, as the browser itself does.
    hit = await attachment.cdp.send(top.sessionId, 'DOM.getNodeForLocation', {
      x: Math.round(point.x),
      y: Math.round(point.y),
      includeUserAgentShadowDOM: false,
      ignorePointerEventsNone: false,
    });
  } catch {
    throw new LayerError('NOT_VISIBLE', `Nothing is at (${target.x}, ${target.y}) of the last screenshot.`);
  }
  // A point inside an embedded frame is the element the hit test found there: what the model sees is what it clicks.
  const frame = frames.find(f => f.frameId === hit.frameId) ?? top;
  hit = { ...hit, backendNodeId: await originatingElement(attachment.cdp, frame.sessionId, hit.backendNodeId) };
  let role = 'generic';
  let name = '';
  let backendNodeId = hit.backendNodeId;
  try {
    const { nodes } = await attachment.cdp.send<{
      nodes: Array<{
        nodeId: string;
        parentId?: string;
        backendDOMNodeId?: number;
        ignored?: boolean;
        role?: { value?: unknown };
        name?: { value?: unknown };
      }>;
    }>(frame.sessionId, 'Accessibility.getPartialAXTree', { backendNodeId: hit.backendNodeId, fetchRelatives: true });
    // The aim report: the nearest named element at the point (an icon inside a link is reported as the link), so the
    // result says plainly what the point landed on.
    const byId = new Map(nodes.map(n => [n.nodeId, n]));
    let node = nodes.find(n => n.backendDOMNodeId === hit.backendNodeId) ?? nodes[0];
    let shown: typeof node | undefined;
    for (let up: typeof node | undefined = node; up; up = up.parentId ? byId.get(up.parentId) : undefined) {
      const r = typeof up.role?.value === 'string' ? up.role.value : '';
      if (r === 'RootWebArea' || r === 'WebArea') break;
      // The first element the accessibility tree keeps, in case nothing up the chain has a name.
      if (!shown && !up.ignored && up.backendDOMNodeId) shown = up;
      if (typeof up.name?.value === 'string' && up.name.value.trim() && up.backendDOMNodeId) {
        shown = up;
        break;
      }
    }
    // The ref is the element the report names (the link around an icon), not the icon the hit test found: the icon is
    // left out of the accessibility tree, so the check before dispatch could never compare it with what was shown. The
    // input still goes to the point the model chose.
    if (shown) {
      node = shown;
      backendNodeId = shown.backendDOMNodeId!;
    }
    if (typeof node?.role?.value === 'string') role = node.role.value;
    if (typeof node?.name?.value === 'string') name = node.name.value;
  } catch {
    // An element without an accessibility node (a canvas often) keeps the generic role and no name.
  }
  const print = { role, name, tag: '', text: '', nth: null, context: null };
  const record = ctx.controller.registry.assign(
    {
      tabId: tab.tabId,
      sessionId: frame.sessionId,
      frameId: frame.frameId,
      loaderId: frame.loaderId,
      backendNodeId,
    },
    'ax',
    print,
  );
  ctx.session.known.add(tab.tabId, [[record.ref, { source: 'ax', print }]]);
  return { record: { ...record, print }, point };
}

/**
 * The hit test can land on a ::before or ::after pseudo-element (an icon drawn in CSS), which is not an element the
 * page's code or the probe can work with: the element it belongs to is the target. Anything else is returned as is.
 */
async function originatingElement(
  cdp: { send<T>(sessionId: string | undefined, method: string, params?: object): Promise<T> },
  sessionId: string | undefined,
  backendNodeId: number,
): Promise<number> {
  try {
    const { node } = await cdp.send<{ node: { pseudoType?: string; nodeType: number } }>(
      sessionId,
      'DOM.describeNode',
      {
        backendNodeId,
      },
    );
    if (!node.pseudoType && node.nodeType === 1) return backendNodeId;
    const { object } = await cdp.send<{ object: { objectId?: string } }>(sessionId, 'DOM.resolveNode', {
      backendNodeId,
    });
    if (!object.objectId) return backendNodeId;
    const { result } = await cdp.send<{ result: { objectId?: string } }>(sessionId, 'Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: 'function () { return this.element || this.parentElement || this; }',
    });
    const owner = result.objectId ?? object.objectId;
    const { node: real } = await cdp.send<{ node: { backendNodeId: number } }>(sessionId, 'DOM.describeNode', {
      objectId: owner,
    });
    for (const id of new Set([object.objectId, owner]))
      await cdp.send(sessionId, 'Runtime.releaseObject', { objectId: id }).catch(() => undefined);
    return real.backendNodeId;
  } catch {
    return backendNodeId;
  }
}

/** Resolves and revalidates a known record (also used again after the user approved an action). */
export async function resolveRecord(
  ctx: ToolContext,
  record: RefRecord,
  via: ResolvedTarget['via'],
): Promise<ResolvedTarget> {
  const tab = ctx.tab();
  const attachment = await ctx.attach();
  const frames = await attachment.topology.frames();
  ctx.controller.registry.reconcile(tab.tabId, frames);
  // The record may be the session's view (lookupRef); staleness lives on the registry's record.
  if (ctx.controller.registry.get(record.ref)?.stale) {
    // Reported with its reason (STALE_DOCUMENT, FRAME_DETACHED, DEBUGGER_DETACHED).
    lookupRef(ctx.controller.registry, ctx.session.known, record.ref, tab.tabId);
  }
  const frame = frames.find(f => f.frameId === record.frameId);
  if (!frame) throw new LayerError('FRAME_DETACHED', `The frame of ${record.ref} is gone`);
  if (frame.loaderId !== record.loaderId) {
    throw new LayerError('STALE_DOCUMENT', `The frame of ${record.ref} has loaded a new document`);
  }
  const probe = tab.probe!;
  const objectId = await probe.resolve(frame, record.backendNodeId);
  try {
    await revalidate(ctx, frame, record, objectId);
    await checkRecordContext(ctx, frame, record, objectId);
  } catch (error) {
    await probe.release(frame, objectId);
    throw error;
  }
  return { record, frame, frames, objectId, description: describeTarget(ctx, record), via };
}

/**
 * The record context: the target must still sit inside the row it was shown in, and the row must hold the same content.
 * A virtualized list that reuses a row for another record keeps the button's role and name; only the row's content
 * tells the records apart.
 */
async function checkRecordContext(
  ctx: ToolContext,
  frame: FrameRecord,
  record: RefRecord,
  objectId: string,
): Promise<void> {
  const context = record.print.context;
  if (!context) return;
  const probe = ctx.tab().probe!;
  let container: string;
  try {
    container = await probe.resolve(frame, context.backendNodeId);
  } catch {
    throw new LayerError('TARGET_CHANGED', `The row that held ${record.ref} is gone. Nothing was dispatched.`);
  }
  try {
    const found = await probe.call<{ inside: boolean; text: string; shown: string }>(
      frame,
      container,
      'contextOf',
      new NodeArg(objectId),
    );
    if (!found.inside)
      throw new LayerError(
        'TARGET_CHANGED',
        `${record.ref} is no longer inside the row it was shown in. Nothing was dispatched.`,
      );
    // The digest stays internal: it includes what selects and textareas hold, which can be secrets. The message quotes
    // the row's text without them.
    if (fingerprint(found.text) !== context.digest) {
      const now = found.shown ? ` (${quote(found.shown)})` : '';
      throw new LayerError(
        'TARGET_CHANGED',
        `The row of ${record.ref} now holds different content${now}; it may be another record. Nothing was dispatched.`,
      );
    }
  } finally {
    await probe.release(frame, container);
  }
}

/** Why Chrome leaves a node out of the accessibility tree, in words (the names of CDP's `ignoredReasons`). */
const IGNORED_REASONS: Record<string, string> = {
  ariaHiddenElement: 'aria-hidden',
  ariaHiddenSubtree: 'inside an aria-hidden element',
  presentationalRole: 'a presentational role',
  inertElement: 'inert',
  inertSubtree: 'inside an inert element',
  notRendered: 'not rendered',
  notVisible: 'not visible',
};

export type AxIdentity = { role: string; name: string } | { hidden: string };

/**
 * What Chrome's accessibility tree calls a node now: its role and name, or why it gives none. A node hidden from
 * accessibility (aria-hidden) can still be seen and clicked, so a caller must never read "no name" as "no change".
 */
export async function axIdentity(ctx: ToolContext, frame: FrameRecord, backendNodeId: number): Promise<AxIdentity> {
  const attachment = await ctx.attach();
  const { nodes } = await attachment.cdp.send<{ nodes: AXNode[] }>(frame.sessionId, 'Accessibility.getPartialAXTree', {
    backendNodeId,
    fetchRelatives: false,
  });
  const node = nodes.find(n => n.backendDOMNodeId === backendNodeId);
  if (!node) return { hidden: 'it has no accessibility node' };
  if (node.ignored) {
    const reasons = (node.ignoredReasons ?? []).map(r => IGNORED_REASONS[r.name]).filter(Boolean);
    return { hidden: reasons.length ? [...new Set(reasons)].join(', ') : 'ignored' };
  }
  return {
    role: typeof node.role?.value === 'string' ? node.role.value : '',
    name: cleanText(typeof node.name?.value === 'string' ? node.name.value : ''),
  };
}

const NAME_ATTRIBUTES = ['aria-label', 'aria-labelledby', 'title'];

/** The name sources (`nameSources`) that differ, as they are now: attributes and label text, never a value. */
export function changedSources(was: string, now: string): string {
  const a = was.split('\u001f');
  const b = now.split('\u001f');
  const out = NAME_ATTRIBUTES.flatMap((name, i) => (a[i] === b[i] ? [] : [`${name} ${b[i] ? quote(b[i]) : '(none)'}`]));
  const wasLabels = a.slice(NAME_ATTRIBUTES.length).join('\u001f');
  const labels = b.slice(NAME_ATTRIBUTES.length);
  if (wasLabels !== labels.join('\u001f'))
    out.push(labels.length ? `label ${labels.map(l => quote(l)).join(', ')}` : 'no label');
  return out.join(', ') || 'its labels';
}

/**
 * Step 4: compare with what the agent was shown, using the source that produced the observation.
 *
 * A node Chrome leaves out of the accessibility tree has no role and name to compare. When the target is first
 * resolved that is left to actionability, which waits for a hidden element and says why it cannot be used. `strict`
 * is for the moments input is about to be sent to an element that can take it: there, a node that cannot be compared
 * is a changed node (hiding a button from accessibility does not stop a click on it).
 */
async function revalidate(
  ctx: ToolContext,
  frame: FrameRecord,
  record: RefRecord,
  objectId: string,
  strict = false,
): Promise<void> {
  if (record.source === 'layout') {
    // Refs found by layout signals: the tag, the text digest and the other sources of the name (aria-label, title,
    // a field's labels), with one definition on both sides. The gate classifies the name shown, so every source it can
    // come from must be unchanged.
    const probe = ctx.tab().probe!;
    const [state, digest, names] = await Promise.all([
      probe.call<{ tag: string }>(frame, objectId, 'state'),
      probe.call<string>(frame, objectId, 'textDigest'),
      record.print.names === undefined ? undefined : probe.call<string>(frame, objectId, 'nameSources'),
    ]);
    // The digests are compared, never quoted: they include what selects and textareas hold.
    if (state.tag !== record.print.tag || digest !== record.print.text) {
      const was = record.print.name ? `${record.print.tag} ${quote(record.print.name)}` : record.print.tag;
      throw new LayerError(
        'TARGET_CHANGED',
        `${record.ref} was ${was}${state.tag !== record.print.tag ? ` and is now ${state.tag}` : ', and its text has changed'}. Nothing was dispatched.`,
      );
    }
    if (names !== record.print.names) {
      throw new LayerError(
        'TARGET_CHANGED',
        `${record.ref} was ${record.print.tag} ${quote(record.print.name)}, and what its name comes from has changed: now ${changedSources(record.print.names!, names!)}. Nothing was dispatched.`,
      );
    }
    return;
  }
  let live: AxIdentity;
  try {
    live = await axIdentity(ctx, frame, record.backendNodeId);
  } catch (error) {
    throw new LayerError(
      'NODE_DETACHED',
      `${record.ref} is no longer in the page (${error instanceof Error ? error.message : error})`,
    );
  }
  const what = (r: string, n: string) => (n ? `${r} ${quote(n)}` : `an unnamed ${r}`);
  if ('hidden' in live) {
    if (!strict) return;
    // A node taken out of the document is reported the same way; say that instead.
    const state = await ctx.tab().probe!.call<{ connected: boolean }>(frame, objectId, 'state');
    if (!state.connected) {
      throw new LayerError('NODE_DETACHED', `${record.ref} is no longer in the page. Nothing was dispatched.`);
    }
    throw new LayerError(
      'TARGET_CHANGED',
      `${record.ref} was ${what(record.print.role, shownName(record.print))} and is now left out of the accessibility tree (${live.hidden}), so it cannot be compared with what was shown. Nothing was dispatched.`,
    );
  }
  // Any change counts, a name that appears on an unnamed element included: the gate classifies the name shown. The
  // comparison is with Chrome's name at capture, exactly, also when it was printed with a masked value replaced.
  if (live.role !== record.print.role || live.name !== record.print.name) {
    // The live name is quoted as Chrome gives it; a value the tab's observations mask is replaced in it by the
    // result filter, like everywhere else.
    throw new LayerError(
      'TARGET_CHANGED',
      `${record.ref} was ${what(record.print.role, shownName(record.print))} and is now ${what(live.role, live.name)}. Nothing was dispatched.`,
    );
  }
}

/**
 * The target is still what the session was shown, checked at a moment input is about to reach it: after the wait for
 * actionability, which can last seconds and scrolls, and after the page's handlers ran on the layer's own input (the
 * pointer moving over the target, the press). `context` adds the record context, which scrolling a virtualized list or
 * a hover handler can change.
 */
export async function assertAsShown(
  ctx: ToolContext,
  target: ResolvedTarget,
  options: { context: boolean },
): Promise<void> {
  await revalidate(ctx, target.frame, target.record, target.objectId, true);
  if (options.context) await checkRecordContext(ctx, target.frame, target.record, target.objectId);
}
