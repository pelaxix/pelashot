// What a new install does and an update does not: the welcome page opens once, on the first day.
// The other test files give the extension to the browser on its command line, and an extension
// given that way cannot be reloaded. Here it is installed into the running browser instead.
import path from 'node:path';
import puppeteer, { type Browser } from 'puppeteer-core';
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
  }, 60000);
});
