import { describe, expect, it } from 'vitest';
import { keysMayWrite } from '../interaction/write-watch';

describe('keysMayWrite', () => {
  it('watches keys that submit or activate', () => {
    for (const keys of ['Enter', 'Control+Enter', 'NumpadEnter', 'Space', ' ', 'line one\nline two'])
      expect(keysMayWrite(keys)).toBe(true);
  });
  it('leaves other keys alone', () => {
    for (const keys of ['Tab', 'ArrowDown', 'Control+a', 'Escape', 'hello']) expect(keysMayWrite(keys)).toBe(false);
  });
});
