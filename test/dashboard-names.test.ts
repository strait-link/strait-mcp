// Tool errors, prompts, skills, the docs index and the listings name dashboard screens that exist (QA 10 Nov, F5).
// "Get started" and "Secret keys" were the old names; since V13 (K016, 22 Dec) the V4 places are gone too: both keys
// and webhooks are on the Developer page (app.straitlink.in/dev/keys), the app on Settings → Your app and website.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const OLD = /(?:→|›|->| >)\s*\*{0,2}(?:Get started|Secret keys)\b|\bGet started\*{0,2}\s*(?:→|›|->)|\b(?:[Ff]rom|[Oo]n|[Ii]n|[Oo]pen) \*{0,2}(?:Get started|Secret keys)\b(?! free)|\bGet started (?:page|checklist|screen|tab)\b/;
const files = (p: string): string[] => (statSync(p).isDirectory() ? readdirSync(p).flatMap((n) => files(join(p, n))) : [p]);

describe('dashboard screen names', () => {
  it('the pattern catches the old names and leaves the real ones alone', () => {
    for (const s of ['from Dashboard → Settings → Secret keys', 'Dashboard > Settings > Secret keys', 'Dashboard → Get started → Test mode', 'in Dashboard → Get started'])
      expect(s).toMatch(OLD);
    for (const s of ['Dashboard → Setup → Your keys', 'Dashboard > Settings > Keys', '"group": "Get started"']) expect(s).not.toMatch(OLD);
  });

  it('nothing the server sends or ships points at "Get started" or "Secret keys"', () => {
    const bad = ['src', 'skills', 'README.md', 'SECURITY.md', 'server.json', '.claude-plugin']
      .flatMap(files)
      .flatMap((f) => readFileSync(f, 'utf8').split('\n').flatMap((l, i) => (OLD.test(l) ? [`${f}:${i + 1}`] : [])));
    expect(bad).toEqual([]);
  });

  // K016: the V4 places (Settings → Keys / Webhooks / QR codes / iPhone installs, Setup → Your keys / Test a link,
  // Apps & stores, Import →, Analytics, settings#keys) are not in what the server sends or ships.
  it('names V13 places only (K016)', () => {
    const V4 =
      /Settings (?:→|›) (?:Keys|Webhooks|QR codes|iPhone installs)\b|Setup (?:→|›) (?:Your keys|Your apps|Test a link)|Apps & stores|Import (?:→|›)|Dashboard (?:→|›) (?:Analytics|Links|Import)\b|settings#keys|setup#keys/;
    for (const s of ['Dashboard → Settings → Keys', 'Dashboard → Apps & stores', 'Dashboard → Import → From Branch', '/settings#keys', 'Dashboard → Links'])
      expect(s).toMatch(V4);
    for (const s of ['Dashboard → Developer page → Keys', 'Settings → Your app and website', 'Dashboard → Your links → Bring your links', 'Settings → Developer → Edit config'])
      expect(s).not.toMatch(V4);
    const bad = ['src', 'skills', 'README.md', 'SECURITY.md', 'server.json', '.claude-plugin']
      .flatMap(files)
      .filter((f) => !f.endsWith('docs-index.json')) // built from the website (npm run docs-index): the site's words
      .flatMap((f) => readFileSync(f, 'utf8').split('\n').flatMap((l, i) => (V4.test(l) ? [`${f}:${i + 1}`] : [])));
    expect(bad).toEqual([]);
  });
});
