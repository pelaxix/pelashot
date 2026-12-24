// What a new install does and an update does not: the welcome page opens once, on the first day.
// The other test files give the extension to the browser on its command line, and an extension
// given that way cannot be reloaded. Here it is installed into the running browser instead.
import path from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let browser: Browser;
let id = '';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const welcomeTabs = () => browser.targets().filter((t) => t.type() === 'page' && t.url() === `chrome-extension://${id}/welcome.html`);

/** Runs something on the browser's Extensions page, where an extension is switched on and off and reloaded. */
async function onExtensionsPage<T>(fn: (id: string) => Promise<T>): Promise<T> {
  const page = await browser.newPage();
  try {
    await page.goto('chrome://extensions');
    await page.waitForFunction(() => !!(window as any).chrome?.developerPrivate, { timeout: 15000 });
    return await page.evaluate(fn, id);
  } finally { await page.close(); }
}

beforeAll(async () => {
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, enableExtensions: true, pipe: true, defaultViewport: null,
    args: ['--window-size=1280,900', '--no-sandbox'],
  });
  id = await browser.installExtension(path.resolve(__dirname, '../../dist'));
}, 60000);
afterAll(async () => { await browser?.close(); });

describe('installing and updating', () => {
  it('opens the welcome page once after a new install', async () => {
    await browser.waitForTarget((t) => t.url() === `chrome-extension://${id}/welcome.html`, { timeout: 15000 });
    await wait(1000);
    expect(welcomeTabs().length).toBe(1);
  }, 30000);

  it('opens nothing when the extension is reloaded, which is what an update is', async () => {
    for (const t of welcomeTabs()) await (await t.page())!.close();
    // An extension loaded from a folder runs only in developer mode, which whoever loads one has switched on.
    await onExtensionsPage(() => (chrome as any).developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
    // The reload arrow on the extension's card does this.
    await onExtensionsPage((id) => (chrome as any).developerPrivate.reload(id, { failQuietly: true }));
    // Give a tab the time to open, if one were going to.
    await wait(3000);
    expect(await onExtensionsPage(async (id) => (await (chrome as any).developerPrivate.getExtensionInfo(id)).state)).toBe('ENABLED');
    expect(welcomeTabs().length).toBe(0);
    // The reloaded copy is the one running: its pages open.
    const again = await browser.newPage();
    await again.goto(`chrome-extension://${id}/welcome.html`);
    await again.waitForSelector('#grid .way');
    expect(await again.$eval('h1', (e) => e.textContent)).toBe('PelaShot is ready');
    await again.close();
  }, 60000);
});

// A file on the computer is kept from an extension until its owner flips a switch on the
// extension's page in the browser. A copy from the store starts with the switch off; one given on
// the command line, as in the other test files, cannot have it off. So this is tried here.
describe('a file on the computer', () => {
  const file = `file://${path.resolve(__dirname, '../../test-pages/bands.html')}?n=30`;
  const fileAccess = async (): Promise<boolean> => onExtensionsPage(async (id) => (await (chrome as any).developerPrivate.getExtensionInfo(id)).fileAccess.isActive);
  /** Flips the switch as a click on it does, and waits for the extension, which the browser starts again. */
  async function allowFiles(on: boolean): Promise<void> {
    if (on) await onExtensionsPage((id) => (chrome as any).developerPrivate.updateExtensionConfiguration({ extensionId: id, fileAccess: true }));
    else await onExtensionsPage((id) => (chrome as any).developerPrivate.updateExtensionConfiguration({ extensionId: id, fileAccess: false }));
    for (let i = 0; i < 100 && (await fileAccess()) !== on; i++) await wait(100);
    await wait(1500);
  }
  /** Clicks the toolbar button for real and returns the menu that opens. */
  async function menuOn(page: Page): Promise<Page> {
    const waiting = browser.waitForTarget((t) => t.url() === `chrome-extension://${id}/popup.html`, { timeout: 15000 });
    await page.bringToFront();
    await page.triggerExtensionAction((await browser.extensions()).get(id)!);
    const popup = await (await waiting).asPage();
    await popup.waitForSelector('button.mode');
    return popup;
  }
  const modes = (popup: Page) => popup.$$eval('button.mode', (els) => els.map((b) => `${b.querySelector('b')!.textContent}${(b as HTMLButtonElement).disabled ? ' (off)' : ''}`));
  const ALL = ['Full page', 'Visible area', 'Region', 'Element', 'Pick scroll area', 'Follow my scrolling', 'Endless page', 'All tabs in this window'];

  it('cannot be captured while PelaShot may not open files, and the menu says how to change that', async () => {
    await allowFiles(false);
    const page = await browser.newPage();
    await page.goto(file, { waitUntil: 'load' });
    const popup = await menuOn(page);
    // The browser does not tell an extension what the page is, so the menu can only say what it might be.
    expect(await popup.$eval('#note', (e) => [(e as HTMLElement).hidden, e.textContent])).toEqual([false, 'The browser does not let extensions capture this page. If it is a file on your computer, switch on Allow access to file URLs for PelaShot and try again.']);
    expect(await modes(popup)).toEqual(ALL.map((m) => (m === 'All tabs in this window' ? m : `${m} (off)`)));
    expect(await popup.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(600);
    // A capture asked for some other way is refused by the browser, and PelaShot says the same in full.
    const res = await popup.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return chrome.runtime.sendMessage({ ns: 'pelashot', type: 'start', tabId: tab.id, mode: 'visible', wait: true });
    });
    expect(res).toMatchObject({ error: 'The browser does not let extensions capture this page. If it is a file on your computer, switch on "Allow access to file URLs" for PelaShot (Extensions page, Details) and try again.' });
    // The name of the switch leads to the page it is on.
    const opened = browser.waitForTarget((t) => t.url().startsWith(`chrome://extensions/?id=${id}`), { timeout: 15000 });
    await popup.click('#note a');
    await (await (await opened).page())!.close();
    await page.close();
  }, 90000);

  it('is a page like any other once the switch is on', async () => {
    await allowFiles(true);
    const page = await browser.newPage();
    await page.goto(file, { waitUntil: 'load' });
    const popup = await menuOn(page);
    expect(await popup.$eval('#note', (e) => (e as HTMLElement).hidden)).toBe(true);
    expect(await modes(popup)).toEqual(ALL);
    await popup.close();
    await page.close();
  }, 90000);
});
