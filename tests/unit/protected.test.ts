import { describe, expect, it } from 'vitest';
import { detailsPage, fileHint, isRefusal, menuNote, noCapture, visibleOnlyNotice, worksOn } from '../../src/shared/protected';

// What the browser says when it refuses a script, as Chrome 158 words it.
const CHROME_PAGE = 'Cannot access a chrome:// URL';
const GENERIC = 'Cannot access contents of the page. Extension manifest must request permission to access the respective host.';
const STORE = 'The extensions gallery cannot be scripted.';
const ERROR_PAGE = 'Frame with ID 0 is showing error page';
const OTHER_EXTENSION = 'Cannot access a chrome-extension:// URL of different extension';

describe('pages the browser protects', () => {
  it('names a browser page from the refusal alone, since its address is hidden', () => {
    expect(visibleOnlyNotice(undefined, 'closed', CHROME_PAGE)).toBe('The browser does not let extensions scroll its own pages or mark things on them, so PelaShot captured the visible area.');
    expect(menuNote(undefined, 'closed', CHROME_PAGE)).toBe('The browser does not let extensions scroll its own pages or mark things on them. Visible area, Region and Follow my scrolling still work here.');
    expect(menuNote('', 'closed', CHROME_PAGE)).toMatch(/scroll its own pages/);
  });

  it('names a browser page from its address when that is known', () => {
    for (const url of ['chrome://settings/', 'edge://extensions', 'brave://rewards', 'about:blank', 'view-source:https://example.com/', 'devtools://devtools/bundled/inspector.html']) {
      expect(visibleOnlyNotice(url, 'closed', GENERIC), url).toMatch(/scroll its own pages/);
    }
  });

  it('tells the other kinds apart', () => {
    expect(visibleOnlyNotice('https://chromewebstore.google.com/detail/x', 'closed', STORE)).toMatch(/scroll the extension store/);
    expect(visibleOnlyNotice(undefined, 'closed', STORE)).toMatch(/scroll the extension store/);
    expect(visibleOnlyNotice('https://microsoftedge.microsoft.com/addons/detail/x', 'closed', GENERIC)).toMatch(/scroll the extension store/);
    expect(visibleOnlyNotice('https://example.com/down', 'closed', ERROR_PAGE)).toMatch(/scroll its error pages/);
    expect(visibleOnlyNotice('chrome-extension://abcdefghijklmnop/options.html', 'closed', GENERIC)).toMatch(/scroll an extension's pages/);
    expect(visibleOnlyNotice(undefined, 'closed', OTHER_EXTENSION)).toMatch(/scroll an extension's pages/);
    expect(visibleOnlyNotice('https://example.com/report.pdf', 'closed', GENERIC)).toMatch(/scroll its PDF viewer/);
  });

  it('keeps every note short enough for the menu, which can only be so tall', () => {
    // Four lines of the note hold about 150 letters; the menu was measured with these in the browser tests.
    const all = [CHROME_PAGE, GENERIC, STORE, ERROR_PAGE, OTHER_EXTENSION].flatMap((said) => [menuNote(undefined, 'closed', said), menuNote('chrome-extension://abcdefghijklmnop/options.html', 'closed', said)]);
    for (const note of [...all, menuNote('https://example.com/a.pdf', 'pdf'), menuNote(undefined, 'none'), fileHint(undefined).join(''), fileHint('file:///C:/a.html').join('')]) expect(note.length, note).toBeLessThanOrEqual(154);
  });

  it('says a page is the PDF viewer whenever the page itself says so, whatever its address', () => {
    expect(visibleOnlyNotice('https://example.com/download?id=7', 'pdf')).toBe('The browser does not let extensions scroll its PDF viewer or mark things in it, so PelaShot captured the visible area.');
    expect(menuNote('https://example.com/download?id=7', 'pdf')).toBe('The browser does not let extensions scroll its PDF viewer or mark things in it. Visible area, Region and Follow my scrolling still work here.');
  });

  it('does not guess when it cannot know', () => {
    expect(visibleOnlyNotice(undefined, 'closed', GENERIC)).toBe('The browser does not let extensions scroll this page or mark things on it, so PelaShot captured the visible area.');
    expect(visibleOnlyNotice(undefined, 'closed')).toBe('The browser does not let extensions scroll this page or mark things on it, so PelaShot captured the visible area.');
    expect(visibleOnlyNotice('https://example.com/', 'closed', GENERIC)).toMatch(/^The browser does not let extensions scroll this page/);
  });

  it('knows which modes still work', () => {
    for (const mode of ['full', 'visible', 'region', 'element', 'scrollarea', 'follow', 'infinite']) expect(worksOn('open', mode), mode).toBe(true);
    for (const reach of ['closed', 'pdf'] as const) {
      // Following a page needs nothing but pictures of it, so it works where nothing can be scrolled or pointed at.
      expect(['full', 'visible', 'region', 'element', 'scrollarea', 'follow', 'infinite'].filter((m) => worksOn(reach, m)), reach).toEqual(['visible', 'region', 'follow']);
    }
    // Where not even a picture may be taken, nothing does.
    expect(['full', 'visible', 'region', 'element', 'scrollarea', 'follow', 'infinite'].filter((m) => worksOn('none', m))).toEqual([]);
  });

  it('says plainly when a page cannot be captured at all', () => {
    expect(menuNote(undefined, 'none', GENERIC)).toBe('The browser does not let extensions capture this page at all.');
    expect(menuNote('about:blank', 'none', GENERIC, true)).toBe('The browser does not let extensions capture this page at all.');
    expect(noCapture(undefined)).toBe('The browser does not let extensions capture this page at all.');
  });

  it('says how to open up files on the computer while PelaShot may not open them', () => {
    // The browser hides the address of a page it keeps from extensions, so mostly this is a guess, and is worded as one.
    expect(noCapture(undefined, false)).toBe('The browser does not let extensions capture this page. If it is a file on your computer, switch on "Allow access to file URLs" for PelaShot (Extensions page, Details) and try again.');
    expect(menuNote(undefined, 'none', GENERIC, false)).toBe(noCapture(undefined, false));
    // With the address in hand it is no guess.
    expect(noCapture('file:///C:/Users/me/page.html', false)).toBe('This is a file on your computer. To capture it, switch on "Allow access to file URLs" for PelaShot (Extensions page, Details) and try again.');
    // The menu can lead to the switch, so there its name is the link.
    expect(fileHint(undefined)).toEqual(['The browser does not let extensions capture this page. If it is a file on your computer, switch on ', 'Allow access to file URLs', ' for PelaShot and try again.']);
    expect(fileHint('file:///home/me/notes.html')[0]).toBe('This is a file on your computer. To capture it, switch on ');
    expect(detailsPage('abcdefghijklmnop')).toBe('chrome://extensions/?id=abcdefghijklmnop');
  });

  it('tells the browser refusing a page from something going wrong', () => {
    for (const said of [CHROME_PAGE, GENERIC, STORE, ERROR_PAGE, OTHER_EXTENSION, 'This page cannot be scripted due to an ExtensionsSettings policy.', 'The \'activeTab\' permission is not in effect because this extension has not been in invoked.']) expect(isRefusal(said), said).toBe(true);
    for (const said of ['The window went away', 'The first frame is missing', 'Tabs cannot be edited right now (user may be dragging a tab).', 'QuotaExceededError']) expect(isRefusal(said), said).toBe(false);
  });
});
