/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The remote (Cloudflare Workers) entry, run in Node with a stub for the Workers
 * runtime module and an in-memory KV. Not deployed; these check the flag, the
 * bearer-key mode and that the OAuth endpoints are wired.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { CLIENT_REGISTRATION_TTL, type Env } from '../src/worker.js';

class MemoryKV {
  private m = new Map<string, string>();
  async get(k: string, opts?: string | { type?: string }) {
    const v = this.m.get(k);
    const type = typeof opts === 'string' ? opts : opts?.type;
    return v === undefined ? null : type === 'json' ? JSON.parse(v) : v;
  }
  values() {
    return [...this.m.values()];
  }
  async put(k: string, v: string) {
    this.m.set(k, v);
  }
  async delete(k: string) {
    this.m.delete(k);
  }
  async list(opts: { prefix?: string } = {}) {
    return { keys: [...this.m.keys()].filter((k) => k.startsWith(opts.prefix ?? '')).map((name) => ({ name })), list_complete: true, cursor: '' };
  }
}

const env = (over: Partial<Env> = {}) => ({ REMOTE_MCP: 'on', STRAIT_API_URL: 'https://api.test', MCP_ORIGIN: 'https://mcp.test', OAUTH_KV: new MemoryKV(), ...over }) as unknown as Env;
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const rpc = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://mcp.test/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });

describe('remote MCP worker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('answers 404 everywhere unless REMOTE_MCP is "on"', async () => {
    for (const flag of [undefined, 'off', 'true']) {
      const r = await worker.fetch(rpc({}), env({ REMOTE_MCP: flag }), ctx);
      expect(r.status, String(flag)).toBe(404);
    }
  });

  it('bearer-key mode: a secret key gets the tool list', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ name: 'w', key: { scope: 'full', prefix: null } }));
    const auth = { authorization: 'Bearer st_live_test_remote' };
    const init = await worker.fetch(
      rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }, auth),
      env(),
      ctx,
    );
    expect(init.status).toBe(200);
    expect(((await init.json()) as any).result.serverInfo.name).toBe('strait');
    const list = await worker.fetch(rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, { ...auth, 'mcp-protocol-version': '2025-06-18' }), env(), ctx);
    expect(list.status).toBe(200);
    const names = ((await list.json()) as any).result.tools.map((t: { name: string }) => t.name);
    expect(names).toHaveLength(34);
    expect(names).toContain('create_link');
  });

  it('bearer-key mode: a read-only key lists only the tools that read; workspace is asked on tools/list only', async () => {
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      seen.push(url.pathname);
      return Response.json({ name: 'w', key: { scope: 'read', prefix: null } });
    });
    const auth = { authorization: 'Bearer st_live_test_readonly', 'mcp-protocol-version': '2025-06-18' };
    const init = await worker.fetch(
      rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }, auth),
      env(),
      ctx,
    );
    expect(init.status).toBe(200);
    expect(seen).toEqual([]);
    const list = await worker.fetch(rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, auth), env(), ctx);
    const names = ((await list.json()) as any).result.tools.map((t: { name: string }) => t.name);
    expect(seen).toEqual(['/v1/workspace']);
    expect(names).toContain('get_link');
    expect(names).not.toContain('create_link');
    expect(names).not.toContain('remove_domain');
  });

  it('with the STRAIT_EDGE service binding, API calls go through it (same-zone fetch cannot reach the edge route)', async () => {
    const viaBinding: string[] = [];
    vi.stubGlobal('fetch', async () => {
      throw new Error('global fetch must not be used when STRAIT_EDGE is bound');
    });
    const STRAIT_EDGE = { fetch: async (input: RequestInfo | URL) => (viaBinding.push(new URL(String(input instanceof Request ? input.url : input)).pathname), Response.json({ links: [], nextCursor: null })) };
    const r = await worker.fetch(
      rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_links', arguments: { limit: 1 } } }, { authorization: 'Bearer st_live_test_binding', 'mcp-protocol-version': '2025-06-18' }),
      env({ STRAIT_EDGE } as never),
      ctx,
    );
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).result.isError).toBeFalsy();
    expect(viaBinding).toEqual(['/v1/links']);
  });

  it('a publishable key is not a bearer key: it goes to OAuth, which refuses it', async () => {
    const r = await worker.fetch(rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { authorization: 'Bearer st_pub_live_nope' }), env(), ctx);
    expect(r.status).toBe(401);
  });

  it('no token: 401 with a pointer to the protected-resource metadata', async () => {
    const r = await worker.fetch(rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), env(), ctx);
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate') ?? '').toMatch(/resource_metadata|Bearer/);
  });

  it('serves OAuth discovery metadata for the authorize, token and register endpoints', async () => {
    const r = await worker.fetch(new Request('https://mcp.test/.well-known/oauth-authorization-server'), env(), ctx);
    expect(r.status).toBe(200);
    const meta = (await r.json()) as Record<string, string>;
    expect(meta.authorization_endpoint).toMatch(/\/authorize$/);
    expect(meta.token_endpoint).toMatch(/\/token$/);
    expect(meta.registration_endpoint).toMatch(/\/register$/);
    expect(meta.revocation_endpoint).toMatch(/\/token$/);
    expect(meta.code_challenge_methods_supported).toEqual(['S256']);
    expect(meta.scopes_supported ?? []).toEqual([]);
    const pr = await worker.fetch(new Request('https://mcp.test/.well-known/oauth-protected-resource/mcp'), env(), ctx);
    expect(pr.status).toBe(200);
    expect(((await pr.json()) as { resource: string }).resource).toBe('https://mcp.test/mcp');
  });

  it('/healthz answers without an upstream call (post-deploy check)', async () => {
    const r = await worker.fetch(new Request('https://mcp.test/healthz'), env(), ctx);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, service: 'strait-mcp', mcp: 'https://mcp.test/mcp' });
  });

  describe('OAuth consent page', () => {
    const redirect = 'https://claude.ai/api/mcp/auth_callback';
    const registerReq = (redirectUris: string[], authMethod = 'none') =>
      new Request('https://mcp.test/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Test <Client>', redirect_uris: redirectUris, token_endpoint_auth_method: authMethod }),
      });
    async function register(e: Env) {
      const r = await worker.fetch(registerReq([redirect]), e, ctx);
      expect(r.status).toBe(201);
      return ((await r.json()) as { client_id: string }).client_id;
    }
    const authorizeUrl = (clientId: string, redirectUri = redirect) =>
      `https://mcp.test/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&state=s1&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256`;

    it('shows the client name escaped, where the user goes back to, and anti-framing headers', async () => {
      const e = env();
      const id = await register(e);
      const r = await worker.fetch(new Request(authorizeUrl(id)), e, ctx);
      expect(r.status).toBe(200);
      const html = await r.text();
      expect(html).toContain('Connect Test &lt;Client&gt; to Strait');
      expect(html).toContain('<strong>claude.ai</strong>');
      expect(r.headers.get('x-frame-options')).toBe('DENY');
      expect(r.headers.get('content-security-policy')).toMatch(/frame-ancestors 'none'/);
      // Chrome checks form-action on the 302 after the POST too: the callback origin must be listed, nothing wider.
      expect(r.headers.get('content-security-policy')).toMatch(/form-action 'self' https:\/\/claude\.ai;/);
      expect(r.headers.get('cache-control')).toBe('no-store');
    });

    it('a redirect URI the client did not register gets an error page, not a redirect', async () => {
      const e = env();
      const id = await register(e);
      const r = await worker.fetch(new Request(authorizeUrl(id, 'https://evil.example/cb')), e, ctx);
      expect(r.status).toBe(400);
      expect(r.headers.get('location')).toBeNull();
      expect(await r.text()).toMatch(/not valid/);
    });

    it('registration: only AI-tool https hosts and this machine (loopback) may receive a code', async () => {
      for (const ok of [[redirect], ['https://claude.com/api/mcp/auth_callback'], ['https://chatgpt.com/connector_platform_oauth_redirect'], ['https://vscode.dev/redirect'], ['http://127.0.0.1:33418/callback'], ['http://localhost:6274/oauth/callback']]) {
        expect((await worker.fetch(registerReq(ok), env(), ctx)).status, ok[0]).toBe(201);
      }
      // Host alone is not enough: a custom GPT or another connector on the same host would receive the code.
      for (const bad of [['https://evil.example/cb'], [redirect, 'https://evil.example/cb'], ['https://claude.ai.evil.example/cb'], ['https://user@claude.ai/cb'],
        ['https://chatgpt.com/aip/g-123/oauth/callback'], ['https://chatgpt.com/connector/oauth/abc'], ['https://claude.ai/other'], [`${redirect}?x=1`], ['https://vscode.dev/redirect/x']]) {
        const r = await worker.fetch(registerReq(bad), env(), ctx);
        expect(r.status, bad.join(' ')).toBe(400);
        // The provider itself refuses some (user@host) as invalid_client_metadata; ours answer invalid_redirect_uri.
        expect(((await r.json()) as { error: string }).error).toMatch(/^invalid_(redirect_uri|client_metadata)$/);
      }
    });

    it('PKCE (S256) is required even for a confidential client', async () => {
      const e = env();
      const reg = await worker.fetch(registerReq([redirect], 'client_secret_basic'), e, ctx);
      expect(reg.status).toBe(201);
      const id = ((await reg.json()) as { client_id: string }).client_id;
      const noPkce = `https://mcp.test/authorize?response_type=code&client_id=${encodeURIComponent(id)}&redirect_uri=${encodeURIComponent(redirect)}&state=s2`;
      const r = await worker.fetch(new Request(noPkce), e, ctx);
      expect(r.status).toBe(302);
      const loc = new URL(r.headers.get('location')!);
      expect(loc.searchParams.get('error')).toBe('invalid_request');
      expect(loc.searchParams.get('state')).toBe('s2');
    });

    it('registration: a global cap across addresses, and registered clients expire after 31 days', async () => {
      const keys: string[] = [];
      const OAUTH_RATE = { limit: async ({ key, delta }: { key: string; delta?: number }) => (keys.push(`${key} ${delta}`), { success: !key.endsWith(':all') }) };
      const puts: { key: string; ttl?: number }[] = [];
      const kv = new MemoryKV();
      const put = kv.put.bind(kv);
      (kv as any).put = async (k: string, v: string, o?: { expirationTtl?: number }) => (puts.push({ key: k, ttl: o?.expirationTtl }), put(k, v));
      const blocked = await worker.fetch(registerReq([redirect]), env({ OAUTH_KV: kv as never, OAUTH_RATE } as never), ctx);
      expect(blocked.status).toBe(429);
      expect(keys).toEqual([expect.stringMatching(/^\/register:\S+ 6$/), '/register:all 12']);
      expect(puts).toEqual([]);
      const ok = await worker.fetch(registerReq([redirect]), env({ OAUTH_KV: kv as never }), ctx);
      expect(ok.status).toBe(201);
      expect(puts.find((p) => p.key.startsWith('client:'))?.ttl).toBe(CLIENT_REGISTRATION_TTL);
      expect(CLIENT_REGISTRATION_TTL).toBe(31 * 24 * 60 * 60);
    });

    it('rate limit: OAuth writes from one address stop with 429 before touching KV', async () => {
      const kv = new MemoryKV();
      const keys: string[] = [];
      const OAUTH_RATE = { limit: async ({ key, delta }: { key: string; delta?: number }) => (keys.push(`${key} ${delta}`), { success: false }) };
      const r = await worker.fetch(registerReq([redirect]), env({ OAUTH_KV: kv as never, OAUTH_RATE } as never), ctx);
      expect(r.status).toBe(429);
      expect(kv.values()).toEqual([]);
      expect(keys[0]).toMatch(/^\/register:\S+ 6$/);
      // /token counts 1: AI tools refresh many users' tokens from a few shared addresses
      await worker.fetch(new Request('https://mcp.test/token', { method: 'POST', body: '' }), env({ OAUTH_RATE } as never), ctx);
      expect(keys[1]).toMatch(/^\/token:\S+ 1$/);
      // GETs (consent page, metadata) are not counted
      await worker.fetch(new Request('https://mcp.test/.well-known/oauth-authorization-server'), env({ OAUTH_RATE } as never), ctx);
      expect(keys).toHaveLength(2);
    });

    it('an unknown client gets an error page', async () => {
      const r = await worker.fetch(new Request(authorizeUrl('nope')), env(), ctx);
      expect(r.status).toBe(400);
    });

    it('Cancel sends access_denied back to the client with its state', async () => {
      const e = env();
      const id = await register(e);
      const body = new URLSearchParams({ action: 'deny' });
      const r = await worker.fetch(new Request(authorizeUrl(id), { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } }), e, ctx);
      expect(r.status).toBe(302);
      const loc = new URL(r.headers.get('location')!);
      expect(loc.origin + loc.pathname).toBe(redirect);
      expect(loc.searchParams.get('error')).toBe('access_denied');
      expect(loc.searchParams.get('state')).toBe('s1');
    });

    afterEach(() => vi.unstubAllGlobals());

    it('full flow: a valid secret key → code → token → tools/list over OAuth', async () => {
      const seen: string[] = [];
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.startsWith('https://api.test/')) {
          seen.push(`${init?.method ?? 'GET'} ${new URL(url).pathname} ${new Headers(init?.headers).get('authorization')}`);
          return Response.json({ links: [], nextCursor: null });
        }
        throw new Error(`unexpected fetch ${url}`);
      });
      const e = env();
      const id = await register(e);
      const body = new URLSearchParams({ action: 'connect', secretKey: 'st_live_valid_key' });
      const r = await worker.fetch(new Request(authorizeUrl(id), { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } }), e, ctx);
      expect(r.status).toBe(302);
      expect(seen).toEqual(['GET /v1/links Bearer st_live_valid_key']);
      const code = new URL(r.headers.get('location')!).searchParams.get('code');
      expect(code).toBeTruthy();
      const tok = await worker.fetch(
        new Request('https://mcp.test/token', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code', code: code!, client_id: id, redirect_uri: redirect, code_verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk' }),
        }),
        e,
        ctx,
      );
      expect(tok.status).toBe(200);
      const t = (await tok.json()) as { access_token: string; expires_in: number; refresh_token?: string };
      expect(t.expires_in).toBe(3600);
      expect(t.refresh_token).toBeTruthy();
      expect(t.access_token).not.toContain('st_live_');
      // The key is kept only inside the encrypted grant: never in plain text in KV.
      expect((e.OAUTH_KV as unknown as MemoryKV).values().join('\n')).not.toContain('st_live_valid_key');
      const list = await worker.fetch(
        rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, { authorization: `Bearer ${t.access_token}`, 'mcp-protocol-version': '2025-06-18' }),
        e,
        ctx,
      );
      expect(list.status).toBe(200);
      expect(((await list.json()) as any).result.tools).toHaveLength(34);
    });

    it('a publishable key is refused on the consent form without calling the API', async () => {
      const e = env();
      const id = await register(e);
      const body = new URLSearchParams({ action: 'connect', secretKey: 'st_pub_live_x' });
      const r = await worker.fetch(new Request(authorizeUrl(id), { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } }), e, ctx);
      expect(r.status).toBe(400);
      expect(await r.text()).toMatch(/not a secret key/);
    });
  });
});

/**
 * Audit 23 Dec (engine ADR 0305): calls through the STRAIT_EDGE binding carry no CF-Connecting-IP, so the engine saw
 * one address for every MCP user and one caller's fake keys (20 failed-key 401s a minute per IP, then 429) locked all
 * of them out. The Worker now passes its caller's address with the shared BINDING_AUTH secret, and limits /mcp per address.
 */
describe('remote MCP worker: each caller keeps its own address', () => {
  afterEach(() => vi.unstubAllGlobals());
  const BINDING_AUTH = 'binding-secret-for-tests-0123456789abcdef';
  const call = (key: string, ip: string, extra: Record<string, string> = {}) =>
    rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_links', arguments: { limit: 1 } } }, { authorization: `Bearer ${key}`, 'mcp-protocol-version': '2025-06-18', 'cf-connecting-ip': ip, ...extra });

  /** The edge + engine in one stub: the edge's binding check (ADR 0305) and the engine's per-IP failed-key limiter. */
  function edgeAndEngine(goodKey: string) {
    const seen: Headers[] = [];
    const fails = new Map<string, number>();
    const STRAIT_EDGE = {
      fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
        const h = new Headers(init?.headers);
        seen.push(h);
        const ip = h.get('x-strait-binding-auth') === BINDING_AUTH ? (h.get('x-strait-client-ip') ?? 'shared') : 'shared';
        if ((fails.get(ip) ?? 0) >= 20) return Response.json({ error: 'rate_limited' }, { status: 429 });
        if (h.get('authorization') !== `Bearer ${goodKey}`) {
          fails.set(ip, (fails.get(ip) ?? 0) + 1);
          return Response.json({ error: 'invalid key' }, { status: 401 });
        }
        return Response.json({ links: [], nextCursor: null });
      },
    };
    return { STRAIT_EDGE, seen };
  }
  const isError = async (r: Response) => ((await r.json()) as any).result?.isError === true;

  it('two callers through the binding: the one with a bad key is refused, the good one is unaffected', async () => {
    const { STRAIT_EDGE } = edgeAndEngine('st_live_good_key');
    const e = env({ STRAIT_EDGE, BINDING_AUTH } as never);
    for (let i = 0; i < 25; i++) await worker.fetch(call(`st_live_fake_${i}`, '203.0.113.7'), e, ctx);
    const good = await worker.fetch(call('st_live_good_key', '198.51.100.20'), e, ctx);
    expect(good.status).toBe(200);
    expect(await isError(good)).toBe(false);
  });

  it('control: without BINDING_AUTH the same bad caller locks the good one out (the bug)', async () => {
    const { STRAIT_EDGE } = edgeAndEngine('st_live_good_key');
    const e = env({ STRAIT_EDGE } as never);
    for (let i = 0; i < 25; i++) await worker.fetch(call(`st_live_fake_${i}`, '203.0.113.7'), e, ctx);
    expect(await isError(await worker.fetch(call('st_live_good_key', '198.51.100.20'), e, ctx))).toBe(true);
  });

  it("sends Cloudflare's address for the caller, never a header the caller sent", async () => {
    const { STRAIT_EDGE, seen } = edgeAndEngine('st_live_good_key');
    await worker.fetch(call('st_live_good_key', '198.51.100.20', { 'x-strait-client-ip': '10.9.9.9', 'x-strait-binding-auth': 'x' }), env({ STRAIT_EDGE, BINDING_AUTH } as never), ctx);
    expect(seen.at(-1)!.get('x-strait-client-ip')).toBe('198.51.100.20');
    expect(seen.at(-1)!.get('x-strait-binding-auth')).toBe(BINDING_AUTH);
  });

  it('never sends the secret over plain fetch (no binding), nor the address without the secret', async () => {
    const sent: Headers[] = [];
    vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => (sent.push(new Headers(init?.headers)), Response.json({ links: [], nextCursor: null })));
    await worker.fetch(call('st_live_good_key', '198.51.100.20'), env({ BINDING_AUTH } as never), ctx);
    expect(sent.at(-1)!.get('x-strait-binding-auth')).toBeNull();
    expect(sent.at(-1)!.get('x-strait-client-ip')).toBeNull();
    const { STRAIT_EDGE, seen } = edgeAndEngine('st_live_good_key');
    await worker.fetch(call('st_live_good_key', '198.51.100.20'), env({ STRAIT_EDGE } as never), ctx);
    expect(seen.at(-1)!.get('x-strait-client-ip')).toBeNull();
    expect(seen.at(-1)!.get('x-strait-binding-auth')).toBeNull();
  });

  it('the consent form checks the pasted key as the person pasting it', async () => {
    const { STRAIT_EDGE, seen } = edgeAndEngine('st_live_good_key');
    const e = env({ STRAIT_EDGE, BINDING_AUTH } as never);
    const reg = await worker.fetch(new Request('https://mcp.test/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'T', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'none' }) }), e, ctx);
    const id = ((await reg.json()) as { client_id: string }).client_id;
    const url = `https://mcp.test/authorize?response_type=code&client_id=${encodeURIComponent(id)}&redirect_uri=${encodeURIComponent('https://claude.ai/api/mcp/auth_callback')}&state=s1&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256`;
    const body = new URLSearchParams({ action: 'connect', secretKey: 'st_live_fake_consent' });
    await worker.fetch(new Request(url, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '203.0.113.8' } }), e, ctx);
    expect(seen.at(-1)!.get('x-strait-client-ip')).toBe('203.0.113.8');
  });

  it('/mcp is limited per address (OAUTH_RATE), before any API call; another address goes on', async () => {
    const counts = new Map<string, number>();
    const OAUTH_RATE = { limit: async ({ key, delta = 1 }: { key: string; delta?: number }) => {
      counts.set(key, (counts.get(key) ?? 0) + delta);
      return { success: counts.get(key)! <= 120 };
    } };
    const { STRAIT_EDGE, seen } = edgeAndEngine('st_live_good_key');
    const e = env({ STRAIT_EDGE, BINDING_AUTH, OAUTH_RATE } as never);
    for (let i = 0; i < 120; i++) await worker.fetch(call('st_live_good_key', '203.0.113.7'), e, ctx);
    const calls = seen.length;
    const limited = await worker.fetch(call('st_live_good_key', '203.0.113.7'), e, ctx);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect(seen.length).toBe(calls);
    expect([...counts.keys()]).toEqual(['/mcp:203.0.113.7']);
    expect((await worker.fetch(call('st_live_good_key', '198.51.100.20'), e, ctx)).status).toBe(200);
  });
});
