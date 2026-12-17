import { describe, expect, it } from 'vitest';
import { createBridgeHandler } from '../index';
import { bridgeTools } from '../client';

describe('the bridge handler', () => {
  it('offers one way to do each thing: the fast page tools and batch, not their older twins or agent-only tools', () => {
    const names = bridgeTools().map(t => t.name);
    expect(names).toEqual(expect.arrayContaining(['look', 'point', 'key', 'navigate', 'screenshot', 'batch']));
    for (const hidden of ['eval', 'devtools', 'ask_user', 'upload', 'done', 'read_url', 'click', 'type', 'wait']) {
      expect(names).not.toContain(hidden);
    }
  });

  it('runs a listed tool through the runner, and refuses any other name without running it', async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const handle = createBridgeHandler({
      call: async (name, args) => {
        calls.push({ name, args });
        return { text: `ran ${name}`, isError: false };
      },
    });
    const list = (await handle('tools/list', {})) as { tools: Array<{ name: string }> };
    expect(list.tools.length).toBeGreaterThan(5);

    const ok = await handle('tools/call', { name: 'point', arguments: { x: 10, y: 20 } });
    expect(ok).toEqual({ content: [{ type: 'text', text: 'ran point' }], isError: false });
    expect(calls).toEqual([{ name: 'point', args: { x: 10, y: 20 } }]);

    const refused = await handle('tools/call', { name: 'eval', arguments: { code: '1' } });
    expect(refused).toMatchObject({ isError: true });
    expect(calls).toHaveLength(1);
  });

  it('runs a batch in order in one call and stops at the first failure', async () => {
    const calls: string[] = [];
    const handle = createBridgeHandler({
      call: async name => {
        calls.push(name);
        return { text: `ran ${name}`, isError: name === 'key' };
      },
    });
    const out = (await handle('tools/call', {
      name: 'batch',
      arguments: {
        steps: [{ tool: 'point', args: { x: 1, y: 2 } }, { tool: 'key', args: { keys: 'Enter' } }, { tool: 'look' }],
      },
    })) as { content: Array<{ text?: string }>; isError: boolean };
    expect(calls).toEqual(['point', 'key']);
    expect(out.isError).toBe(true);
    expect(out.content.map(c => c.text).join('\n')).toMatch(/stopped: steps 3–3 not run/);
  });

  it('rejects methods it does not serve', async () => {
    const handle = createBridgeHandler({ call: async () => ({ text: '', isError: false }) });
    await expect(handle('resources/list', {})).rejects.toThrow(/Method not found/);
  });
});
