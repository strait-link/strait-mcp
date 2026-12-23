// The OAuth consent journey in a real Chromium (CSP form-action is enforced by the browser, not by fetch).
// usage: BASE=https://mcp.strait.link STRAIT_KEY=st_live_… [PLAYWRIGHT_FROM=<dir with node_modules/playwright-core>]
//        node scripts/oauth-browser-e2e.mjs [outdir]     (the key is typed into the page, never printed)
// For each viewport (1440×900, 390×844) and each callback kind it checks:
//   loopback (http://127.0.0.1:<port>/callback, a real local server): Connect → code → token → tools/list; Cancel → access_denied
//   claude.ai (https://claude.ai/api/mcp/auth_callback): Connect makes the browser request it with code + state
//   (the code is useless to claude.ai without its own state, and expires unused in 10 minutes)
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
const pw = process.env.PLAYWRIGHT_FROM ? createRequire(process.env.PLAYWRIGHT_FROM + '/').resolve('playwright-core') : 'playwright-core';
const pwm = await import(pw);
const chromium = pwm.chromium ?? pwm.default.chromium;
const BASE = process.env.BASE.replace(/\/$/, '');
const KEY = process.env.STRAIT_KEY;
const OUT = process.argv[2];
const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };
const b64 = (b) => b.toString('base64url');

let hits = [];
const cb = http.createServer((req, res) => { hits.push(new URL(req.url, 'http://127.0.0.1')); res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p id="ok">back in the app</p>'); });
await new Promise((r) => cb.listen(0, '127.0.0.1', r));
const LOOP = `http://127.0.0.1:${cb.address().port}/callback`;
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';

async function register(name, redirect) {
  const r = await fetch(`${BASE}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: 'none' }) });
  if (r.status !== 201) throw new Error(`register ${r.status}`);
  return (await r.json()).client_id;
}
function authorizeUrl(clientId, redirect, state) {
  const verifier = b64(randomBytes(32));
  const u = new URL(`${BASE}/authorize`);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: redirect, state, code_challenge: b64(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' })) u.searchParams.set(k, v);
  return { url: u.href, verifier };
}

const browser = await chromium.launch();
for (const [w, h] of [[1440, 900], [390, 844]]) {
  const tag = `${w}x${h}`;
  const loopId = await register('Strait browser proof', LOOP);
  const claudeId = await register('Claude', CLAUDE);
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  const csp = []; page.on('console', (m) => /Content Security Policy|form-action/i.test(m.text()) && csp.push(m.text()));
  // The real claude.ai receives the code without our state and moves on; record the request the browser sent it.
  const toClaude = []; page.on('request', (r) => r.url().startsWith(CLAUDE) && toClaude.push(new URL(r.url())));

  // loopback: Connect
  hits = [];
  const a = authorizeUrl(loopId, LOOP, `c-${tag}`);
  await page.goto(a.url);
  const dest = await page.locator('.dest').textContent({ timeout: 3000 }).catch(() => '');
  check(`${tag} consent shows where it sends you`, dest.includes(`127.0.0.1:${cb.address().port}`));
  if (OUT) await page.screenshot({ path: `${OUT}/browser-consent-${tag}.png`, fullPage: true });
  await page.fill('#k', KEY);
  await Promise.all([page.waitForURL(`${LOOP}**`, { timeout: 15000 }).catch(() => {}), page.click('button[value=connect]')]);
  const back = hits.at(-1);
  check(`${tag} Connect → browser lands on the loopback callback with code + state + iss`, page.url().startsWith(LOOP) && back?.searchParams.get('code') && back.searchParams.get('state') === `c-${tag}` && back.searchParams.get('iss') === BASE, page.url().split('?')[0]);
  if (back?.searchParams.get('code')) {
    const t = await (await fetch(`${BASE}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code'), client_id: loopId, redirect_uri: LOOP, code_verifier: a.verifier }) })).json();
    const list = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' });
    const n = (await list.json()).result?.tools?.length;
    check(`${tag} code → token → tools/list`, list.status === 200 && n >= 20, `${n} tools`);
    await fetch(`${BASE}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t.refresh_token, token_type_hint: 'refresh_token', client_id: loopId }) });
  }

  // loopback: Cancel
  hits = [];
  await page.goto(authorizeUrl(loopId, LOOP, `x-${tag}`).url);
  await Promise.all([page.waitForURL(`${LOOP}**`, { timeout: 15000 }).catch(() => {}), page.click('button[value=deny]')]);
  check(`${tag} Cancel → loopback callback with error=access_denied`, hits.at(-1)?.searchParams.get('error') === 'access_denied' && hits.at(-1)?.searchParams.get('state') === `x-${tag}`);

  // claude.ai callback (stubbed in the browser): Connect reaches it
  await page.goto(authorizeUrl(claudeId, CLAUDE, `k-${tag}`).url);
  check(`${tag} consent for Claude shows claude.ai`, (await page.locator('.dest').textContent({ timeout: 3000 }).catch(() => '')).includes('claude.ai'));
  await page.fill('#k', KEY);
  await Promise.all([page.waitForURL((u) => u.hostname === 'claude.ai', { timeout: 15000 }).catch(() => {}), page.click('button[value=connect]')]);
  const cu = toClaude.at(-1) ?? new URL(page.url());
  check(`${tag} Connect → browser reaches claude.ai's callback with code + state`, cu.origin + cu.pathname === CLAUDE && cu.searchParams.get('code') && cu.searchParams.get('state') === `k-${tag}`, page.url().split('?')[0] + ' ' + (await page.locator('.err').textContent({ timeout: 1000 }).catch(() => '')));
  check(`${tag} no CSP violations`, csp.length === 0, csp.join(' | ').slice(0, 200));
  await page.close();
}
await browser.close();
cb.close();
const fail = results.filter((x) => !x).length;
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
