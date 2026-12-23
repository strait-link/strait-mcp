import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkDeployConfig, parseJsonc } from '../scripts/deploy-preflight.js';

const cfg = parseJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
const clone = () => JSON.parse(JSON.stringify(cfg)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('wrangler.jsonc (remote MCP deploy config)', () => {
  it('is ready to deploy (real KV namespace id, rate limit bound)', () => {
    expect(checkDeployConfig(cfg, { forDeploy: true })).toEqual([]);
  });

  it('refuses a placeholder KV id, a missing rate limit and a preview that could touch production', () => {
    const c = clone();
    c.env.production.kv_namespaces[0].id = 'REPLACE_WITH_PRODUCTION_KV_NAMESPACE_ID';
    expect(checkDeployConfig(c, { forDeploy: true }).join(' ')).toMatch(/OAUTH_KV id is still a placeholder/);
    const noRate = clone();
    noRate.env.production.ratelimits = [];
    expect(checkDeployConfig(noRate, { forDeploy: false }).join(' ')).toMatch(/OAUTH_RATE/);
    const p = clone();
    p.env.preview.name = 'strait-mcp';
    p.env.preview.kv_namespaces = p.env.production.kv_namespaces;
    p.env.preview.routes = [{ pattern: 'mcp.strait.link', custom_domain: true }];
    expect(checkDeployConfig(p, { forDeploy: false })).toHaveLength(3);
  });

  it('keeps the local config off and production on mcp.strait.link only', () => {
    expect(cfg.vars).toMatchObject({ REMOTE_MCP: 'off' });
    const prod = (cfg.env as any).production; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(prod.vars).toMatchObject({ REMOTE_MCP: 'on', MCP_ORIGIN: 'https://mcp.strait.link' });
    expect(prod.routes).toEqual([
      { pattern: 'mcp.strait.link', custom_domain: true },
      { pattern: 'mcp.strait.link/*', zone_name: 'strait.link' },
    ]);
  });

  it('flags the unsafe changes', () => {
    const on = clone();
    on.vars.REMOTE_MCP = 'on';
    expect(checkDeployConfig(on, { forDeploy: false }).join(' ')).toMatch(/Top-level REMOTE_MCP/);
    const dev = clone();
    dev.env.production.workers_dev = true;
    expect(checkDeployConfig(dev, { forDeploy: false }).join(' ')).toMatch(/workers\.dev/);
    const noRoute = clone();
    noRoute.env.production.routes = [];
    expect(checkDeployConfig(noRoute, { forDeploy: false }).join(' ')).toMatch(/mcp\.strait\.link/);
    const noEdge = clone();
    noEdge.env.production.services = [];
    expect(checkDeployConfig(noEdge, { forDeploy: false }).join(' ')).toMatch(/STRAIT_EDGE/);
    const domainOnly = clone();
    domainOnly.env.production.routes = [{ pattern: 'mcp.strait.link', custom_domain: true }];
    expect(checkDeployConfig(domainOnly, { forDeploy: false }).join(' ')).toMatch(/edge wildcard route/);
  });
});
