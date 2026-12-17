// Action notices: the read-only "where the input goes" event the host draws a cursor from. A listener that throws does
// not reach the call, and the box is the target's quad in the top frame's coordinates.
import { describe, expect, it, vi } from 'vitest';
import { Controller } from '../controller';
import type { ActionNotice } from '../controller';
import type { TabHost } from '../ports';
import { topBox } from '../interaction/actionability';

const tabs = {
  onRemoved: () => () => undefined,
  onNavigationTarget: () => () => undefined,
} as unknown as TabHost;

const notice: ActionNotice = {
  sessionId: 's1',
  tool: 'click',
  tabId: 3,
  frameId: 'main',
  point: { x: 50, y: 20 },
  box: { x: 10, y: 10, width: 80, height: 20 },
  target: 'button «Send»',
};

describe('action notices', () => {
  it('go to every listener, a throwing one is ignored, and an unsubscribed one hears nothing more', async () => {
    const controller = await Controller.create({
      attacher: { attach: vi.fn() },
      tabs,
      epochStore: { read: async () => null, write: async () => undefined },
    });
    const heard: ActionNotice[] = [];
    controller.onAction(() => {
      throw new Error('drawing failed');
    });
    const stop = controller.onAction(n => heard.push(n));
    expect(() => controller.notifyAction(notice)).not.toThrow();
    stop();
    controller.notifyAction(notice);
    expect(heard).toEqual([notice]);
  });
});

describe('topBox', () => {
  it('is the bounds of the quad in the top frame: unmoved in the top frame', () => {
    const quad = [10, 10, 90, 10, 90, 30, 10, 30];
    expect(topBox(quad, { x: 50, y: 20 }, { x: 50, y: 20 })).toEqual({ x: 10, y: 10, width: 80, height: 20 });
  });

  it('moves a frame’s quad by the offset between its local point and the top point', () => {
    const quad = [0, 0, 40, 0, 40, 10, 0, 10];
    expect(topBox(quad, { x: 220, y: 105 }, { x: 20, y: 5 })).toEqual({ x: 200, y: 100, width: 40, height: 10 });
  });

  it('bounds a rotated quad', () => {
    const quad = [50, 0, 100, 50, 50, 100, 0, 50];
    expect(topBox(quad, { x: 50, y: 50 }, { x: 50, y: 50 })).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });
});
