import { describe, expect, it } from 'vitest';
import { portableSchema } from '../portable-schema';

describe('portable tool schemas', () => {
  it('inlines $ref, collapses anyOf to one form and names the others', () => {
    const out = portableSchema({
      type: 'object',
      $defs: { Range: { type: 'object', properties: { start: { type: 'integer' }, end: { type: 'integer' } } } },
      properties: {
        range: { $ref: '#/$defs/Range' },
        payload: { anyOf: [{ type: 'string' }, { type: 'object', properties: { text: { type: 'string' } } }] },
        label: { type: ['string', 'null'] },
        mode: { const: 'fast' },
      },
      required: ['range', 'missing'],
    });
    expect(out).toEqual({
      type: 'object',
      properties: {
        range: { type: 'object', properties: { start: { type: 'integer' }, end: { type: 'integer' } } },
        payload: {
          type: 'object',
          properties: { text: { type: 'string' } },
          description: 'also accepts: string',
        },
        label: { type: 'string' },
        mode: { enum: ['fast'] },
      },
      required: ['range'],
    });
  });

  it('types an untyped list of objects and cuts a recursive reference', () => {
    const out = portableSchema({
      type: 'object',
      definitions: { Node: { type: 'object', properties: { child: { $ref: '#/definitions/Node' } } } },
      properties: { requests: { type: 'array' }, tree: { $ref: '#/definitions/Node' }, opts: { type: 'object' } },
    }) as { properties: Record<string, Record<string, unknown>> };
    expect(out.properties.requests).toEqual({ type: 'array', items: { type: 'string' } });
    expect(out.properties.opts).toEqual({ type: 'object', properties: {} });
    expect((out.properties.tree.properties as Record<string, unknown>).child).toEqual({
      type: 'object',
      properties: {},
    });
  });
});
