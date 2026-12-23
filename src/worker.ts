/**
 * Remote MCP server on Cloudflare Workers (planned at mcp.strait.link). NOT DEPLOYED:
 * every request gets 404 unless the REMOTE_MCP var is "on" (wrangler.jsonc keeps it "off").
 *
 * Two ways in, both on POST /mcp (Streamable HTTP, stateless, JSON responses):
 *  1. Bearer-key mode: `Authorization: Bearer st_live_…` — a secret key, used as-is.
 *  2. OAuth (@cloudflare/workers-oauth-provider): the client registers itself (/register),
 *     sends the user to /authorize, gets a token from /token (which also revokes, RFC 7009).
 *     The consent page asks the user to paste a secret key, which is verified against the API
 *     and kept encrypted in the grant (the provider encrypts props with the token). The token
 *     can do exactly what that key can (its workspace, its access); deleting the key in the
 *     dashboard ends every connection made with it. ADR docs/adr/0005-remote-oauth-worker.md.
 */
import { AuthorizationError, OAuthProvider, authorizationErrorRedirect, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { StraitClient, isSecretKey } from './client.js';
import { createStraitServer, SERVER_VERSION, toolsForKey } from './server.js';

export interface Env {
  /** "on" enables the server; anything else answers 404 everywhere. */
  REMOTE_MCP?: string;
  STRAIT_API_URL?: string;
  /**
   * Service binding to the strait-edge Worker (production). A Worker on the strait.link zone cannot fetch() a
   * same-zone hostname served by another Worker's route (it would skip the edge and hit the placeholder origin: 522),
   * so API calls go through the binding. Unset on workers.dev and in tests: plain fetch.
   */
  STRAIT_EDGE?: { fetch: typeof fetch };
  /**
   * Secret shared with strait-edge (engine ADR 0305). With it, calls through STRAIT_EDGE carry the caller's address
   * (X-Strait-Client-Ip), so the engine's per-address limits see each MCP user, not one shared Worker address.
   * Sent only through the binding, never over plain fetch. Unset = no address sent (one shared address).
   */
  BINDING_AUTH?: string;
  /** This server's public origin (RFC 9728 resource id = <origin>/mcp). Default https://mcp.strait.link. */
  MCP_ORIGIN?: string;
  OAUTH_KV: KVNamespace;
  /** Per-address limit on the OAuth writes (/register, /token, consent POST) and on /mcp. Missing in tests and local dev. */
  OAUTH_RATE?: { limit(o: { key: string; delta?: number }): Promise<{ success: boolean }> };
  /** Injected by OAuthProvider. */
  OAUTH_PROVIDER: OAuthHelpers;
}

interface GrantProps {
  secretKey: string;
}

const USER_AGENT = `strait-mcp/${SERVER_VERSION} (remote)`;

type ApiEnv = Pick<Env, 'STRAIT_API_URL' | 'STRAIT_EDGE' | 'BINDING_AUTH'>;

/** The API client for one request, as the given key. `request` is the caller's: its Cloudflare address goes along. */
function apiClient(secretKey: string, env: ApiEnv, request: Request): StraitClient {
  const edge = env.STRAIT_EDGE;
  const ip = request.headers.get('cf-connecting-ip');
  const viaEdge: typeof fetch | undefined = edge
    ? (input, init) => {
        if (!env.BINDING_AUTH || !ip) return edge.fetch(input, init);
        const headers = new Headers(init?.headers);
        headers.set('x-strait-client-ip', ip);
        headers.set('x-strait-binding-auth', env.BINDING_AUTH);
        return edge.fetch(input, { ...init, headers });
      }
    : undefined;
  return new StraitClient({ apiUrl: env.STRAIT_API_URL, secretKey, userAgent: USER_AGENT, fetch: viaEdge });
}

export async function handleMcp(request: Request, secretKey: string, env: ApiEnv): Promise<Response> {
  const client = apiClient(secretKey, env, request);
  // A read-only key sees only the tools that read. One GET /v1/workspace, only when the tool list is asked for.
  const listsTools = request.method === 'POST' && (await request.clone().text().catch(() => '')).includes('"tools/list"');
  const server = createStraitServer(client, listsTools ? await toolsForKey(client) : undefined);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}

const apiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const props = (ctx as ExecutionContext & { props?: GrantProps }).props;
    if (!props?.secretKey) return new Response('Unauthorized', { status: 401 });
    return handleMcp(request, props.secretKey, env);
  },
};

/** A stable grant owner id derived from the key (no key material, no ':' — the token format reserves it). */
async function keyUserId(secretKey: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secretKey)));
  return `key-${[...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * Headers on every HTML page this Worker serves: no framing (clickjacking), no scripts, no referrer.
 * `formTarget` is the client's callback origin: Chrome applies form-action to the 302 that follows the consent
 * POST, so the form may post to this page and be redirected only to that one (already allow-listed) origin.
 */
function pageHeaders(formTarget?: string): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'x-frame-options': 'DENY',
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${formTarget ? ` ${formTarget}` : ''}; frame-ancestors 'none'; base-uri 'none'`,
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
  };
}

const PAGE_STYLE = `:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 16px;color:#070A10;background:#fff}
input{width:100%;padding:.6rem;font:inherit;border:1px solid #888;border-radius:6px;box-sizing:border-box}
button{margin-top:1rem;margin-right:.5rem;padding:.6rem 1.2rem;font:inherit;border:0;border-radius:6px;background:#FF6A13;color:#070A10;font-weight:600}
button.secondary{background:transparent;color:inherit;border:1px solid #888}
.err{color:#c62828}.muted{opacity:.8;font-size:.9em}
.dest{border:1px solid #888;border-radius:6px;padding:.6rem .8rem}.dest strong{font-size:1.15em}
@media (prefers-color-scheme:dark){body{color:#F3F5F8;background:#0A0E15}input{background:#151B26;color:#F3F5F8}a{color:#FF9A57}.err{color:#FF8A80}}`;

/** The host the user is sent back to, shown on the consent page so they can see where the token goes. */
function returnHost(redirectUri: string): string {
  try {
    const u = new URL(redirectUri);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.host : `${u.protocol}//`;
  } catch {
    return 'an unknown address';
  }
}

export function consentPage(clientName: string, redirectUri: string, error?: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect Strait</title><style>${PAGE_STYLE}</style></head><body>
<h1>Connect ${esc(clientName)} to Strait</h1>
<p>${esc(clientName)} will be able to do what the key you paste can do, in that key's workspace only: a full key creates and changes links, a read-only key only reads.</p>
<p>Paste a secret key from <a href="https://app.straitlink.in/dev/keys" target="_blank" rel="noopener">Dashboard → Developer page → Keys</a> (it starts with <code>st_live_</code>). Create a separate key for this connection: deleting that key later disconnects ${esc(clientName)} at once. It is checked with Strait and stored encrypted with this connection.</p>
<p class="dest">After you connect, you go back to <strong>${esc(returnHost(redirectUri))}</strong>.<br>Only continue if you started this from ${esc(clientName)} and that address is where you use it.</p>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
<form method="post"><label for="k">Secret key</label><input id="k" name="secretKey" type="password" autocomplete="off" required pattern="st_(live|test)_.+">
<button type="submit" name="action" value="connect">Connect</button><button type="submit" name="action" value="deny" class="secondary" formnovalidate>Cancel</button></form></body></html>`;
  return new Response(html, { status: error ? 400 : 200, headers: pageHeaders(new URL(redirectUri).origin) });
}

/** A request the provider rejected before we know where to send the user back (bad client or redirect URI). */
function errorPage(message: string, status = 400): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Strait: cannot connect</title><style>${PAGE_STYLE}</style></head><body>
<h1>This connection request is not valid</h1><p class="err">${esc(message)}</p>
<p>Start again from your AI tool. If it keeps happening, the tool may be misconfigured.</p></body></html>`;
  return new Response(html, { status, headers: pageHeaders() });
}

/** /authorize (consent), /healthz and /. The provider serves /token, /register and the metadata itself. */
const defaultHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/healthz' || url.pathname === '/') {
      // For the post-deploy check (README). No upstream call, no secrets.
      return Response.json({ ok: true, service: 'strait-mcp', version: SERVER_VERSION, mcp: `${url.origin}/mcp` }, { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname !== '/authorize') return new Response('Not found', { status: 404 });
    // The auth request is re-parsed from the query string on both GET and POST (the form posts
    // back to the same URL), so nothing about the client or redirect comes from the form body.
    let authReq: Awaited<ReturnType<OAuthHelpers['parseAuthRequest']>>;
    try {
      authReq = await env.OAUTH_PROVIDER.parseAuthRequest(request);
    } catch (err) {
      if (err instanceof AuthorizationError) {
        // Errors with a verified redirect go back to the client (RFC 6749 4.1.2.1); the rest render here.
        return err.redirectTo ? Response.redirect(err.redirectTo, 302) : errorPage(err.description ?? 'Invalid request.');
      }
      throw err;
    }
    if (!allowedRedirect(authReq.redirectUri)) return errorPage('This app may not receive a Strait sign-in code at that address.');
    // OAuth 2.1 and MCP: PKCE for every client, not only public ones (the provider allows S256 only).
    if (!authReq.codeChallenge) return Response.redirect(authorizationErrorRedirect(authReq, 'invalid_request', 'PKCE (S256) is required.'), 302);
    const client = await env.OAUTH_PROVIDER.lookupClient(authReq.clientId);
    const clientName = client?.clientName || 'This app';
    if (request.method === 'GET') return consentPage(clientName, authReq.redirectUri);
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const form = await request.formData();
    if (form.get('action') === 'deny') {
      return Response.redirect(authorizationErrorRedirect(authReq, 'access_denied', 'The user cancelled.'), 302);
    }
    const secretKey = String(form.get('secretKey') ?? '').trim();
    if (!isSecretKey(secretKey)) return consentPage(clientName, authReq.redirectUri, 'That is not a secret key. It starts with st_live_ (a publishable key, st_pub_…, will not work).');
    try {
      await apiClient(secretKey, env, request).listLinks({ limit: 1 });
    } catch {
      return consentPage(clientName, authReq.redirectUri, 'Strait did not accept that key. Check it in Dashboard → Developer page → Keys (a key is shown only once; create a new one if needed).');
    }
    const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
      request: authReq,
      userId: await keyUserId(secretKey),
      metadata: { label: clientName },
      scope: [],
      props: { secretKey } satisfies GrantProps,
    });
    return Response.redirect(redirectTo, 302);
  },
};

/**
 * Where an authorization code may be sent: these exact AI-tool callbacks, or http/https on this machine
 * (CLI and desktop tools listen on a loopback port). Registration is open, so anything wider could be a page
 * that phishes a key under a familiar client name: a host alone is not enough (a custom GPT's callback, or
 * another ChatGPT connector's /connector/oauth/<id>, lives on chatgpt.com too). Checked at /register and
 * /authorize; no query or fragment. ChatGPT uses the stable callback because we return `iss` (RFC 9207).
 * Add a tool here when it asks (support@straitlink.in); bearer-key mode works for every tool.
 */
export const REDIRECT_URIS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://vscode.dev/redirect',
  'https://insiders.vscode.dev/redirect',
];
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

export function allowedRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.username || u.password || u.hash || u.search) return false;
  if (REDIRECT_URIS.includes(u.origin + u.pathname)) return true;
  return (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK.includes(u.hostname);
}

/** RFC 7591 hook: every redirect URI must pass allowedRedirect. */
function checkRegistration({ clientMetadata }: { clientMetadata: Record<string, unknown> }) {
  const uris = Array.isArray(clientMetadata.redirect_uris) ? clientMetadata.redirect_uris : [];
  const bad = uris.find((u) => typeof u !== 'string' || !allowedRedirect(u));
  if (bad === undefined) return undefined;
  return { code: 'invalid_redirect_uri', description: `Strait sends sign-in codes only to ${REDIRECT_URIS.join(', ')} or this machine (localhost). Use a secret key in the Authorization header instead, or ask support@straitlink.in to add your tool.` };
}

/** A registered client is deleted 31 days after registration, one day after the longest grant it can hold. */
export const CLIENT_REGISTRATION_TTL = 31 * 24 * 60 * 60;

/** Token lifetimes: short access tokens, refresh for 30 days (then the user connects again). */
export const ACCESS_TOKEN_TTL = 60 * 60;
export const REFRESH_TOKEN_TTL = 30 * 24 * 60 * 60;

/**
 * The OAuth endpoints that write to KV (shared with the rest of the account), and how much one POST counts
 * against OAUTH_RATE (120 a minute per address and location): /register and consent 20 a minute, /token 120,
 * because AI tools such as claude.ai refresh every user's token from a few shared addresses.
 */
const OAUTH_WRITES: Record<string, number> = { '/register': 6, '/authorize': 6, '/token': 1 };
/** Every /mcp request (any method, either auth mode) counts 1: 120 a minute per address and location (ADR 0305). */
const MCP_WEIGHT = 1;

const providers = new Map<string, OAuthProvider<Env>>();
function providerFor(origin: string): OAuthProvider<Env> {
  let p = providers.get(origin);
  if (!p) {
    p = new OAuthProvider<Env>({
      apiRoute: '/mcp',
      apiHandler,
      defaultHandler,
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/token',
      clientRegistrationEndpoint: '/register',
      // No OAuth scopes: the pasted key's own access (full, links only, read only) is what the token can do.
      clientRegistrationCallback: checkRegistration,
      clientRegistrationTTL: CLIENT_REGISTRATION_TTL,
      accessTokenTTL: ACCESS_TOKEN_TTL,
      refreshTokenTTL: REFRESH_TOKEN_TTL,
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: 'Strait' },
    });
    providers.set(origin, p);
  }
  return p;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (env.REMOTE_MCP !== 'on') return new Response('Not found', { status: 404 });
    const url = new URL(request.url);
    const weight = url.pathname === '/mcp' ? MCP_WEIGHT : request.method === 'POST' ? OAUTH_WRITES[url.pathname] : undefined;
    if (env.OAUTH_RATE && weight) {
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      const limited = !(await env.OAUTH_RATE.limit({ key: `${url.pathname}:${ip}`, delta: weight })).success ||
        // Every new client is a KV write: also cap registrations from all addresses together (10 a minute per location).
        (url.pathname === '/register' && !(await env.OAUTH_RATE.limit({ key: '/register:all', delta: 12 })).success);
      if (limited) {
        return Response.json({ error: 'slow_down', error_description: 'Too many requests. Wait a minute and try again.' }, { status: 429, headers: { 'retry-after': '60' } });
      }
    }
    const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (url.pathname === '/mcp' && bearer && isSecretKey(bearer)) return handleMcp(request, bearer, env);
    return providerFor((env.MCP_ORIGIN ?? 'https://mcp.strait.link').replace(/\/+$/, '')).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
