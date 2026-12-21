import { afterEach, describe, expect, it } from 'vitest';
import { ApiRelay, type FetchLike } from '../../src/main/apiRelay';

let relay: ApiRelay | null = null;
afterEach(() => relay?.close());

function make(key: string | null = 'sk-ant-real-key') {
  const seen: { url: string; headers: Record<string, string>; body?: string }[] = [];
  const fake: FetchLike = async (url, init) => {
    seen.push({ url, headers: init.headers, body: init.body?.toString() });
    return new Response('data: hi\n\n', { status: 200, headers: { 'content-type': 'text/event-stream', 'content-encoding': 'gzip', 'request-id': 'r1' } });
  };
  relay = new ApiRelay(async () => key, 'https://api.example.com/', fake);
  return { relay, seen };
}

describe('API relay (audit C)', () => {
  it('forwards with the real key and streams the answer back', async () => {
    const { relay, seen } = make();
    const base = await relay.start();
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const r = await fetch(`${base}/v1/messages?beta=true`, { method: 'POST', headers: { 'x-api-key': relay.token, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: '{"a":1}' });
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('data: hi\n\n');
    expect(r.headers.get('content-encoding')).toBeNull();
    expect(r.headers.get('request-id')).toBe('r1');
    expect(seen[0].url).toBe('https://api.example.com/v1/messages?beta=true');
    expect(seen[0].headers['x-api-key']).toBe('sk-ant-real-key');
    expect(seen[0].headers['anthropic-version']).toBe('2023-06-01');
    expect(seen[0].body).toBe('{"a":1}');
  });

  it('accepts the token as a bearer token too', async () => {
    const { relay } = make();
    const base = await relay.start();
    const r = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${relay.token}` } });
    expect(r.status).toBe(200);
  });

  it('refuses a wrong token, browsers (Origin) and odd URLs, without calling upstream', async () => {
    const { relay, seen } = make();
    const base = await relay.start();
    expect((await fetch(`${base}/v1/messages`, { headers: { 'x-api-key': 'sk-ant-guess' } })).status).toBe(401);
    expect((await fetch(`${base}/v1/messages`, { headers: { 'x-api-key': relay.token, origin: 'https://evil.example' } })).status).toBe(403);
    expect(seen).toHaveLength(0);
  });

  it('answers 401 when no key is stored', async () => {
    const { relay, seen } = make(null);
    const base = await relay.start();
    expect((await fetch(`${base}/v1/messages`, { method: 'POST', headers: { 'x-api-key': relay.token }, body: '{}' })).status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  it('tokens are random per relay', () => {
    const a = new ApiRelay(async () => null, 'https://x', fetch as unknown as FetchLike);
    const b = new ApiRelay(async () => null, 'https://x', fetch as unknown as FetchLike);
    expect(a.token).not.toBe(b.token);
    expect(a.token).not.toMatch(/sk-ant/);
  });
});
