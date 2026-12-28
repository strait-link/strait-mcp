/**
 * A small client for the Strait HTTP API (https://strait.link). Web-standard only
 * (fetch, URL), so the same code runs in Node (stdio server) and in Cloudflare
 * Workers (remote server). Operation names follow the OpenAPI operationIds.
 */

export const DEFAULT_API_URL = 'https://strait.link';

export interface StraitClientOptions {
  /** Engine base URL, no trailing slash needed. Default https://strait.link. */
  apiUrl?: string;
  /** A secret key (st_live_… / st_test_…). Needed for every operation except checkAppLinks and getTapTrace. */
  secretKey?: string;
  fetch?: typeof fetch;
  /** Sent as User-Agent (Node) so the engine can tell MCP traffic apart. */
  userAgent?: string;
}

/** An error answer from the API, with its status and JSON body. */
export class StraitApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly operation: string,
  ) {
    const msg = body && typeof body === 'object' && 'error' in body ? String((body as { error: unknown }).error) : `HTTP ${status}`;
    super(`${operation}: ${msg} (HTTP ${status})`);
    this.name = 'StraitApiError';
  }
}

export interface NewLinkInput {
  slug: string;
  longUrl: string;
  title?: string;
  description?: string;
  imageUrl?: string;
  campaign?: string;
  tags?: string[];
  iosFallbackUrl?: string;
  androidFallbackUrl?: string;
  desktopUrl?: string;
  expiresAt?: string | number;
  expiredAction?: 'page' | 'store' | 'url';
  expiredUrl?: string;
}

export interface LinkPatchInput {
  longUrl?: string;
  title?: string;
  tags?: string[];
  expiresAt?: string | number | null;
  expiredAction?: 'page' | 'store' | 'url' | null;
  expiredUrl?: string | null;
  /** Sent alone (engine ADR 0041): false pauses, true turns a paused link back on. */
  isActive?: boolean;
}

export interface Link {
  id: string;
  slug: string;
  shortUrl: string;
  longUrl: string;
  title?: string | null;
  tags?: string[];
  isActive?: boolean;
  expiresAt?: number | null;
  [k: string]: unknown;
}

/** GET /v1/analytics `group` values, as in the OpenAPI spec (campaign, country and utm_* since engine #103, 5 Nov 2026;
 *  app_version and sdk_version since engine migration 0114, ADR 0088, 6 Nov 2026). */
export const ANALYTICS_GROUPS = [
  'none', 'day', 'channel', 'link', 'platform',
  'campaign', 'country', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'app_version', 'sdk_version',
] as const;
export type AnalyticsGroup = (typeof ANALYTICS_GROUPS)[number];

export interface Domain {
  hostname: string;
  verified: boolean;
  status: string;
  records?: Array<{ type: string; name: string; value: string; purpose?: string }>;
  [k: string]: unknown;
}

export interface DomainList {
  enabled: boolean;
  writes?: boolean;
  allowed: boolean;
  cnameTarget: string | null;
  max: number;
  domains: Domain[];
}

export type ExportPart = 'links' | 'taps' | 'events';

export interface QrOptions {
  format?: 'png' | 'svg';
  /** A saved QR style id (GET /v1/workspace qrStyles). */
  preset?: string;
  size?: number;
  margin?: number;
  color?: string;
  background?: string;
  logo?: boolean;
  track?: boolean;
}

export interface NewEventInput {
  event: string;
  value?: number;
  currency?: string;
  clickId?: string;
  linkId?: string;
  eventId?: string;
  platform?: string;
  data?: Record<string, string | number | boolean | null>;
}

interface CallOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  auth?: boolean;
  accept?: string;
}

/** A non-JSON answer read by StraitClient.raw(). */
export interface RawAnswer {
  bytes: Uint8Array;
  /** true when the answer was longer than maxBytes and was cut there. */
  truncated: boolean;
  contentType: string;
  headers: Headers;
}

/** True when this looks like a secret key (never a publishable key). */
export function isSecretKey(key: string | undefined): boolean {
  return !!key && /^st_(live|test)_[A-Za-z0-9_-]+$/.test(key) && !key.startsWith('st_pub_');
}

export class StraitClient {
  readonly apiUrl: string;
  private readonly secretKey?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent?: string;

  constructor(opts: StraitClientOptions = {}) {
    this.apiUrl = (opts.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, '');
    this.secretKey = opts.secretKey;
    this.fetchImpl = opts.fetch ?? ((...a) => fetch(...a));
    this.userAgent = opts.userAgent;
  }

  get hasSecretKey(): boolean {
    return isSecretKey(this.secretKey);
  }

  private async send(operation: string, method: string, path: string, opts: CallOptions = {}): Promise<Response> {
    const auth = opts.auth ?? true;
    if (auth && !this.hasSecretKey) {
      throw new StraitApiError(401, { error: 'no secret key configured: set STRAIT_SECRET_KEY to a key (st_live_…) from Dashboard → Developer page → Keys: https://app.straitlink.in/dev/keys' }, operation);
    }
    const url = new URL(this.apiUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { accept: opts.accept ?? 'application/json' };
    if (auth) headers.authorization = `Bearer ${this.secretKey}`;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (this.userAgent) headers['user-agent'] = this.userAgent;
    try {
      return await this.fetchImpl(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
      // fetch() says only "fetch failed": name the address, so the user knows what to check.
      const code = (err.cause as { code?: unknown } | undefined)?.code;
      throw new Error(`${operation}: no answer from ${url.origin}${typeof code === 'string' ? ` (${code})` : ''}. Check the internet connection, and STRAIT_API_URL if you set it.`, { cause: err });
    }
  }

  private async call<T>(operation: string, method: string, path: string, opts: CallOptions = {}): Promise<T> {
    const res = await this.send(operation, method, path, opts);
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let json: unknown = text;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // not JSON: keep the text
    }
    if (!res.ok) throw new StraitApiError(res.status, json, operation);
    return json as T;
  }

  /** A non-JSON answer (an image, CSV, NDJSON), read up to maxBytes; the rest is cancelled, not downloaded. */
  private async raw(operation: string, method: string, path: string, opts: CallOptions & { maxBytes: number }): Promise<RawAnswer> {
    const res = await this.send(operation, method, path, opts);
    if (!res.ok) {
      const text = await res.text();
      let json: unknown = text;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        // not JSON
      }
      throw new StraitApiError(res.status, json, operation);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    let truncated = false;
    const reader = res.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      if (size >= opts.maxBytes) {
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.byteLength;
    }
    return { bytes: truncated ? bytes.slice(0, opts.maxBytes) : bytes, truncated, contentType: res.headers.get('content-type') ?? '', headers: res.headers };
  }

  createLink(link: NewLinkInput) {
    return this.call<Link>('createLink', 'POST', '/v1/links', { body: link });
  }
  batchCreateLinks(links: NewLinkInput[]) {
    return this.call<{ results: Array<{ index: number; ok: boolean; status: number; link?: Link; error?: string; reason?: string }>; summary: { total: number; created: number; failed: number } }>(
      'batchCreateLinks', 'POST', '/v1/links/batch', { body: { links } },
    );
  }
  getLink(slug: string) {
    return this.call<Link>('getLink', 'GET', `/v1/links/${encodeURIComponent(slug)}`);
  }
  listLinks(opts: { limit?: number; cursor?: string; status?: 'active' | 'paused' } = {}) {
    return this.call<{ links: Link[]; nextCursor: string | null }>('listLinks', 'GET', '/v1/links', { query: { limit: opts.limit ?? 50, cursor: opts.cursor, status: opts.status } });
  }
  updateLink(slug: string, patch: LinkPatchInput) {
    return this.call<Link>('updateLink', 'PATCH', `/v1/links/${encodeURIComponent(slug)}`, { body: patch });
  }
  getAnalytics(q: { from?: string; to?: string; link?: string; group?: AnalyticsGroup; tz?: string } = {}) {
    return this.call<unknown>('getAnalytics', 'GET', '/v1/analytics', { query: q });
  }
  simulateTap(url: string, ua: string) {
    return this.call<Record<string, unknown>>('simulateTap', 'GET', '/v1/simulate', { query: { url, ua } });
  }
  checkAppLinks(domain: string) {
    return this.call<unknown>('checkAppLinks', 'GET', '/v1/tools/app-links', { query: { domain }, auth: false });
  }
  /** GET /v1/workspace: the key's workspace, link domain, plan and the key's own access. */
  getWorkspace() {
    return this.call<{
      name: string; handle: string | null; linkBase: string; linkDomain: string; customDomains: string[]; plan: string | null; timeZone?: string;
      key: { scope: 'full' | 'links' | 'read'; prefix: string | null };
      qrStyles?: Array<{ id: string; name: string; color: string | null; background: string | null; logo: boolean | null }>;
    }>('getWorkspace', 'GET', '/v1/workspace');
  }
  getUsage() {
    return this.call<Record<string, unknown>>('getUsage', 'GET', '/v1/usage');
  }
  /** GET /v1/app (engine ADR 0108): the app setup Strait has; read or full key. */
  getAppSetup() {
    return this.call<Record<string, unknown>>('getAppSetup', 'GET', '/v1/app');
  }
  /** GET /v1/app/verify (engine ADR 0108): every setup check as pass / warn / fail / unknown / skip with a fix. */
  verifyAppSetup() {
    return this.call<Record<string, unknown>>('verifyAppSetup', 'GET', '/v1/app/verify');
  }
  /** Referral report (preview): the engine answers 404 until referrals are switched on. */
  getReferrals(q: { from?: string; to?: string } = {}) {
    return this.call<Record<string, unknown>>('getReferrals', 'GET', '/v1/referrals', { query: q });
  }
  /** The workspace's webhooks, from the export (configuration only: the engine never exports signing secrets). */
  listWebhooks() {
    return this.call<{ webhooks: Array<{ id: string; url: string; events: string[]; active: boolean; createdAt?: string }> }>(
      'exportData', 'GET', '/v1/export', { query: { part: 'webhooks' } },
    );
  }
  listWebhookDeliveries(webhookId: string, opts: { limit?: number; cursor?: string } = {}) {
    return this.call<{ deliveries: unknown[]; nextCursor: string | null }>(
      'listWebhookDeliveries', 'GET', `/v1/webhooks/${encodeURIComponent(webhookId)}/deliveries`, { query: { limit: opts.limit, cursor: opts.cursor } },
    );
  }
  testWebhook(webhookId: string) {
    return this.call<Record<string, unknown>>('testWebhook', 'POST', `/v1/webhooks/${encodeURIComponent(webhookId)}/test`);
  }
  redeliverWebhookDelivery(deliveryId: string) {
    return this.call<Record<string, unknown>>('redeliverWebhookDelivery', 'POST', `/v1/webhook-deliveries/${encodeURIComponent(deliveryId)}/redeliver`);
  }
  /** DELETE /v1/links/{slug}: 204 deactivated; 404 (empty body) = no active link with that slug. */
  async deactivateLink(slug: string): Promise<void> {
    try {
      await this.call<void>('deactivateLink', 'DELETE', `/v1/links/${encodeURIComponent(slug)}`);
    } catch (err) {
      if (err instanceof StraitApiError && err.status === 404 && !err.body) {
        throw new StraitApiError(404, { error: `no active link with slug "${slug}" in this workspace` }, 'deactivateLink');
      }
      throw err;
    }
  }
  /** GET /v1/links/{slug}/qr: a PNG or SVG QR code (X-Strait-Qr-Url = the encoded URL). */
  getLinkQr(slug: string, q: QrOptions = {}) {
    const accept = q.format === 'svg' ? 'image/svg+xml' : 'image/png';
    return this.raw('getLinkQr', 'GET', `/v1/links/${encodeURIComponent(slug)}/qr`, { query: { ...q }, accept, maxBytes: 4 * 1024 * 1024 });
  }
  /** GET /v1/qr.zip: every live link of a campaign as one ZIP of QR codes. Cut at maxBytes (see RawAnswer.truncated). */
  getCampaignQrZip(campaign: string, q: QrOptions = {}, maxBytes = 8 * 1024 * 1024) {
    return this.raw('getCampaignQrZip', 'GET', '/v1/qr.zip', { query: { campaign, ...q }, accept: 'application/zip', maxBytes });
  }

  /** GET /v1/export?part=links|taps|events as text (NDJSON / CSV), cut at maxBytes. Owners and admins' keys only. */
  async exportText(part: ExportPart, q: { from?: string | number; to?: string | number } = {}, maxBytes = 4 * 1024 * 1024) {
    const r = await this.raw('exportData', 'GET', '/v1/export', { query: { part, from: q.from, to: q.to }, accept: '*/*', maxBytes });
    return { text: new TextDecoder().decode(r.bytes), truncated: r.truncated };
  }
  listDomains() {
    return this.call<DomainList>('listDomains', 'GET', '/v1/domains');
  }
  addDomain(hostname: string) {
    return this.call<Domain>('addDomain', 'POST', '/v1/domains', { body: { hostname } });
  }
  removeDomain(hostname: string) {
    return this.call<void>('removeDomain', 'DELETE', `/v1/domains/${encodeURIComponent(hostname)}`);
  }
  /** POST /v1/event with the secret key (sentWith secret_key: trusted server-side revenue). */
  recordEvent(e: NewEventInput) {
    return this.call<{ ok: boolean; clickId: string | null; linkId: string | null }>('recordEvent', 'POST', '/v1/event', { body: e });
  }
  /** The public link checker (any deep link: Firebase page.link, Branch, Strait…). No key. */
  checkLink(url: string) {
    return this.call<Record<string, unknown>>('checkLink', 'POST', '/v1/tools/link-check', { body: { url }, auth: false });
  }
  /** Live Tap Trace of the website demo (204 = no tap yet → null). */
  getTapTrace(token: string) {
    return this.call<unknown>('getTapTrace', 'GET', `/v1/trace/${encodeURIComponent(token)}`, { auth: false }).then((r) => r ?? null);
  }
}
