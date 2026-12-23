# ADR 0005: remote OAuth MCP server at mcp.strait.link

Date: 23 Dec 2026 (V13 lane W2-6, backlog K095)

## Problem
The hosted server `https://strait.link/mcp` takes a secret key in an `Authorization` header. Clients that only speak
MCP OAuth (claude.ai and Claude Desktop custom connectors, ChatGPT connectors, the "Add server by URL" flows) cannot
use it. `src/worker.ts` (OAuth + bearer key, `@cloudflare/workers-oauth-provider`) was built in October but never
deployed; its config still had a placeholder KV id.

## Who it serves
A developer or marketer who adds Strait to an AI tool by URL and expects a sign-in page instead of a header.

## Options
1. **Do nothing.** Header-only clients keep working; URL-only clients cannot connect. (A competitor ships OAuth MCP.)
2. **OAuth inside the engine** (`strait.link/mcp`). Puts token storage, client registration and a consent page in the
   Express server, a second auth system next to Supabase auth. More surface on the redirect path's host.
3. **Deploy the existing Worker (chosen).** Cloudflare's maintained OAuth 2.1 provider library (PKCE S256 only, hashed
   tokens, grant props encrypted with the token, RFC 7591 registration, RFC 7009 revocation, RFC 8414 + RFC 9728
   metadata). No engine change; the Worker calls the public API with the user's key like any client.
4. Dashboard sign-in that mints a scoped key instead of the paste-a-key page. Better UX, but needs an engine endpoint
   and a dashboard screen; it can replace the consent page later without changing the OAuth side.

Reuse: the provider library, `createStraitServer()` (same tools as npm and hosted), `StraitClient`.

## Security (STRIDE)
- **Spoofing / phishing:** registration is open (DCR), so anyone can register a client named "Claude". Redirect URIs
  are therefore an exact allow-list (`REDIRECT_URIS`: the claude.ai / claude.com `/api/mcp/auth_callback`, ChatGPT's
  stable `connector_platform_oauth_redirect`, `vscode.dev/redirect`, `insiders.vscode.dev/redirect`, plus loopback
  http/https on any port for CLI and desktop tools), checked at `/register` and again at `/authorize`. Hosts alone are
  not enough (review 23 Dec): a custom GPT callback (`chatgpt.com/aip/g-…/oauth/callback`) or another connector's
  `chatgpt.com/connector/oauth/<id>` would hand the code to someone else's account. The consent page shows the return
  host in a box next to the button. Other tools: bearer-key mode, or ask to be added.
- **Consent CSP:** `form-action 'self' <callback origin>`. Chrome enforces form-action on the redirect after the
  POST, so `'self'` alone silently blocked Connect and Cancel (found in review 23 Dec, proven in Chromium).
- **Tampering / code interception:** PKCE is required for every client (the library requires it only for public
  clients); S256 only. Client and redirect are re-parsed from the query on POST, never from the form.
- **Data exposure:** the secret key is stored only inside the grant's props, encrypted with a key derived from the
  token; KV holds token hashes. Tests check KV never holds the key in plain text. Pages send `X-Frame-Options: DENY`,
  a strict CSP (no scripts), `no-store`, `no-referrer`. The Worker never logs keys or tokens.
- **Scope:** no OAuth scopes are advertised (the old `links`/`analytics` scopes were not enforced). A token can do
  exactly what the pasted key can, in that key's workspace only; a read-only key gives a read-only connection (and
  only the read tools are listed).
- **Revocation:** RFC 7009 at `/token` (a refresh token revokes the whole grant). Deleting the key in Dashboard →
  Developer page → Keys ends every connection made with it at once (the API refuses it). Access tokens last 1 hour,
  refresh tokens 30 days.
- **DoS / cost:** KV writes are shared with the edge Worker (930 of the free 1,000 a day on 15 Dec). `/register`,
  `/token` and `/authorize` POSTs are rate limited per address before any KV write (Workers rate-limit binding, per
  location): `/register` and consent 20 a minute, `/token` 120, because claude.ai and ChatGPT refresh every user's token
  from a few shared addresses. Refused registrations write nothing. A refresh loop by a key holder is bounded the same way.

## Architecture
- Separate Worker `strait-mcp`: Custom Domain `mcp.strait.link` (DNS record + certificate) plus the route
  `mcp.strait.link/*`, because the edge's `*.strait.link/*` and `*/*` routes win over a Custom Domain and only a more
  specific route beats them. The handle `mcp` is reserved so no workspace can be shadowed (engine migration 0296, dashboard copy).
- Failure modes: KV down → OAuth fails, bearer-key mode keeps working; engine down → tools fail as on npm. No effect on
  redirects. Rollback = previous Worker version, or `REMOTE_MCP=off` (404 everywhere).
- Scale: one KV read per MCP request plus the API call; fine far past 10M taps a month (taps do not touch it).

## Cost
$0: Workers requests, one KV namespace, a rate-limit binding and a Custom Domain on our own zone.

## Review fixes (23 Dec, strait-mcp#47)
1. CSP `form-action 'self'` blocked the post-consent 302 in Chrome → callback origin added.
2. Host-level redirect allow-list → exact callback URLs.
3. Registered clients now expire after 31 days (`clientRegistrationTTL`), and `/register` has a cap across all
   addresses (10 a minute per location) on top of the per-address one. Residual: the rate-limit binding counts per
   Cloudflare location, so a spread-out attacker can still create more than that across many locations; each refused
   or capped request writes nothing.
