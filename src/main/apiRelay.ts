// Local API relay (audit finding C).
//
// In API-key mode Claude Code needs credentials for the Messages API, and every
// shell command it runs inherits its environment. Handing it the real key means
// `printenv ANTHROPIC_API_KEY` in any command leaks it. Instead Claude Code gets
//   ANTHROPIC_BASE_URL = http://127.0.0.1:<random port>
//   ANTHROPIC_API_KEY  = a random token that only this relay accepts
// and the relay, running in Atelier's main process, adds the real key and
// forwards the request to the real API. The real key never leaves the main
// process; the token is worthless once Atelier quits and cannot be used from a
// browser (requests with an Origin header are refused, no CORS).
//
// Limit (documented in SECURITY.md): while Atelier runs, a command Claude runs
// could use the token to send its own requests through the relay.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: Buffer; signal: AbortSignal }) => Promise<Response>;

const HOP_BY_HOP = new Set(['host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'content-length', 'accept-encoding', 'x-api-key', 'authorization', 'origin', 'referer']);
const MAX_BODY = 64 * 1024 * 1024;

export class ApiRelay {
  readonly token = `atelier-relay-${randomBytes(24).toString('hex')}`;
  private server: http.Server | null = null;
  private starting: Promise<string> | null = null;

  constructor(
    private getKey: () => Promise<string | null>,
    private upstream: string,
    private doFetch: FetchLike,
  ) {}

  /** Starts once; resolves with the base URL Claude Code should use. */
  start(): Promise<string> {
    this.starting ??= new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        // e.g. Claude Code is stopped while it still sends its request
        this.handle(req, res).catch(() => res.destroy());
      });
      srv.on('error', (e) => {
        this.starting = null; // the next call tries again instead of failing until Atelier restarts
        reject(e);
      });
      srv.listen(0, '127.0.0.1', () => {
        this.server = srv;
        resolve(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`);
      });
    });
    return this.starting;
  }

  close() {
    this.server?.close();
    this.server = null;
    this.starting = null;
  }

  private authorized(req: http.IncomingMessage) {
    const given = String(req.headers['x-api-key'] ?? '').trim() || String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();
    const a = Buffer.from(given);
    const b = Buffer.from(this.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const fail = (code: number, message: string) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: code === 401 ? 'authentication_error' : 'api_error', message } }));
    };
    // browsers always send Origin on cross-site requests; Claude Code never does
    if (req.headers.origin) return fail(403, 'Not allowed');
    if (!req.url || !req.url.startsWith('/') || req.url.startsWith('//')) return fail(400, 'Bad request');
    if (!this.authorized(req)) return fail(401, 'Invalid relay token');
    const key = await this.getKey();
    if (!key) return fail(401, 'No API key is stored in Atelier');

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) return fail(413, 'Request too large');
      chunks.push(c as Buffer);
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || HOP_BY_HOP.has(k.toLowerCase())) continue;
      headers[k] = Array.isArray(v) ? v.join(', ') : v;
    }
    headers['x-api-key'] = key;

    const ac = new AbortController();
    res.on('close', () => ac.abort());
    let upstreamRes: Response;
    try {
      const body = chunks.length && req.method !== 'GET' && req.method !== 'HEAD' ? Buffer.concat(chunks) : undefined;
      upstreamRes = await this.doFetch(this.upstream.replace(/\/+$/, '') + req.url, { method: req.method ?? 'GET', headers, body, signal: ac.signal });
    } catch (e) {
      return fail(502, `Could not reach the Anthropic API: ${(e as Error).message}`);
    }
    const out: Record<string, string> = {};
    upstreamRes.headers.forEach((v, k) => {
      // fetch already decoded the body
      if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) out[k] = v;
    });
    res.writeHead(upstreamRes.status, out);
    try {
      if (upstreamRes.body) for await (const chunk of upstreamRes.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk);
      res.end();
    } catch {
      res.destroy();
    }
  }
}
