import { describe, expect, it } from 'vitest';
import { isRefusal, menuNote, visibleOnlyNotice, worksOn } from '../../src/shared/protected';

// What the browser says when it refuses a script, as Chrome 158 words it.
const CHROME_PAGE = 'Cannot access a chrome:// URL';
const GENERIC = 'Cannot access contents of the page. Extension manifest must request permission to access the respective host.';
const STORE = 'The extensions gallery cannot be scripted.';
const ERROR_PAGE = 'Frame with ID 0 is showing error page';
const OTHER_EXTENSION = 'Cannot access a chrome-extension:// URL of different extension';

describe('pages the browser protects', () => {
  it('names a browser page from the refusal alone, since its address is hidden', () => {
    expect(visibleOnlyNotice(undefined, 'closed', CHROME_PAGE)).toBe('This is one of the browser\'s own pages. Extensions are not allowed to scroll those or mark things on them, so PelaShot captured the visible area.');
    expect(menuNote(undefined, 'closed', CHROME_PAGE)).toBe('This is one of the browser\'s own pages. Extensions are not allowed to scroll those or mark things on them. Visible area and Region still work here.');
    expect(menuNote('', 'closed', CHROME_PAGE)).toMatch(/^This is one of the browser's own pages\./);
  });

  it('names a browser page from its address when that is known', () => {
    for (const url of ['chrome://settings/', 'edge://extensions', 'brave://rewards', 'about:blank', 'view-source:https://example.com/', 'devtools://devtools/bundled/inspector.html']) {
      expect(visibleOnlyNotice(url, 'closed', GENERIC), url).toMatch(/^This is one of the browser's own pages\./);
    }
  });

  it('tells the other kinds apart', () => {
    expect(visibleOnlyNotice('https://chromewebstore.google.com/detail/x', 'closed', STORE)).toMatch(/^This is the extension store\./);
    expect(visibleOnlyNotice(undefined, 'closed', STORE)).toMatch(/^This is the extension store\./);
    expect(visibleOnlyNotice('https://microsoftedge.microsoft.com/addons/detail/x', 'closed', GENERIC)).toMatch(/^This is the extension store\./);
    expect(visibleOnlyNotice('https://example.com/down', 'closed', ERROR_PAGE)).toMatch(/^The browser is showing an error here instead of a page/);
    expect(visibleOnlyNotice('chrome-extension://abcdefghijklmnop/options.html', 'closed', GENERIC)).toMatch(/^This page belongs to an extension\./);
    expect(visibleOnlyNotice(undefined, 'closed', OTHER_EXTENSION)).toMatch(/^This page belongs to an extension\./);
    expect(visibleOnlyNotice('file:///C:/Users/me/page.html', 'closed', GENERIC)).toMatch(/^This is a file on your computer\..*Allow access to file URLs/);
    expect(visibleOnlyNotice('https://example.com/report.pdf', 'closed', GENERIC)).toMatch(/^This is the browser's PDF viewer\./);
  });

  it('says a page is the PDF viewer whenever the page itself says so, whatever its address', () => {
    expect(visibleOnlyNotice('https://example.com/download?id=7', 'pdf')).toBe('This is the browser\'s PDF viewer. Extensions cannot scroll it or mark things in it, so PelaShot captured the visible area.');
    expect(menuNote('https://example.com/download?id=7', 'pdf')).toBe('This is the browser\'s PDF viewer. Extensions cannot scroll it or mark things in it. Visible area and Region still work here.');
  });

  it('does not guess when it cannot know', () => {
    expect(visibleOnlyNotice(undefined, 'closed', GENERIC)).toBe('The browser does not let extensions scroll this page or mark things on it, so PelaShot captured the visible area.');
    expect(visibleOnlyNotice(undefined, 'closed')).toBe('The browser does not let extensions scroll this page or mark things on it, so PelaShot captured the visible area.');
    expect(visibleOnlyNotice('https://example.com/', 'closed', GENERIC)).toMatch(/^The browser does not let extensions scroll this page/);
  });

  it('knows which modes still work', () => {
    for (const mode of ['full', 'visible', 'region', 'element', 'scrollarea', 'infinite']) expect(worksOn('open', mode), mode).toBe(true);
    for (const reach of ['closed', 'pdf'] as const) {
      expect(['full', 'visible', 'region', 'element', 'scrollarea', 'infinite'].filter((m) => worksOn(reach, m)), reach).toEqual(['visible', 'region']);
    }
  });

  it('tells the browser refusing a page from something going wrong', () => {
    for (const said of [CHROME_PAGE, GENERIC, STORE, ERROR_PAGE, OTHER_EXTENSION, 'This page cannot be scripted due to an ExtensionsSettings policy.', 'The \'activeTab\' permission is not in effect because this extension has not been in invoked.']) expect(isRefusal(said), said).toBe(true);
    for (const said of ['The window went away', 'The first frame is missing', 'Tabs cannot be edited right now (user may be dragging a tab).', 'QuotaExceededError']) expect(isRefusal(said), said).toBe(false);
  });
});
