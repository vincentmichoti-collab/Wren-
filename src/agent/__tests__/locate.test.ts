import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { ScriptedModel, resolveProfile } from '@src/llm';
import { appendEntry, createConversation } from '@src/store/conversations';
import { closeDb } from '@src/store/db';
import { AgentLoop } from '../loop';
import type { LoopOptions } from '../loop';
import { parseLocated } from '../locate';
import { toolsForRun } from '../tools';
import { FakeHost, FakeLayer, ok } from '../testing/fake-layer';

afterEach(async () => {
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
});

describe('parseLocated', () => {
  it('reads the point in the forms models answer with', () => {
    expect(parseLocated('{"x": 120, "y": 48}')).toEqual({ x: 120, y: 48 });
    expect(parseLocated('x=10.6 y=7')).toEqual({ x: 11, y: 7 });
    expect(parseLocated('The icon is at 300, 41.')).toEqual({ x: 300, y: 41 });
    expect(parseLocated('none')).toBeNull();
    expect(parseLocated('I cannot see it')).toBeNull();
  });
});

async function run(
  script: Array<{ toolCalls: Array<{ name: string; input: unknown; id: string }> }>,
  extra: Partial<LoopOptions>,
) {
  const c = await createConversation({ mode: 'auto' });
  await appendEntry(c.id, { type: 'message', message: { role: 'user', parts: [{ type: 'text', text: 'Send it' }] } });
  const layer = new FakeLayer({
    screenshot: () => ok('screenshot 1000x600', { data: { base64: 'AAAA', mimeType: 'image/jpeg' } }),
  });
  const loop = new AgentLoop({
    conversationId: c.id,
    runId: 'r1',
    model: {
      ref: { providerId: 'p', model: 'm' },
      chat: new ScriptedModel(script).chat(),
      profile: resolveProfile({ kind: 'openai-compatible', modelName: 'm' }),
      reasoning: 'none',
    },
    system: 'sys',
    tools: toolsForRun({ vision: false, locator: true }),
    layer,
    host: new FakeHost(),
    signal: new AbortController().signal,
    emit: () => undefined,
    turnCap: 10,
    frontDoor: false,
    ...extra,
  });
  await loop.run();
  return layer;
}

const done = { name: 'done', input: { outcome: 'success', summary: 'ok' }, id: 'd' };

describe('a "see" target', () => {
  it('is in the target schema only when a locator is set', () => {
    const target = (tools: ReturnType<typeof toolsForRun>) =>
      JSON.stringify(
        (tools.find(t => t.name === 'click')?.parameters as { properties: { target: unknown } }).properties.target,
      );
    expect(target(toolsForRun({ vision: false }))).not.toContain('"see"');
    expect(target(toolsForRun({ vision: false, locator: true }))).toContain('"see"');
  });

  it('is found on a new screenshot by the locator and clicked as that point', async () => {
    const asked: string[] = [];
    const layer = await run(
      [{ toolCalls: [{ name: 'click', input: { target: { see: 'the Send icon' } }, id: 'a' }] }, { toolCalls: [done] }],
      {
        locate: async (image, describe) => {
          asked.push(`${image.data}:${describe}`);
          return { x: 640, y: 300 };
        },
      },
    );
    expect(asked).toEqual(['AAAA:the Send icon']);
    const click = layer.calls.find(c => c.tool === 'click');
    expect(click?.args.target).toEqual({ x: 640, y: 300 });
    // The screenshot is taken just before the click, so the point is in its pixels.
    expect(layer.calls.map(c => c.tool).slice(-2)).toEqual(['screenshot', 'click']);
  });

  it('dispatches nothing when the locator finds nothing, or no locator is set', async () => {
    const none = await run(
      [{ toolCalls: [{ name: 'click', input: { target: { see: 'a unicorn' } }, id: 'a' }] }, { toolCalls: [done] }],
      { locate: async () => 'the locator found no "a unicorn" on the screen.' },
    );
    expect(none.calls.some(c => c.tool === 'click')).toBe(false);
    const unset = await run(
      [{ toolCalls: [{ name: 'click', input: { target: { see: 'Send' } }, id: 'a' }] }, { toolCalls: [done] }],
      {},
    );
    expect(unset.calls.some(c => c.tool === 'click')).toBe(false);
  });
});

describe('the located point in pixels', async () => {
  const { pointsOnGrid, toPixels } = await import('../locate');
  const size = { width: 1000, height: 600 };

  it('scales a Gemini [y, x] answer on the 0-1000 grid', () => {
    expect(pointsOnGrid('gemini-3.5-flash-lite')).toBe(true);
    expect(pointsOnGrid('nvidia/nemotron-3.5-super-vl')).toBe(false);
    expect(toPixels('[500, 250]', size, true)).toEqual({ x: 250, y: 300 });
    expect(toPixels('none', size, true)).toBeNull();
  });

  it('keeps a pixel answer inside the image and refuses one outside it', () => {
    expect(toPixels('{"x": 120, "y": 48}', size, false)).toEqual({ x: 120, y: 48 });
    expect(toPixels('{"x": 1200, "y": 48}', size, false)).toBeNull();
  });
});
