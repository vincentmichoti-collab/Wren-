// Tool parameter schemas every provider's tool calling takes the same way. Anthropic reads full JSON Schema; Gemini,
// OpenAI-compatible servers and small local models reject or quietly simplify parts of it ($ref, anyOf/oneOf, type
// lists, untyped objects), and the model then falls back to the simplest call that works. This turns a schema into the
// plain subset they all handle: references inlined, alternatives reduced to one form (the others named in the
// description), one type per field, and nothing that only validators use.

type Node = Record<string, unknown>;

const DROP = new Set(['$schema', '$id', '$comment', 'examples', 'default', 'readOnly', 'writeOnly', 'deprecated']);
const KEEP_FORMATS = new Set(['date-time', 'date', 'enum']);
const MAX_DEPTH = 8;

function resolve(ref: string, root: Node): Node | undefined {
  const m = /^#\/(\$defs|definitions)\/(.+)$/.exec(ref);
  if (!m) return undefined;
  const defs = root[m[1]] as Record<string, Node> | undefined;
  return defs?.[decodeURIComponent(m[2]).replace(/~1/g, '/').replace(/~0/g, '~')];
}

function describe(node: Node, extra: string): string {
  const d = typeof node.description === 'string' ? node.description : '';
  return d ? `${d} (${extra})` : extra;
}

function typeName(v: Node): string {
  if (typeof v.type === 'string') return v.type;
  if (v.properties) return 'object';
  if (v.items) return 'array';
  return 'value';
}

function convert(input: unknown, root: Node, depth: number, seen: Set<string>): unknown {
  if (Array.isArray(input)) return input.map(v => convert(v, root, depth, seen));
  if (!input || typeof input !== 'object') return input;
  let node = input as Node;
  if (depth > MAX_DEPTH)
    return { type: 'object', description: typeof node.description === 'string' ? node.description : '' };

  // $ref: inlined (a recursive one is cut to a plain object).
  if (typeof node.$ref === 'string') {
    const ref = node.$ref;
    const target = seen.has(ref) ? undefined : resolve(ref, root);
    const { $ref: _ref, ...rest } = node;
    void _ref;
    if (!target)
      return { type: 'object', properties: {}, ...(rest.description ? { description: rest.description } : {}) };
    node = { ...target, ...rest };
    seen = new Set(seen).add(ref);
  }

  // allOf: merged into one object.
  if (Array.isArray(node.allOf)) {
    const { allOf, ...rest } = node;
    const merged: Node = { ...rest };
    for (const part of allOf as Node[]) {
      const p = convert(part, root, depth + 1, seen) as Node;
      if (p.properties) merged.properties = { ...((merged.properties as Node) ?? {}), ...(p.properties as Node) };
      if (Array.isArray(p.required))
        merged.required = [...new Set([...((merged.required as string[]) ?? []), ...(p.required as string[])])];
      for (const [k, v] of Object.entries(p)) if (!(k in merged)) merged[k] = v;
    }
    node = merged;
  }

  // anyOf / oneOf: one form. A null alternative is dropped; of several, an object form wins (it carries the most), and
  // the others are named in the description so the model still knows them.
  for (const key of ['anyOf', 'oneOf'] as const) {
    if (!Array.isArray(node[key])) continue;
    const { [key]: alts, ...rest } = node;
    const forms = (alts as Node[]).map(a => convert(a, root, depth + 1, seen) as Node).filter(a => a.type !== 'null');
    if (!forms.length) {
      node = { ...rest, type: 'string' };
      continue;
    }
    const pick = forms.find(f => f.type === 'object' && f.properties) ?? forms[0];
    const others = forms.filter(f => f !== pick).map(typeName);
    node = { ...pick, ...rest };
    if (others.length) node.description = describe(node, `also accepts: ${[...new Set(others)].join(', ')}`);
  }

  const out: Node = {};
  for (const [key, value] of Object.entries(node)) {
    if (DROP.has(key) || key === '$defs' || key === 'definitions') continue;
    if (key === 'format' && !KEEP_FORMATS.has(String(value))) continue;
    if (key === 'const') {
      out.enum = [value];
      continue;
    }
    if (key === 'type' && Array.isArray(value)) {
      const types = value.filter(t => t !== 'null');
      out.type = types[0] ?? 'string';
      continue;
    }
    if (key === 'properties' && value && typeof value === 'object') {
      out.properties = Object.fromEntries(
        Object.entries(value as Node).map(([k, v]) => [k, convert(v, root, depth + 1, seen)]),
      );
      continue;
    }
    if (key === 'additionalProperties' && value && typeof value === 'object') {
      // A typed map: the model sends an object; its values' shape goes into the description.
      out.additionalProperties = true;
      continue;
    }
    out[key] = typeof value === 'object' ? convert(value, root, depth + 1, seen) : value;
  }
  // A field with no type: an object if it has properties, an array if it has items, else text.
  if (!out.type && !out.enum) out.type = out.properties ? 'object' : out.items ? 'array' : 'string';
  if (out.type === 'array' && !out.items) out.items = { type: 'string' };
  if (out.type === 'object' && !out.properties) out.properties = {};
  if (Array.isArray(out.required) && out.properties) {
    const props = out.properties as Node;
    out.required = (out.required as string[]).filter(r => r in props);
    if (!(out.required as string[]).length) delete out.required;
  }
  return out;
}

/** The portable form of a tool's parameters: always an object schema at the top. */
export function portableSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out = convert(schema, schema, 0, new Set()) as Node;
  if (out.type !== 'object') return { type: 'object', properties: {} };
  return out;
}
