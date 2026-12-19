import { describe, expect, it } from 'vitest';
import { parseUrls, toAddress } from '../../src/shared/urls';

describe('toAddress', () => {
  it('takes web addresses as they are', () => {
    expect(toAddress('https://www.example.com/pricing?plan=team#top')).toBe('https://www.example.com/pricing?plan=team#top');
    expect(toAddress('http://example.com')).toBe('http://example.com/');
    expect(toAddress('HTTPS://Example.COM/Path')).toBe('https://example.com/Path');
  });
  it('adds the scheme when it was left out', () => {
    expect(toAddress('example.com/page')).toBe('https://example.com/page');
    expect(toAddress('www.example.com')).toBe('https://www.example.com/');
    expect(toAddress('sub.example.co.uk:8443/x')).toBe('https://sub.example.co.uk:8443/x');
    // A machine on the desk or the local network is nearly always plain http.
    expect(toAddress('localhost:3000/admin')).toBe('http://localhost:3000/admin');
    expect(toAddress('192.168.1.20/status')).toBe('http://192.168.1.20/status');
  });
  it('drops what clings to an address in running text', () => {
    expect(toAddress('"https://example.com/a",')).toBe('https://example.com/a');
    expect(toAddress('<https://example.com/a>')).toBe('https://example.com/a');
    expect(toAddress('(https://example.com/a).')).toBe('https://example.com/a');
    expect(toAddress('https://example.com/a;')).toBe('https://example.com/a');
    expect(toAddress('https://en.wikipedia.org/wiki/Mercury_(planet)')).toBe('https://en.wikipedia.org/wiki/Mercury_(planet)');
    expect(toAddress('(https://en.wikipedia.org/wiki/Mercury_(planet))')).toBe('https://en.wikipedia.org/wiki/Mercury_(planet)');
    expect(toAddress('https://example.com/a,b')).toBe('https://example.com/a,b');
  });
  it('refuses everything that is not a web page', () => {
    for (const word of ['', 'Pages', '1.', '-', 'e.g.', 'etc.', 'v1.25', 'someone@example.com', 'mailto:someone@example.com', 'file:///C:/x.html', 'chrome://settings', 'javascript:alert(1)', 'ftp://example.com/x', 'data:text/html,hi', 'intranet', 'https://', '...']) {
      expect(toAddress(word), word).toBeNull();
    }
  });
});

describe('parseUrls', () => {
  it('reads one address per line, in order, skipping blank lines', () => {
    expect(parseUrls('https://a.example/\n\n  https://b.example/x  \r\nc.example\n')).toEqual({ urls: ['https://a.example/', 'https://b.example/x', 'https://c.example/'], skipped: [], repeats: 0, over: 0 });
  });
  it('copes with bullets, numbers, labels and several addresses on a line', () => {
    const list = parseUrls(['Pages for the audit', '1. https://a.example/', '- Home page: https://b.example/home', '• c.example/one  c.example/two', '"https://d.example/",'].join('\n'));
    expect(list.urls).toEqual(['https://a.example/', 'https://b.example/home', 'https://c.example/one', 'https://c.example/two', 'https://d.example/']);
    expect(list.skipped).toEqual(['Pages for the audit']);
  });
  it('takes each address once', () => {
    const list = parseUrls('https://a.example/\nhttps://a.example\nA.EXAMPLE\nhttps://a.example/#part');
    expect(list.urls).toEqual(['https://a.example/', 'https://a.example/#part']);
    expect(list.repeats).toBe(2);
  });
  it('stops at the limit and says how many were left out', () => {
    const list = parseUrls(Array.from({ length: 7 }, (_, i) => `https://example.com/${i}`).join('\n'), 5);
    expect(list.urls.length).toBe(5);
    expect(list.urls[4]).toBe('https://example.com/4');
    expect(list.over).toBe(2);
    expect(parseUrls('').urls).toEqual([]);
  });
});
