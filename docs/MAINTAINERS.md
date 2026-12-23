# Maintaining @straitlink/mcp

For the Strait team and contributors (moved out of the README on 7 Nov 2026 so the npm page only shows what users need).

## Develop

```sh
npm ci
npm run typecheck     # Node, tests and the Worker
npm test              # unit, protocol, Worker and an end-to-end test against a local engine
npm run build
npm run inspect       # MCP Inspector CLI: lists the tools
npm run docs-index    # rebuild src/docs-index.json from ../site/content/docs
npm run skill:sync    # regenerate skills/strait-setup/SKILL.md from ../site
npm run deploy:check  # wrangler dry run of the production Worker (nothing uploaded)
```

The end-to-end test (`test/integration.test.ts`) starts the real engine from `../redirect-engine` (or
`ENGINE_DIR`) with its in-memory store, runs this server over stdio as a child process, creates a link and reads
it back. It is skipped when no engine checkout with installed dependencies is next to this repo.

## Claude Code skills (maintenance)

The site repo owns it (`site/lib/skill.mjs`, fed by `site.config.json`, so install lines and versions match the
docs). Don't edit this copy by hand: run `npm run skill:sync` (needs `../site` or `SITE_DIR`). The site's tests fail
when this copy drifts.

`skills/strait-troubleshoot`, `skills/strait-events` and `skills/strait-migration` are edited here. They name only
real MCP tools and prompts and link only real docs pages; `test/skills.test.ts` checks both against `src/tools.ts`,
`src/prompts.ts` and `src/docs-index.json`.

## MCP registry listing

`server.json` and the `mcpName` field in `package.json` list this server on the
[official MCP registry](https://registry.modelcontextprotocol.io) as `in.straitlink/mcp`. The registry checks that `mcpName` in the published npm package matches `server.json` `name`
([package types](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/package-types.mdx)).

- **Namespace `in.straitlink/mcp`.** Reverse-DNS of `straitlink.in`, proven with HTTP authentication
  ([authentication](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/authentication.mdx)):
  the site serves the Ed25519 public key at `https://straitlink.in/.well-known/mcp-registry-auth`
  (`v=MCPv1; k=ed25519; p=<public key>`, written by the site's `lib/seo.mjs`), and the private key is the
  `MCP_REGISTRY_PRIVATE_KEY` Actions secret of this repo. No DNS change and no personal login.
- `remotes` lists the hosted server `https://strait.link/mcp` (Streamable HTTP, `Authorization: Bearer` secret key,
  live since 24 Oct 2026), and `repository` points at github.com/strait-link/strait-mcp. The OAuth Worker
  (`mcp.strait.link`) is listed once it has run in production for a week.
- **New version:** release it to npm first (release workflow), then run **Actions → MCP registry → Run workflow**.
  It checks `server.json` against `package.json`, the npm package and the registry schema, then logs in and publishes.
  Without the secret it only validates and stops.
- **New key:** `openssl genpkey -algorithm Ed25519 -out key.pem` (OpenSSL 3, not macOS LibreSSL); the public line is
  `v=MCPv1; k=ed25519; p=$(openssl pkey -in key.pem -pubout -outform DER | tail -c 32 | base64)` (put it in the
  site's `lib/seo.mjs` and deploy the site); the secret is the hex private key,
  `openssl pkey -in key.pem -noout -text | grep -A3 "priv:" | tail -n +2 | tr -d ' :\n'`. Delete `key.pem` after.

## OAuth remote server (mcp.strait.link, live since 23 Dec 2026)

The hosted server above (`strait.link/mcp`) needs a key in a header. This Worker adds OAuth sign-in for clients that
connect by URL (claude.ai connectors, ChatGPT, Claude Code `/mcp`). Decision record: `docs/adr/0005-remote-oauth-worker.md`.

`src/worker.ts` is a Cloudflare Worker serving MCP over Streamable HTTP at `https://mcp.strait.link/mcp`. It answers
404 everywhere unless `REMOTE_MCP=on` (only `env.preview` and `env.production` in `wrangler.jsonc` turn it on).

- **Bearer-key mode:** `Authorization: Bearer st_live_…` on `/mcp`, for clients that take a header.
- **OAuth** (`@cloudflare/workers-oauth-provider`): dynamic client registration (`/register`), `/authorize`, `/token`
  (also RFC 7009 revocation), authorization-server metadata and RFC 9728 protected-resource metadata
  (`/.well-known/oauth-protected-resource/mcp`).
  - Redirect URIs are an exact allow-list (`REDIRECT_URIS` in `src/worker.ts`: claude.ai and claude.com
    `/api/mcp/auth_callback`, `chatgpt.com/connector_platform_oauth_redirect` (the stable callback; we return `iss`,
    RFC 9207), `vscode.dev/redirect`, `insiders.vscode.dev/redirect`, and loopback on any port), no query, checked at
    `/register` and `/authorize`. A host alone is not enough: a custom GPT or another connector lives on chatgpt.com
    too. Add a tool there when it asks.
  - The consent page's CSP `form-action` lists `'self'` and the client's callback origin only: Chrome applies it to
    the 302 after the POST. `scripts/oauth-browser-e2e.mjs` proves Connect and Cancel in a real Chromium.
  - Registered clients expire after 31 days (one day after the longest grant); registrations are also capped across
    all addresses (10 a minute per location) on top of the per-address limit.
  - PKCE S256 for every client. No OAuth scopes: the token can do what the pasted key can, in its workspace.
  - The consent page asks for a secret key, checks it with `GET /v1/links?limit=1`, and keeps it only inside the
    grant, which the provider encrypts with the token (a test checks that KV never holds the key in plain text).
    It shows where the user is sent back to, has a Cancel button (`access_denied` back to the client), and sends
    `X-Frame-Options: DENY`, a strict CSP and `Cache-Control: no-store`.
  - Access tokens last 1 hour; refresh tokens 30 days. Deleting the key in the dashboard ends the connection.
  - Rate limit per address (binding `OAUTH_RATE`, before any KV write): `/register` and consent POSTs 20 a minute,
    `/token` 120 (claude.ai and ChatGPT refresh many users from shared addresses). KV writes are shared with the edge.
  - `/mcp` (both modes) counts 1 against the same `OAUTH_RATE`: 120 requests a minute per address and location.
- **Caller address to the engine** (engine ADR 0305): calls through the `STRAIT_EDGE` binding carry no
  CF-Connecting-IP, so the Worker adds `X-Strait-Client-Ip` (its caller's CF-Connecting-IP) and
  `X-Strait-Binding-Auth` (secret `BINDING_AUTH`, the same value as on `strait-edge`). The edge trusts the address only
  on binding requests with that secret. Without it every MCP user shares one address in the engine's failed-key
  limiter, and one bad key locks all of them out. Set once: `openssl rand -hex 32`, then
  `$W secret put BINDING_AUTH --env production` here and `wrangler secret put BINDING_AUTH` in `redirect-engine/edge`.
  - Later: replace the paste-a-key page with dashboard sign-in that mints a scoped key.
- **`/healthz`** returns `{ ok, service, version, mcp }` with no upstream call, for the post-deploy check.
- The handle `mcp` is reserved (engine migration 0296), so no workspace's links can sit under this domain.

### Try it locally

```sh
cp .dev.vars.example .dev.vars        # REMOTE_MCP=on, STRAIT_API_URL=http://localhost:3000
npm run dev:remote                    # wrangler dev on http://localhost:8787 (local KV, nothing leaves the machine)
curl http://localhost:8787/healthz
npx -y @modelcontextprotocol/inspector@0.17.5   # connect to http://localhost:8787/mcp
```

### Deploy (preview first, then mcp.strait.link)

Needs the Cloudflare account that holds the `strait.link` zone: `CLOUDFLARE_API_TOKEN` from
`ops/bin/strait-env`, `CLOUDFLARE_ACCOUNT_ID` from `redirect-engine/.env`. KV namespaces exist
(`strait-mcp-preview-OAUTH_KV`, `strait-mcp-production-OAUTH_KV`, ids in `wrangler.jsonc`). Bundle ~2.4 MB
(495 KB gzipped).

```sh
cd mcp-server && npm ci
npm run typecheck && npx vitest run && npm run deploy:preflight && npm run deploy:check
W="../ops/bin/strait-env --only CLOUDFLARE_API_TOKEN npx -y wrangler@4.177.0"
# 1. Preview: its own Worker and KV on https://strait-mcp-preview.straitlink.workers.dev
$W deploy --env preview --message "preview <sha>"
#    prove it: the OAuth end-to-end script `BASE=https://strait-mcp-preview.straitlink.workers.dev STRAIT_KEY=… node scripts/oauth-e2e.mjs` (22 checks, official MCP SDK client)
# 2. Production. Before the first deploy, apply engine migration 0296 (reserves the handle `mcp`).
#    The Custom Domain creates the mcp.strait.link DNS record (proxied, Worker-owned) and its certificate;
#    no manual DNS step. The route mcp.strait.link/* is what beats the edge's *.strait.link/* and */* routes
#    (routes win over Custom Domains; the most specific route wins).
$W deploy --env production --message "main <sha>; rollback <previous version id or 'delete custom domain'>"
# 3. Check it
curl -s https://mcp.strait.link/healthz                                     # {"ok":true,...}
curl -s https://mcp.strait.link/.well-known/oauth-protected-resource/mcp    # resource: https://mcp.strait.link/mcp
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://mcp.strait.link/mcp  # 401 (needs a token)
BASE=https://mcp.strait.link STRAIT_KEY=… node scripts/oauth-e2e.mjs             # 22/22
claude mcp add --transport http strait https://mcp.strait.link/mcp          # then /mcp in Claude Code to sign in
```

Rollback, fastest first:
1. `$W rollback <previous version id> --env production` (a code problem; `$W deployments list --env production`).
2. Switch it off: `REMOTE_MCP` to `"off"` in `env.production.vars` and deploy again (every route answers 404).
3. Hand the hostname back to the edge: Cloudflare dashboard → Workers → strait-mcp → Settings → Domains & Routes →
   remove the route `mcp.strait.link/*` (the edge wildcard serves it again at once) and the Custom Domain
   `mcp.strait.link` (its DNS record goes; the `*.strait.link` wildcard record covers it).
Revoking the secret key a user pasted cuts that connection off at the API.
