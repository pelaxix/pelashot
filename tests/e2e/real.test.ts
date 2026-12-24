// The build that ships, used the way a person uses it: the toolbar button, the menu, a pick on the
// page. The other test files load a build with extra site access so they can start captures
// directly; this one has only what the real extension is granted by a click.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Ext, bandColor, same, startServer } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
beforeAll(async () => { server = await startServer(); ext = new Ext(); await ext.launch([], 'dist', { keepWelcome: true }); }, 60000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const INSTALL = ['activeTab', 'contextMenus', 'downloads', 'offscreen', 'scripting', 'storage', 'unlimitedStorage'];

describe('the packaged build', () => {
  it('greets a new install with a page that shows the ways to capture and the keys as they are set', async () => {
    const page = ext.welcome!;
    expect(page.url()).toBe(`chrome-extension://${ext.id}/welcome.html`);
    await page.waitForSelector('#grid .way');
    expect(await page.$eval('h1', (e) => e.textContent)).toBe('PelaShot is ready');
    // Every way to capture that the menu offers is explained, in the menu's order, with its keys where it has any.
    const ways = await page.$$eval('#grid .way', (els) => els.map((e) => [e.querySelector('b')!.textContent, e.querySelector('kbd')?.textContent ?? '', (e.querySelector('p')!.textContent ?? '').length > 20]));
    expect(ways).toEqual([
      ['Full page', 'Alt+Shift+F', true], ['Visible area', 'Alt+Shift+V', true], ['Region', 'Alt+Shift+S', true], ['Element', 'Alt+Shift+E', true],
      ['Pick scroll area', '', true], ['Follow my scrolling', '', true], ['Endless page', '', true], ['All tabs in this window', '', true], ['Capture a list of pages', '', true], ['Open an image', '', true],
    ]);
    expect(await page.$$eval('#keys > *', (els) => els.map((e) => e.textContent))).toEqual(['Capture full page', 'Alt+Shift+F', 'Capture visible area', 'Alt+Shift+V', 'Capture a region', 'Alt+Shift+S', 'Capture an element', 'Alt+Shift+E']);
    expect(await page.$eval('#unset', (e) => (e as HTMLElement).hidden)).toBe(true);
    // The drawing of the toolbar is there, and nothing on the page is wider than the window.
    expect(await page.$eval('#pin svg', (e) => { const r = e.getBoundingClientRect(); return r.width > 200 && r.height > 80; })).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // The button for other keys opens the browser's own page for them.
    const keys = ext.browser.waitForTarget((t) => t.url().startsWith('chrome://extensions/shortcuts'), { timeout: 15000 });
    await page.click('#changeKeys');
    await (await (await keys).page())!.close();
    await page.close();
    ext.welcome = null;
    // It was for the first day only: a worker that starts again later opens nothing.
    await ext.stopWorker();
    await ext.driver.evaluate(() => chrome.runtime.sendMessage({ ns: 'pelashot', type: 'cancel' }));
    await wait(1000);
    expect(ext.browser.targets().filter((t) => t.url().endsWith('/welcome.html')).length).toBe(0);
  }, 60000);

  it('can be asked for the welcome page again from the menu and from Settings', async () => {
    const { page } = await ext.open(`${server.url}/bands.html?n=6`);
    const popup = await ext.openPopup(page);
    expect(await popup.$$eval('.links a', (els) => els.map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('target')]))).toEqual([['History', 'history.html', '_blank'], ['Settings', 'options.html', '_blank'], ['How it works', 'welcome.html', '_blank']]);
    // The three links fit on one line of the menu.
    expect(await popup.$$eval('.links a', (els) => new Set(els.map((a) => Math.round(a.getBoundingClientRect().top))).size)).toBe(1);
    await popup.close();
    const settings = await ext.browser.newPage();
    await settings.goto(`chrome-extension://${ext.id}/options.html`);
    await settings.waitForSelector('a[href="welcome.html"]');
    await Promise.all([settings.waitForNavigation(), settings.click('a[href="welcome.html"]')]);
    expect(settings.url()).toBe(`chrome-extension://${ext.id}/welcome.html`);
    await settings.waitForSelector('#grid .way');
    await settings.close();
  }, 60000);

  it('is installed with only the permissions it needs, and no access to any site', async () => {
    const manifest = JSON.parse(readFileSync(path.resolve(__dirname, '../../dist/manifest.json'), 'utf8'));
    expect([...manifest.permissions].sort()).toEqual(INSTALL);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.content_scripts).toBeUndefined();
    const granted = await ext.driver.evaluate(() => chrome.permissions.getAll());
    expect([...(granted.permissions ?? [])].sort()).toEqual(INSTALL);
    expect(granted.origins ?? []).toEqual([]);
  });

  it('captures the full page from the toolbar menu and opens the editor', async () => {
    const { page } = await ext.open(`${server.url}/bands.html?n=30&sticky`);
    const t0 = Date.now();
    const popup = await ext.openPopup(page);
    expect(await popup.$$eval('button.mode b', (els) => els.map((e) => e.textContent))).toEqual(['Full page', 'Visible area', 'Region', 'Element', 'Pick scroll area', 'Follow my scrolling', 'Endless page', 'All tabs in this window']);
    const editor = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await popup.click('button.mode');
    const shot = await ext.latest(t0);
    expect(shot.height).toBeGreaterThanOrEqual(6000);
    expect(shot.record.url).toContain('/bands.html');
    expect(shot.record.title).not.toBe('');
    for (const y of [300, 2900, 5700]) expect(same(shot.px(400, y), bandColor(Math.floor((y - 60) / 200)))).toBe(true);
    await (await (await editor).page())!.close();
    expect(await page.evaluate(() => ({ style: !!document.getElementById('pelashot-capture-style'), ui: document.querySelectorAll('[data-pelashot-ui]').length, y: scrollY }))).toEqual({ style: false, ui: 0, y: 0 });
  }, 60000);

  it('captures a sharper full page once that is switched on in Settings, with no more than the click on the toolbar grants', async () => {
    const settings = await ext.browser.newPage();
    await settings.goto(`chrome-extension://${ext.id}/options.html`);
    await settings.waitForSelector('#f-sharper');
    // It is off until someone asks for it, and says what it costs.
    expect(await settings.$eval('#f-sharper', (e) => (e as HTMLInputElement).checked)).toBe(false);
    expect(await settings.$eval('#f-sharper', (e) => e.closest('.row')!.textContent)).toMatch(/^Sharper full page captures.*zooms the page in while it captures it, up to twice, and puts it back afterwards.*two to four times as long\. For Full page, in a window at least 1,280 px wide\.$/);
    await settings.click('#f-sharper');
    for (let i = 0; i < 40 && !(await ext.driver.evaluate(async () => (await chrome.storage.local.get('sharper')).sharper)); i++) await wait(50);
    await settings.close();
    const { page, tabId } = await ext.open(`${server.url}/sharper.html`);
    const zoom = () => ext.driver.evaluate(async (tabId) => [await chrome.tabs.getZoom(tabId), (await chrome.tabs.getZoomSettings(tabId)).scope, !!(await chrome.storage.local.get('zoomed')).zoomed], tabId);
    expect(await zoom()).toEqual([1, 'per-origin', false]);
    const t0 = Date.now();
    const popup = await ext.openPopup(page);
    const editor = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await popup.click('button.mode');
    const shot = await ext.latest(t0);
    // The window is 1,280 px wide: a quarter more detail leaves the page its usual layout, and the picture its width.
    expect(shot.record.scale).toBe(1.25);
    expect(shot.width).toBe(1280);
    expect(same(shot.px(200, 25), [0, 160, 80])).toBe(true);
    await (await (await editor).page())!.close();
    expect(await zoom()).toEqual([1, 'per-origin', false]);
    expect(await page.evaluate(() => ({ w: innerWidth, dpr: devicePixelRatio, y: scrollY, widths: (window as unknown as { widths: number[] }).widths }))).toEqual({ w: 1280, dpr: 1, y: 0, widths: [1024, 1280] });
    await ext.set({ sharper: false });
  }, 60000);

  it('captures a region picked on the page after choosing Region in the menu', async () => {
    const { page } = await ext.open(`${server.url}/bands.html?n=30`);
    const t0 = Date.now();
    const popup = await ext.openPopup(page);
    const editor = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id=') && !t.url().includes('undefined'), { timeout: 30000 });
    await popup.click('button.mode:nth-of-type(3)');
    await page.bringToFront();
    await page.waitForSelector('[data-pelashot-ui]');
    await page.mouse.move(100, 150); await page.mouse.down(); await page.mouse.move(300, 300, { steps: 5 }); await page.mouse.move(500, 450, { steps: 5 }); await page.mouse.up();
    const shot = await ext.latest(t0);
    expect([shot.width, shot.height]).toEqual([400, 300]);
    expect(shot.record.mode).toBe('region');
    await (await (await editor).page())!.close();
  }, 60000);

  it('saves straight to a file when asked to, and says so on the page', async () => {
    await ext.set({ afterCapture: 'save', filenameTemplate: 'real-{n}' });
    const { page } = await ext.open(`${server.url}/bands.html?n=6`);
    const asked = await ext.watchSaves();
    const popup = await ext.openPopup(page);
    await popup.click('button.mode:nth-of-type(2)');
    await page.waitForFunction(() => !!document.querySelector('[data-pelashot-ui]'), { timeout: 20000 });
    let text = '';
    for (let i = 0; i < 40 && !text.startsWith('Saved'); i++) { await wait(150); text = await ext.uiText(page); }
    expect(text).toBe('Saved to Downloads/PelaShot.');
    expect(await asked()).toEqual([expect.stringMatching(/^PelaShot\/real-\d+\.png$/)]);
    const [d] = await ext.driver.evaluate(async () => chrome.downloads.search({ orderBy: ['-startTime'], limit: 1 }));
    expect(d.state).toBe('complete');
    expect(readFileSync(d.filename).subarray(1, 4).toString()).toBe('PNG');
    // The message goes away by itself and leaves the page as it was.
    await page.waitForFunction(() => !document.querySelector('[data-pelashot-ui]'), { timeout: 8000 });
    await ext.set({ afterCapture: 'editor', filenameTemplate: '{domain}_{date}_{time}' });
  }, 60000);

  it('picks an element from the menu, and says what to do before the pointer has moved', async () => {
    const { page } = await ext.open(`${server.url}/element.html`);
    const t0 = Date.now();
    const popup = await ext.openPopup(page);
    // An ordinary page: nothing to explain, and every mode can be chosen.
    expect(await popup.$eval('#note', (e) => (e as HTMLElement).hidden)).toBe(true);
    expect(await popup.$$eval('button.mode:disabled', (els) => els.length)).toBe(0);
    const editor = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await popup.click('button.mode:nth-of-type(4)');
    await page.bringToFront();
    await page.waitForSelector('[data-pelashot-ui]');
    expect(await ext.uiText(page)).toBe('Point at the part of the page you want and click. Esc to cancel.');
    await page.mouse.move(150, 400, { steps: 3 });
    expect(await ext.uiText(page)).toMatch(/^div#small {2}320 × 120/);
    await page.mouse.click(150, 400);
    const shot = await ext.latest(t0);
    expect([shot.width, shot.height]).toEqual([320, 120]);
    expect(shot.record.mode).toBe('element');
    expect(shot.record.notice).toBeUndefined();
    await (await (await editor).page())!.close();
  }, 60000);

  it('picks a scroll area from the menu', async () => {
    const { page } = await ext.open(`${server.url}/inner.html?n=20`);
    const t0 = Date.now();
    const popup = await ext.openPopup(page);
    const editor = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await popup.click('button.mode:nth-of-type(5)');
    await page.bringToFront();
    await page.waitForSelector('[data-pelashot-ui]');
    expect(await ext.uiText(page)).toBe('Point at the part of the page that scrolls and click. Esc to cancel.');
    await page.mouse.move(600, 300, { steps: 3 });
    expect(await ext.uiText(page)).toMatch(/scroll area .*click to choose/);
    await page.mouse.click(600, 300);
    const shot = await ext.latest(t0);
    expect(shot.height).toBe(50 + 4000 + 30);
    expect(shot.record.mode).toBe('scrollarea');
    expect(shot.record.notice).toBeUndefined();
    await (await (await editor).page())!.close();
  }, 60000);

  const MODES_ON_PROTECTED = ['Full page (off)', 'Visible area', 'Region', 'Element (off)', 'Pick scroll area (off)', 'Follow my scrolling', 'Endless page (off)', 'All tabs in this window'];
  const menuModes = (popup: Awaited<ReturnType<Ext['openPopup']>>) => popup.$$eval('button.mode', (els) => els.map((b) => `${b.querySelector('b')!.textContent}${(b as HTMLButtonElement).disabled ? ' (off)' : ''}`));

  it('says in the menu what can be captured on one of the browser\'s own pages, and switches the rest off', async () => {
    const { page } = await ext.open('chrome://version/');
    const popup = await ext.openPopup(page);
    expect(await popup.$eval('#note', (e) => [(e as HTMLElement).hidden, e.textContent])).toEqual([false, 'The browser does not let extensions scroll its own pages or mark things on them. Visible area, Region and Follow my scrolling still work here.']);
    expect(await menuModes(popup)).toEqual(MODES_ON_PROTECTED);
    // The menu must still fit the 600 pixels a browser gives it at most, so that nothing has to be scrolled to.
    expect(await popup.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(600);
    // A mode that is off does nothing when clicked.
    const t0 = Date.now();
    await popup.$eval('button.mode:nth-of-type(4)', (b) => (b as HTMLButtonElement).click());
    await wait(1200);
    expect(await ext.captures(t0)).toEqual([]);
    await popup.close();
  }, 60000);

  it('opens the editor ready to crop when a region is asked for there', async () => {
    const { page } = await ext.open('chrome://version/');
    const t0 = Date.now();
    const popup = await ext.openPopup(page);
    const opened = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await popup.click('button.mode:nth-of-type(3)');
    const editor = (await (await opened).page())!;
    await editor.waitForFunction(() => (window as any).pelashotEditor?.tool === 'crop', { timeout: 15000 });
    const shot = await ext.latest(t0);
    const why = 'The browser does not let extensions scroll its own pages or mark things on them, so PelaShot captured the visible area.';
    // The capture says what it is, and keeps the reason. The advice on cropping is for this moment only.
    expect([shot.record.mode, shot.record.notice]).toEqual(['visible', why]);
    expect(await editor.$eval('#notice', (e) => [(e as HTMLElement).hidden, e.textContent])).toEqual([false, `${why} Drag on the picture to mark the part you want, then choose Apply crop.`]);
    expect(new URL(editor.url()).search).toBe(`?id=${shot.record.id}`);
    // Dragging and pressing Enter gives the part that was wanted.
    await editor.bringToFront();
    const at = (x: number, y: number) => editor.evaluate((x, y) => (window as any).pelashotEditor.toScreen(x, y), x, y);
    const a = await at(100, 100), b = await at(500, 400);
    await editor.mouse.move(a.x, a.y); await editor.mouse.down(); await editor.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 }); await editor.mouse.move(b.x, b.y, { steps: 4 }); await editor.mouse.up();
    await editor.keyboard.press('Enter');
    const crop = await editor.evaluate(() => (window as any).pelashotEditor.edits.crop);
    expect([Math.round(crop.x), Math.round(crop.y), Math.round(crop.w), Math.round(crop.h)]).toEqual([100, 100, 400, 300]);
    expect(await editor.$eval('#dims', (e) => e.textContent)).toBe('400 × 300 px');
    // Opened again later, it starts as any capture does, with the reason and without the advice.
    await editor.reload({ waitUntil: 'load' });
    await editor.waitForFunction(() => (window as any).pelashotEditor?.tool === 'select', { timeout: 15000 });
    expect(await editor.$eval('#notice', (e) => e.textContent)).toBe(why);
    await editor.close();
  }, 60000);

  it('does the same when a part is asked for without the menu, whatever is set to happen after a capture', async () => {
    // The toolbar button set to capture an element stands in for the keyboard shortcut, which goes the same way.
    await ext.set({ iconAction: 'element', afterCapture: 'save' });
    try {
      const { page } = await ext.open('chrome://version/');
      const t0 = Date.now();
      const asked = await ext.watchSaves();
      const savedBefore = (await asked()).length;
      const opened = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
      await ext.clickIcon(page);
      const editor = (await (await opened).page())!;
      await editor.waitForFunction(() => (window as any).pelashotEditor?.tool === 'crop', { timeout: 15000 });
      expect(editor.url()).not.toContain('crop');
      const shot = await ext.latest(t0);
      expect(shot.record.mode).toBe('visible');
      expect(shot.record.notice).toMatch(/^The browser does not let extensions scroll its own pages/);
      // Nothing was saved behind the person's back: the whole visible area is not what was asked for.
      expect((await asked()).length).toBe(savedBefore);
      await editor.close();
    } finally {
      await ext.set({ iconAction: 'popup', afterCapture: 'editor' });
    }
  }, 60000);

  it('says so in the menu when the browser lets nothing be captured at all, and offers nothing it cannot do there', async () => {
    const { page } = await ext.open('about:blank');
    const t0 = Date.now();
    const popup = await ext.openPopup(page);
    expect(await popup.$eval('#note', (e) => [(e as HTMLElement).hidden, e.textContent])).toEqual([false, 'The browser does not let extensions capture this page at all.']);
    // Only what does not depend on the page in front is left.
    expect(await menuModes(popup)).toEqual(['Full page (off)', 'Visible area (off)', 'Region (off)', 'Element (off)', 'Pick scroll area (off)', 'Follow my scrolling (off)', 'Endless page (off)', 'All tabs in this window']);
    expect(await popup.$('#note a')).toBeNull();
    await popup.$eval('button.mode:nth-of-type(2)', (b) => (b as HTMLButtonElement).click());
    await wait(1200);
    expect(await ext.captures(t0)).toEqual([]);
    await popup.close();
    // Asked for without the menu, the capture is refused, and the toolbar button says why.
    await ext.set({ iconAction: 'visible' });
    try {
      await ext.clickIcon(page);
      const button = () => ext.driver.evaluate(async () => [await chrome.action.getBadgeText({}), await chrome.action.getTitle({})]);
      for (let i = 0; i < 100 && (await button())[0] !== '!'; i++) await wait(100);
      expect(await button()).toEqual(['!', 'PelaShot: The browser does not let extensions capture this page at all.']);
      expect(await ext.captures(t0)).toEqual([]);
    } finally {
      await ext.set({ iconAction: 'popup' });
    }
  }, 60000);

  it('treats a PDF in the browser\'s viewer the same way, and frames a region on it', async () => {
    const { page } = await ext.open(`${server.url}/doc.pdf`);
    await wait(800);
    const t0 = Date.now();
    const popup = await ext.openPopup(page);
    expect(await popup.$eval('#note', (e) => e.textContent)).toBe('The browser does not let extensions scroll its PDF viewer or mark things in it. Visible area, Region and Follow my scrolling still work here.');
    expect(await menuModes(popup)).toEqual(MODES_ON_PROTECTED);
    expect(await popup.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(600);
    const opened = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await popup.click('button.mode:nth-of-type(3)');
    await page.bringToFront();
    await page.waitForSelector('[data-pelashot-ui]');
    expect(await ext.uiText(page)).toMatch(/^Drag to select an area/);
    // A drag begun the moment the frame for the region appears on a PDF is sometimes not seen:
    // 1 drag in 5 was missed with no pause, none in 25 with a pause of 60 ms or more. The PDF is
    // shown by a frame of its own, and it seems the browser goes on sending the mouse there until
    // it has drawn the page once more. A hand takes longer than that from the menu to the page.
    await wait(300);
    await page.mouse.move(200, 200); await page.mouse.down(); await page.mouse.move(400, 350, { steps: 5 }); await page.mouse.move(600, 500, { steps: 5 }); await page.mouse.up();
    const shot = await ext.latest(t0);
    expect([shot.width, shot.height, shot.record.mode, shot.record.notice]).toEqual([400, 300, 'region', undefined]);
    await (await (await opened).page())!.close();
  }, 60000);

  it('opens the image screen from the toolbar menu', async () => {
    const { page } = await ext.open(`${server.url}/bands.html?n=6`);
    const popup = await ext.openPopup(page);
    expect(await popup.$$eval('button.more b', (els) => els.map((e) => e.textContent))).toEqual(['Capture a list of pages', 'Open an image']);
    const waiting = ext.browser.waitForTarget((t) => t.url() === `chrome-extension://${ext.id}/editor.html`, { timeout: 15000 });
    await popup.click('button.more:nth-of-type(2)');
    const screen = (await (await waiting).page())!;
    await screen.waitForSelector('#importPick');
    expect(await screen.$eval('#import h2', (e) => e.textContent)).toBe('Open an image');
    await screen.close();
  }, 60000);

  it('never talks to the network', async () => {
    expect(ext.requests).toEqual([]);
  });
});
