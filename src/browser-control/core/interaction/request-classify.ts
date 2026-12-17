// The network side of the write gate: classifies an outgoing request that a click set off, from its method, address
// and body, without a model. The button classifier (classify.ts) judges what a control says it does; this judges what
// the page actually sends, so a generic "Confirm" div that posts an order is still caught.
// Like the button classifier it errs toward asking for payments and deletions, and it stays quiet for reads, GraphQL
// queries and telemetry, so that a click does not turn into a stream of prompts.

export type RequestCategory = 'pay' | 'delete' | 'submit';

export interface OutgoingRequest {
  method: string;
  url: string;
  /** The body when Chrome includes it; large bodies may be missing. */
  postData?: string;
}

export interface RequestJudgement {
  category: RequestCategory;
  /** Plain words for the user and the audit, naming what was matched. */
  reason: string;
  /** "POST shop.example/api/checkout" (no query string: it can hold tokens). */
  summary: string;
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Paths of beacons, logging and analytics: never asked about. */
const TELEMETRY =
  /(?:^|[/._-])(?:log|logs|logging|track|tracking|analytics|collect|metrics|beacon|telemetry|events?|ping|rum|sentry|stats|pixel|impression|heartbeat|csp-report|report-uri|vitals)(?:$|[\s/._-])/i;

const PAY =
  /(?:checkout|check[-_]?out|payment|payments|pay(?:now)?(?:$|[\s/._-])|purchase|place[-_]?order|submit[-_]?order|create[-_]?order|orders?(?:$|[\s/._-])|billing|charge|subscribe|subscription|transaction|transfer|donat|buy(?:$|[\s/._-])|cart\/confirm)/i;

const DELETE = /(?:delete|remove|destroy|erase|purge|cancel[-_]?(?:order|subscription|account)|close[-_]?account)/i;

const SEND =
  /(?:send|submit|post(?:$|[\s/._-])|publish|tweet|comment|reply|message|messages|share|invite|apply|book|reserve|signup|sign[-_]?up|register)/i;

/** Body fields that put money in a request. */
const MONEY_FIELDS = /"(?:amount|total|grand_?total|price|payment_?method|card_?(?:number|token)|currency)"\s*:/i;

function safeUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/** The GraphQL operation in a body: its kind and name, when the body is a GraphQL request. */
export function graphqlOperation(postData: string | undefined): { kind: string; name: string } | null {
  if (!postData) return null;
  let body: unknown;
  try {
    body = JSON.parse(postData);
  } catch {
    return null;
  }
  const first = Array.isArray(body) ? body[0] : body;
  if (!first || typeof first !== 'object') return null;
  const { query, operationName } = first as { query?: unknown; operationName?: unknown };
  if (typeof query !== 'string' && typeof operationName !== 'string') return null;
  const head = typeof query === 'string' ? /^\s*(query|mutation|subscription)\b\s*([A-Za-z_]\w*)?/.exec(query) : null;
  // A persisted query sends only its name; without the text its kind is unknown, and the name is all there is to go on.
  const kind = head?.[1] ?? (typeof query === 'string' ? 'query' : 'unknown');
  const name = (typeof operationName === 'string' && operationName) || head?.[2] || '';
  return { kind, name };
}

/** Splits camelCase and snake_case words so "placeOrder" matches like "place-order". */
function words(text: string): string {
  return text.replace(/([a-z])([A-Z])/g, '$1-$2');
}

/**
 * Classifies one outgoing request. Returns null for anything that is not a write worth asking about: reads, GraphQL
 * queries, telemetry, and writes with no sign of sending, paying or deleting.
 */
export function classifyRequest(request: OutgoingRequest): RequestJudgement | null {
  const method = request.method.toUpperCase();
  if (!WRITE_METHODS.has(method)) return null;
  const url = safeUrl(request.url);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
  const path = url.pathname;
  const summary = `${method} ${url.host}${path}`;
  if (TELEMETRY.test(path)) return null;

  const gql = graphqlOperation(request.postData);
  if (gql && gql.kind !== 'mutation' && gql.kind !== 'unknown') return null;
  const op = gql?.name ? words(gql.name) : '';
  const subject = `${words(path)} ${op}`.trim();
  const named = op ? `the operation ${gql!.name}` : `the address ${path}`;

  if (PAY.test(subject) || (request.postData && MONEY_FIELDS.test(request.postData) && SEND.test(subject))) {
    return { category: 'pay', reason: `it looks like a payment or an order (${named})`, summary };
  }
  if (method === 'DELETE') return { category: 'delete', reason: 'it is a DELETE request', summary };
  if (DELETE.test(subject)) return { category: 'delete', reason: `it looks like a deletion (${named})`, summary };
  if (gql?.kind === 'mutation' && op && SEND.test(op)) {
    return { category: 'submit', reason: `it sends something (${named})`, summary };
  }
  if (!gql && SEND.test(path)) return { category: 'submit', reason: `it sends something (${named})`, summary };
  return null;
}
