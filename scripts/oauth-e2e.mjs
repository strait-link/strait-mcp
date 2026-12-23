// End-to-end OAuth proof against a deployed strait-mcp Worker, driven by the official MCP SDK client.
// usage: BASE=https://mcp.strait.link STRAIT_KEY=st_live_… node scripts/oauth-e2e.mjs   (the key is never printed; read-only calls)
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
const BASE = process.env.BASE.replace(/\/$/, '');
const KEY = process.env.STRAIT_KEY;
const REDIRECT = 'http://127.0.0.1:53682/callback';
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };
const redact = (s) => String(s).replaceAll(KEY, '[key]').replace(/st_(live|test)_[A-Za-z0-9_]+/g, 'st_…');

// 1. health + discovery
let r = await fetch(`${BASE}/healthz`); const h = await r.json();
check('healthz', r.status === 200 && h.ok && h.mcp === `${BASE}/mcp`, `version ${h.version}`);
r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
check('no token → 401 + resource_metadata', r.status === 401 && /resource_metadata/.test(r.headers.get('www-authenticate') ?? ''), r.headers.get('www-authenticate'));
const as = await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json();
check('AS metadata: S256 only, revocation, no scopes', JSON.stringify(as.code_challenge_methods_supported) === '["S256"]' && as.revocation_endpoint && !(as.scopes_supported ?? []).length, `issuer ${as.issuer}`);
const pr = await (await fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json();
check('protected resource metadata', pr.resource === `${BASE}/mcp`);

// 2. redirect allow-list at /register
r = await fetch(`${BASE}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://evil.example/cb'], token_endpoint_auth_method: 'none' }) });
check('register evil redirect → 400 invalid_redirect_uri', r.status === 400 && (await r.json()).error === 'invalid_redirect_uri');

// 3. the real SDK OAuth flow (DCR → authorize → consent → code → token)
let clientInfo, tokens, verifier, authUrl;
const provider = {
  get redirectUrl() { return REDIRECT; },
  get clientMetadata() { return { client_name: 'Strait OAuth proof', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; },
  state: () => 'proof-state-1',
  clientInformation: () => clientInfo, saveClientInformation: (c) => { clientInfo = c; },
  tokens: () => tokens, saveTokens: (t) => { tokens = t; },
  redirectToAuthorization: (u) => { authUrl = u; },
  saveCodeVerifier: (v) => { verifier = v; }, codeVerifier: () => verifier,
};
const mk = () => new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { authProvider: provider });
let client = new Client({ name: 'strait-oauth-proof', version: '1.0.0' });
try { await client.connect(mk()); check('connect without token should not succeed', false); } catch (e) { check('SDK got 401 and started OAuth (DCR done)', !!authUrl && !!clientInfo?.client_id, `authorize ${authUrl?.pathname}`); }
check('SDK sent PKCE S256', authUrl?.searchParams.get('code_challenge_method') === 'S256');

// consent page (what the user sees)
r = await fetch(authUrl); const html = await r.text();
check('consent page 200 + no framing + CSP + no-store', r.status === 200 && r.headers.get('x-frame-options') === 'DENY' && /frame-ancestors 'none'/.test(r.headers.get('content-security-policy')) && r.headers.get('cache-control') === 'no-store');
check('consent page names the client and the return host', html.includes('Connect Strait OAuth proof to Strait') && html.includes('<strong>127.0.0.1:53682</strong>'));
// wrong key refused
r = await fetch(authUrl, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ action: 'connect', secretKey: 'st_live_not_a_real_key_000000' }) });
check('a key Strait does not accept → 400 on the form', r.status === 400 && /did not accept/.test(await r.text()));
// user pastes the real key
r = await fetch(authUrl, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ action: 'connect', secretKey: KEY }) });
const loc = new URL(r.headers.get('location'));
check('consent → 302 to the loopback redirect with code + state', r.status === 302 && loc.origin + loc.pathname === REDIRECT && loc.searchParams.get('code') && loc.searchParams.get('state') === 'proof-state-1');
const t0 = mk(); await t0.finishAuth(loc.searchParams.get('code'));
check('token exchange (PKCE verified) → access + refresh', !!tokens?.access_token && !!tokens?.refresh_token && tokens.expires_in === 3600 && !tokens.access_token.includes('st_live'));

// 4. use it
client = new Client({ name: 'strait-oauth-proof', version: '1.0.0' });
await client.connect(mk());
const sv = client.getServerVersion();
const tl = await client.listTools();
check('initialize + tools/list over OAuth', tl.tools.length >= 20, `serverInfo ${sv.name} ${sv.version}, ${tl.tools.length} tools`);
const call = await client.callTool({ name: 'list_links', arguments: { limit: 1 } });
check('tools/call list_links over OAuth (real API answer)', !call.isError, redact(JSON.stringify(call.content).slice(0, 120)));
await client.close();

// 5. refresh
const oldAccess = tokens.access_token, oldRefresh = tokens.refresh_token;
r = await fetch(`${BASE}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: oldRefresh, client_id: clientInfo.client_id }) });
const nt = await r.json();
check('refresh → new access token', r.status === 200 && nt.access_token && nt.access_token !== oldAccess);
const mcpWith = (tok) => fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' }, body: '{"jsonrpc":"2.0","id":9,"method":"tools/list","params":{}}' });
check('new access token works', (await mcpWith(nt.access_token)).status === 200);

// 6. revocation (RFC 7009 at /token): revoking the refresh token ends the grant
r = await fetch(`${BASE}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: nt.refresh_token ?? oldRefresh, token_type_hint: 'refresh_token', client_id: clientInfo.client_id }) });
check('revoke refresh token → 200', r.status === 200);
check('after revoke: access token → 401', (await mcpWith(nt.access_token)).status === 401);
r = await fetch(`${BASE}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: nt.refresh_token ?? oldRefresh, client_id: clientInfo.client_id }) });
check('after revoke: refresh → 400 invalid_grant', r.status === 400);

// 7. PKCE required even when a client omits it
const noPkce = new URL(`${BASE}/authorize`); for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientInfo.client_id, redirect_uri: REDIRECT, state: 'np' })) noPkce.searchParams.set(k, v);
r = await fetch(noPkce, { redirect: 'manual' });
check('authorize without PKCE → error redirect invalid_request', r.status === 302 && new URL(r.headers.get('location')).searchParams.get('error') === 'invalid_request');

// 8. bearer-key mode still works
r = await mcpWith(KEY); check('bearer-key mode (secret key) still works', r.status === 200);

// 9. rate limit on /register (refused clients, no KV write)
let s429 = 0; for (let round = 0; round < 3 && !s429; round++) { const rs = await Promise.all(Array.from({ length: 40 }, () => fetch(`${BASE}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"redirect_uris":["https://evil.example/cb"]}' }))); s429 = rs.filter((x) => x.status === 429).length; }
check('rate limit: a burst of 40 /register → some 429', s429 > 0, `${s429}/40 got 429`);

const fail = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
