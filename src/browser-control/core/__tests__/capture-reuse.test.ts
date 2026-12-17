import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RefRegistry } from '../refs';
import type { Capture } from '../perception/capture';
import { buildObservation } from '../perception/observe';

// A reused capture must give the same outline every time it is built: building must not change the capture.
const pages = [
  'd-clickables',
  'd-deep',
  'd-hidpi',
  'd-layout-table',
  'd-long',
  'form',
  'frames-nested',
  'shadow-closed',
];

describe('a capture built twice', () => {
  for (const page of pages) {
    it(`${page} gives the same outline`, () => {
      const capture = JSON.parse(readFileSync(`${__dirname}/payloads/${page}.capture.json`, 'utf8')) as Capture;
      const registry = new RefRegistry('t');
      const options = { mode: 'all' as const, budget: 30_000 };
      const first = buildObservation(capture, registry, options);
      const second = buildObservation(capture, registry, options);
      expect(second.body).toBe(first.body);
      expect(second.refs).toEqual(first.refs);
    });
  }
});
