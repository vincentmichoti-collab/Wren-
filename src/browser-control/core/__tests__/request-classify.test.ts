import { describe, expect, it } from 'vitest';
import { classifyRequest, graphqlOperation } from '../interaction/request-classify';

const post = (url: string, postData?: string) => classifyRequest({ method: 'POST', url, postData });

describe('classifyRequest', () => {
  it('ignores reads', () => {
    expect(classifyRequest({ method: 'GET', url: 'https://shop.example/api/checkout' })).toBeNull();
    expect(classifyRequest({ method: 'HEAD', url: 'https://shop.example/api/orders' })).toBeNull();
  });

  it('ignores telemetry', () => {
    expect(post('https://shop.example/api/track', '{"event":"click"}')).toBeNull();
    expect(post('https://shop.example/v1/analytics/collect')).toBeNull();
    expect(post('https://o1.ingest.sentry.io/api/5/envelope/')).toBeNull();
  });

  it('catches payments and orders by address', () => {
    expect(post('https://shop.example/api/checkout/complete')?.category).toBe('pay');
    expect(post('https://shop.example/api/v2/place-order')?.category).toBe('pay');
    expect(post('https://shop.example/orders')?.category).toBe('pay');
  });

  it('catches a generic send that carries money fields', () => {
    expect(post('https://shop.example/api/submit', '{"amount":84.2,"currency":"USD"}')?.category).toBe('pay');
  });

  it('catches GraphQL mutations by operation name, and ignores queries', () => {
    const mutation = JSON.stringify({ operationName: 'PlaceOrder', query: 'mutation PlaceOrder($id: ID!) { x }' });
    expect(post('https://shop.example/graphql', mutation)?.category).toBe('pay');
    const del = JSON.stringify({ query: 'mutation deleteInvoice { deleteInvoice(id: 1) }' });
    expect(post('https://app.example/graphql', del)?.category).toBe('delete');
    const query = JSON.stringify({ operationName: 'CartQuery', query: 'query CartQuery { cart { id } }' });
    expect(post('https://shop.example/graphql', query)).toBeNull();
    const send = JSON.stringify({ query: 'mutation SendMessage { send }' });
    expect(post('https://chat.example/graphql', send)?.category).toBe('submit');
  });

  it('treats a mutation with an unrelated name as no write worth asking about', () => {
    const toggle = JSON.stringify({ query: 'mutation ToggleTheme { toggle }' });
    expect(post('https://app.example/graphql', toggle)).toBeNull();
  });

  it('catches deletions', () => {
    expect(classifyRequest({ method: 'DELETE', url: 'https://app.example/api/items/7' })?.category).toBe('delete');
    expect(post('https://app.example/api/items/7/remove')?.category).toBe('delete');
  });

  it('catches sends', () => {
    expect(post('https://mail.example/api/messages/send')?.category).toBe('submit');
    expect(post('https://social.example/api/comment')?.category).toBe('submit');
  });

  it('leaves the query string out of the summary', () => {
    expect(post('https://shop.example/api/checkout?token=secret')?.summary).toBe('POST shop.example/api/checkout');
  });
});

describe('graphqlOperation', () => {
  it('reads batched and persisted operations', () => {
    expect(graphqlOperation(JSON.stringify([{ query: 'mutation A { a }' }]))).toEqual({ kind: 'mutation', name: 'A' });
    expect(graphqlOperation(JSON.stringify({ operationName: 'Checkout', extensions: {} }))).toEqual({
      kind: 'unknown',
      name: 'Checkout',
    });
    expect(graphqlOperation('not json')).toBeNull();
  });
});
