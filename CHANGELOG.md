# Changelog

## 0.9.8 (29 Dec 2026)

- The offline docs match the website of 29 December: the three-step Firebase move, and country rules through the API only.
- The preview of `pause_link` and `resume_link` says to call that same tool again with `confirm: true` (it named
  `update_link`).
- With no connection, a tool says which address did not answer and what to check, instead of only "fetch failed".
- The bundled `strait-setup` skill has the current SDK versions and pins AsyncStorage to `^2` (3.x did not build in a
  new React Native 0.89 app).

## 0.9.7 (25 Dec 2026)

- `get_top_links` gives each link's own name in `slug` (it gave the internal id, which `get_link` can't open), and
  `compare_analytics` by link adds `slug` to each row.
- A plain date (`2026-12-23`) now means that day in the workspace's own time zone, as on the dashboard, in
  `get_analytics`, `compare_analytics`, `get_top_links`, `get_referrals`, `list_taps` and `list_events`. It meant a UTC
  day, so "yesterday" was off by 5 and a half hours for a workspace in India. ISO date-times and epoch ms are unchanged.

## 0.9.6 (24 Dec 2026)

- Docs search and answers give Google's current end date for Firebase Dynamic Links, 11 January 2027 (Google's FAQ).
- Migration skill: `npx @straitlink/cli move firebase` for links an app made itself, and the end date first (plugin 0.2.5).

- Remote Worker: each MCP caller keeps its own address at the engine (engine ADR 0305). Calls through the edge binding
  carry the caller's CF-Connecting-IP with the shared secret `BINDING_AUTH`, so one caller's bad keys no longer
  trip the engine's failed-key limit for every user; `/mcp` is limited per address too (120 a minute). Not an npm change.
- Remote OAuth server live at `https://mcp.strait.link/mcp` (K095, ADR 0005; Worker `strait-mcp`, not an npm change).
  Redirect URIs are an exact allow-list (claude.ai and claude.com `/api/mcp/auth_callback`, ChatGPT's
  `connector_platform_oauth_redirect`, vscode.dev and insiders.vscode.dev `/redirect`, loopback), the consent page's
  `form-action` lists that callback origin (Chrome blocked the 302 otherwise), clients expire after 31 days, PKCE
  S256 for every client, no unenforced OAuth scopes, per-address rate limit on `/register`, consent and `/token`, API
  calls through a service binding to the edge. `scripts/oauth-e2e.mjs` proves the flow with the official MCP SDK client.

## 0.9.5 (22 Dec 2026)

- Errors, prompts, tool descriptions, the remote consent page, skills, README and SECURITY.md name the V13 dashboard
  places (K016): secret and publishable keys and webhooks are on **Dashboard → Developer page** (the "no secret key"
  errors link https://app.straitlink.in/dev/keys), app details on **Settings → Your app and website** (the
  `setupUrl` that `get_app_setup` returns), QR style on **Settings → Brand look → Your QR codes**, imports on
  **Your links → Bring your links**, test mode in the developer page's step-3 test window. The V4 names
  (Settings → Keys, Setup → Your keys, Apps & stores, Import →, Analytics) are gone; a test fails if they come back.
  Plugin 0.2.4.
- Wording: iPhone install matching is live (proven on a real iPhone 13, iOS 26.1, 22 Dec 2026) and stays off by
  default until the workspace owner switches it on. The server instructions, README and the troubleshoot skill no
  longer call it opt-in. `skills/strait-setup/SKILL.md` and `src/docs-index.json` are generated from the site and
  follow when the site's wording changes (`npm run skill:sync`, `npm run docs-index`).
- Bundled docs rebuilt from the site (`4f05036`).

## 0.9.4 (22 Dec 2026)

- Dependency updates only, no tool or behaviour changes. Lockfile now resolves `hono` 4.13.18 (fixes the `validator()`
  Content-Type bypass advisory), `@hono/node-server` 2.1.8 and `cross-spawn` 7.1.2, all pulled in by
  `@modelcontextprotocol/sdk`. Dev only: vite pinned to 8.3.7 (GHSA-p4f5-76q4-ffq7) via an npm override.
  `npm audit` reports 0 vulnerabilities.

## 0.9.3 (10 Nov 2026)

- Errors, prompts, skills and the listings name the dashboard screens as they are: secret keys are in
  **Dashboard → Settings → Keys** (https://app.straitlink.in/settings#keys), the publishable key in
  **Dashboard → Setup → Your keys**, test mode in **Dashboard → Setup → Test a link**. They used to say
  "Settings → Secret keys" and "Dashboard → Get started", screens the dashboard no longer has. The "no secret key"
  errors carry the link. A test fails if the old names come back. Plugin 0.2.3.
- Bundled docs rebuilt from the site (`30fc87a`, the same fix in the docs).

## 0.9.2 (10 Nov 2026)

- `search_docs` reads the live docs: it downloads `straitlink.in/llms-full.txt` and `llms-recipes.txt` (the files the site
  publishes for AI tools) on first use, keeps them for an hour, then refreshes them in the background. So it quotes the
  SDK versions the site shows today, not the ones from the day this version was published. If the site is slow (3 s),
  down, redirects or sends something that isn't the docs, it uses the copy bundled with this version and tries again in
  5 minutes. The download never includes your query. Answers say which copy they used (`docs: "live"` or `"bundled"`).
  `STRAIT_DOCS_OFFLINE=1` turns the download off. ADR 0004.
- Bundled copy rebuilt from the live site (`492a10c`): Android 0.10.5, iOS 0.11.5, Flutter 0.10.7, React Native 0.11.4, Unity 0.9.5,
  Capacitor 0.4.5, web 0.8.5.

## Claude Code plugin 0.2.2 (10 Nov 2026, no npm release)

- `strait-setup` skill (synced from the site, `npm run skill:sync`): the Verify step starts with `verify_app_setup` (MCP 0.9.0 or later),
  or `strait app verify` (CLI 0.3.6) without the MCP, applies each check's fix and runs it again until `ok` is true, then
  the manual checks. Its install lines carry the 10 Nov SDK versions (Android 0.10.5, iOS 0.11.5, Flutter 0.10.7,
  React Native 0.11.4, Unity 0.9.5, Capacitor 0.4.5, web 0.8.5). Plugin 0.2.2, so installed plugins pick it up.

## 0.9.1 (10 Nov 2026)

- Troubleshooting starts with `verify_app_setup`: the `why_not_open`, `debug_link` and `setup_check` prompts run it first
  and list every check that is not pass or skip with its fix (a links-only key gets a 403 and they go on); `get_started`
  ends with it; the server instructions say to start there when something doesn't work. The `strait-troubleshoot` skill
  has a new first section that walks each check the engine returns (`android_app`, `ios_app`, `app_file`, `sdk_connected`,
  `sdk_current`, `link_opens`, `webhooks`; any unknown) to its fix and the tool to dig in with, then runs it again until
  `ok` is true; without the MCP, `strait app verify` (CLI 0.3.6). iPhone deferred links: "device matching" on, as the docs say.
- Checked for stale advice: SDK versions in `strait-setup` and the `search_docs` index match the registries and the live site
  (unchanged), no web `resolveDeferredLink` advice, 34 tools. Claude Code plugin 0.2.1, so installed plugins pick up the skill.

## 0.9.0 (10 Nov 2026)

- New read tools `get_app_setup` (`GET /v1/app`) and `verify_app_setup` (`GET /v1/app/verify`, engine ADR 0108): the app
  details Strait has, and every setup check as pass / warn / fail / unknown / skip with a plain-words fix, the same checks
  as Dashboard → Setup → Integration health. An AI agent fixes what isn't passing and calls `verify_app_setup` again until
  `ok` is true. Secret key with read or full access (read-only keys see both); nothing secret in either answer. The server
  instructions point at them. ADR 0003.
- `search_docs` index and `strait-setup` skill regenerated from the live site: Android 0.10.4, iOS 0.11.4, Flutter 0.10.6,
  React Native 0.11.3, Unity 0.9.4, Capacitor 0.4.4, web 0.8.4, CLI 0.3.6 (`strait app verify`), and the two new tools.

## 0.8.3 (9 Nov 2026)

- `search_docs` index and skills: websites are no longer told to call `resolveDeferredLink`. Web SDK 0.8.3 deprecated it (it sends nothing and always answers `matched: false`; removed in 0.9.0): deferred links resolve inside the app, through the app SDKs. The web docs now point at `reportWebOpen` (count a visit from a tap) and `trackEvent`. `strait-events`: the web row uses the SDK's `trackEvent`. `strait-setup` skill and the index regenerated from the site (web 0.8.3, CLI 0.3.3, iOS 0.11.3, Android 0.10.2, Capacitor 0.4.3). `test/skills.test.ts` fails if either tells a website to call it again.

## 0.8.2 (9 Nov 2026)

- `get_usage`: the plan month is the IST calendar month (India Standard Time, UTC+05:30), not UTC, matching `GET /v1/usage` since engine #128 (9 Nov 2026). Text only; the tool still returns the engine's answer unchanged.

## 0.8.1 (8 Nov 2026)

- `strait-setup` skill and `search_docs` index regenerated from the site (8 Nov): Android 0.10.1, iOS 0.11.1, Flutter 0.10.2, Unity 0.9.1, Capacitor 0.4.1, web 0.8.1, Node 0.8.2, the setup-checker "Apps & stores" step.
- `strait-setup` skill and `search_docs` index: React Native 0.11.0 and Capacitor 0.4.0 (on npm since 7 Nov), regenerated from the live site.
- iPhone wording: the README banner and the server instructions say "iPhone links: live · install matching: opt-in" (was "iPhone is in beta"), the same words as the website and every SDK; `get_analytics` says iPhone installs come from opt-in install matching (labelled Estimated).

## 0.8.0 (7 Nov 2026)

- README (the npm page): only what users need. Build, test, registry and the unreleased OAuth Worker's deploy
  steps moved to `docs/MAINTAINERS.md` (repo only).
- `get_analytics` and `compare_analytics`: `group` also takes `app_version` and `sdk_version` (engine migration 0114,
  ADR 0088): app opens and installs by the app's and the Strait SDK's version they reported (sent by the SDKs
  released 7 Nov 2026: Android 0.10.0, iOS 0.11.0, React Native 0.11.0, Flutter 0.10.0; web sends the SDK version only). Taps, conversions and opens that sent no version come back with
  `key: null`. Needs an npm release and a
  hosted Worker deploy to reach users.
- `strait-setup` skill and `search_docs` index: the 7 Nov SDK versions (Android v0.10.0, iOS 0.11.0, Flutter 0.10.1,
  Unity 0.9.0, web 0.8.0, Node 0.8.1; React Native 0.10.2 and Capacitor 0.3.0 until their next npm release), regenerated
  from the live site (a111067) with `npm run skill:sync` and `npm run docs-index`.
- `get_analytics`: `group` also takes `campaign`, `country`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_term` and
  `utm_content`, the values the live OpenAPI spec lists for `GET /v1/analytics` (engine #103, ADR 0082). Country and UTM
  rows cover taps since 5 Nov 2026; older taps come back with `key: null`. `compare_analytics` takes the same groups (not
  `none`/`day`). `ANALYTICS_GROUPS` is the one list. Needs an npm release and a hosted Worker deploy to reach users.
- Claude Code plugin 0.2.0: three more skills next to `strait-setup`. `strait-troubleshoot` (link opens the browser,
  deferred link missing after install, assetlinks.json / AASA failing, taps or events not showing) runs the real checks
  (`check_app_links`, `simulate_tap`, `trace_tap`, `list_taps`, `list_events`, `npx @straitlink/cli doctor`) and points
  to the troubleshooting docs. `strait-events` adds the platform's real `trackEvent` call (React Native, Expo, Capacitor,
  Flutter, Android, iOS, Unity; `POST /v1/event` on the web, `sendEvent` in Node). `strait-migration` maps Firebase
  Dynamic Links and Branch fields, imports links (Dashboard → Import, `POST /v1/links/batch`, `batch_create_links`) and
  swaps the SDK calls. `test/skills.test.ts` fails if a skill names a tool or prompt that doesn't exist or links a
  docs page that isn't in the docs index. The skills ship from GitHub with the plugin, not in the npm package.

## 0.7.0 (5 Nov 2026)

- New prompt `get_started` (six in all), optional `platform` (react-native, expo, flutter, android, ios, unity,
  capacitor, web): checks the key (`get_workspace`), offers an existing link or creates the first one with
  `create_link` only after the user says yes, finds the platform from the project files when none is given, reads
  that SDK's docs page (`/docs/sdks/<platform>.md`, or `search_docs`) and pastes its install and setup code exactly,
  lists the dashboard steps only the user can do, runs `check_app_links`, then verifies with test mode
  (`checkDeferred()` from a debug build, `list_taps`). The publishable key goes in the app, never a secret key.

## 0.6.0 (4 Nov 2026)

- `get_campaign_qr_zip` (new, read-only): every live link of a campaign as QR codes in one ZIP (`GET /v1/qr.zip`), SVG by
  default or PNG up to 1024 px, in the workspace's style or a saved one. Returns a summary (codes, format, logo, file name)
  and the ZIP as an embedded resource (`application/zip`, up to 8 MB; bigger: use SVG or the dashboard).
- `get_link_qr`: `preset` picks a saved QR style (Dashboard → Settings → QR codes).
- `get_workspace`: also returns the saved QR styles (`qrStyles`: id, name, colours, logo) when the engine sends them.

## 0.5.1 (4 Nov 2026)

- `search_docs`: the Free plan is 25,000 taps a month (was 10,000).
- A read-only secret key is offered only the tools that read (`tools/list` hides create, update, pause, resume,
  deactivate, record_event, domains and webhook sends). The stdio command asks `GET /v1/workspace` once at start;
  the remote Worker asks only on `tools/list`. If the access can't be read (older engine, links-only key, network,
  3 s timeout) every tool is offered as before; the API is still the guard. `toolsForKey()` is exported.

## 0.5.0 (26 Oct 2026)

- Two more prompts (five in all): `migrate_firebase_links` (optional old_domain: maps Firebase Dynamic Links to Strait
  fields with the docs' field table and `check_link`, shows the plan, and creates the links with `batch_create_links`
  only after the user says yes) and `why_not_open` (slug, optional platform and app: the link, App Links files, a
  simulated tap on that phone and app or a trace, recent taps, and the SDK `doctor()` finding ids from shared-spec
  ADR 0002).
- `get_workspace`: the key's workspace, link domain, custom domains, plan and access (full, links, read), from
  `GET /v1/workspace` (engine PR #52). An engine without that route gets a plain "not available yet" answer.

## 0.4.1 (24 Oct 2026)

- `search_docs` index and the bundled skill rebuilt from the live site (c888cd5): the hosted MCP guide and one page per
  tool group, secret key access (Full / Links only / Read only) and the `key_scope` error.

## 0.4.0 (24 Oct 2026)

- Three MCP prompts (starter requests in a client's prompt picker): `weekly_review` (this week against last week, top
  links, drops), `debug_link` (slug: App Links files, a trace and recent taps, with fixes) and `setup_check` (usage,
  custom domains, failing webhooks, App Links). They only read. `createStraitServer()` registers them; `PROMPTS` is exported.

## 0.3.0 (24 Oct 2026)

- 14 new tools (30 in all), each on an existing public API endpoint: `pause_link`, `resume_link`, `search_links`,
  `get_link_qr` (PNG as an MCP image, or SVG), `compare_analytics`, `get_top_links`, `list_taps`, `list_events`,
  `record_event`, `list_domains`, `add_domain`, `remove_domain`, `list_webhooks`, `check_link`.
- Writes (`pause_link`, `resume_link`, `record_event`, `add_domain`, `remove_domain`) preview first and act only with
  `confirm: true`.
- Library entry: `import { createStraitServer, StraitClient, TOOLS } from '@straitlink/mcp'` (with types), so a host can
  serve the same tools over HTTP. The `strait-mcp` command is unchanged.

## 0.2.3 (24 Oct 2026)

- package.json `repository`, `bugs` and `homepage` point at github.com/strait-link/strait-mcp (the npm page linked to a repo that does not exist). No code change.
