import { describe, expect, it } from 'vitest';
import { buildFilename, domainOf, sanitizeFilename } from '../../src/shared/filename';
import { DEFAULTS, sanitizeSettings } from '../../src/shared/settings';

const ctx = { title: 'Pricing: Plans & "Teams" | Acme?', url: 'https://www.acme.com/pricing/teams?ref=1#top', mode: 'full', date: new Date(2026, 0, 5, 9, 7, 3), n: 12 };

describe('buildFilename', () => {
  it('fills the default template', () => {
    expect(buildFilename('{domain}_{date}_{time}', ctx)).toBe('www.acme.com_2026-01-05_09-07-03');
  });
  it('fills every token and strips illegal characters', () => {
    expect(buildFilename('{title} {mode} {n}', ctx)).toBe('Pricing_ Plans & _Teams_ _ Acme_ full 12');
    expect(buildFilename('{url}', ctx)).toBe('www.acme.com_pricing_teams');
  });
  it('leaves unknown tokens alone and never returns an empty name', () => {
    expect(buildFilename('{nope}', ctx)).toBe('{nope}');
    expect(buildFilename('', ctx)).toBe('www.acme.com_2026-01-05_09-07-03');
    expect(sanitizeFilename('...')).toBe('screenshot');
  });
  it('avoids reserved Windows names, trailing dots and overlong names', () => {
    expect(sanitizeFilename('CON')).toBe('_CON');
    expect(sanitizeFilename('report. ')).toBe('report');
    expect(sanitizeFilename('a'.repeat(400)).length).toBe(150);
    expect(sanitizeFilename('a\u0000b\tc/d\\e')).toBe('abc_d_e');
  });
  it('names pages without a host', () => {
    expect(domainOf('chrome://version/')).toBe('version');
    expect(domainOf('file:///C:/x.html')).toBe('file');
    expect(domainOf('')).toBe('page');
  });
});

describe('sanitizeSettings', () => {
  it('returns defaults for junk and clamps numbers', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULTS);
    const s = sanitizeSettings({ quality: 900, settleDelay: -5, format: 3, subfolder: '../x:y/', extra: 1 });
    expect(s.quality).toBe(100);
    expect(s.settleDelay).toBe(0);
    expect(s.format).toBe('png');
    expect(s.subfolder).toBe('xy');
    expect('extra' in s).toBe(false);
  });
});
