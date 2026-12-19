import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'puppeteer-core';
import { Ext, startServer } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
let page: Page;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cards = () => page.$$eval('.item .title', (els) => els.map((e) => e.textContent));
const stored = () => ext.driver.evaluate(() => chrome.storage.local.get(null)) as Promise<Record<string, any>>;
const synced = () => ext.driver.evaluate(() => chrome.storage.sync.get(null)) as Promise<Record<string, any>>;
/** What is in the small key-value store: the page text kept with each capture ("text:<id>") and the chosen save folder. */
const kept = () => ext.driver.evaluate(async () => {
  const db: IDBDatabase = await (window as any).fsdb();
  const keys = await new Promise<IDBValidKey[]>((res, rej) => { const r = db.transaction('kv').objectStore('kv').getAllKeys(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  db.close();
  return keys.map(String).sort();
});
const ids = async () => (await ext.captures()).filter((c) => c.text).map((c) => `text:${c.id}`).sort();

async function goto(file: string) {
  await page.goto(`chrome-extension://${ext.id}/${file}`);
  await wait(500);
}

beforeAll(async () => {
  server = await startServer(); ext = new Ext(); await ext.launch();
  for (const p of ['bands.html?n=6', 'lazy.html', 'inner.html?n=5']) {
    const opened = await ext.open(`${server.url}/${p}`);
    page = opened.page;
    await ext.capture(opened.tabId, 'visible');
  }
  page.on('dialog', (d) => void d.accept());
}, 90000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); });

describe('history page', () => {
  it('lists captures newest first with details, and filters by text and date', async () => {
    await goto('history.html');
    expect(await cards()).toEqual(['Inner scroll test page', 'Lazy images test page', 'Bands test page']);
    expect(await page.$eval('#usage', (e) => e.textContent)).toMatch(/^3 captures · [\d.]+ (KB|MB) used$/);
    expect(await page.$eval('.item .meta:nth-child(3)', (e) => e.textContent)).toContain('Visible area');
    expect(await page.$eval('.item .thumb', (e) => (e as HTMLElement).style.backgroundImage)).toContain('blob:');
    await page.type('#q', 'lazy');
    expect(await cards()).toEqual(['Lazy images test page']);
    await page.$eval('#q', (e) => { (e as HTMLInputElement).value = '127.0.0.1'; e.dispatchEvent(new Event('input')); });
    expect((await cards()).length).toBe(3);
    await page.$eval('#q', (e) => { (e as HTMLInputElement).value = ''; e.dispatchEvent(new Event('input')); });
    const day = (offset: number) => { const d = new Date(Date.now() + offset * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const setDate = (id: string, v: string) => page.$eval(`#${id}`, (e, v) => { (e as HTMLInputElement).value = v; e.dispatchEvent(new Event('input')); }, v);
    await setDate('from', day(1));
    expect((await cards()).length).toBe(0);
    expect(await page.$eval('#empty', (e) => e.textContent)).toMatch(/Nothing matches/);
    await setDate('from', day(0)); await setDate('to', day(0));
    expect((await cards()).length).toBe(3);
    await setDate('from', ''); await setDate('to', '');
  });

  it('reopens a capture in the editor', async () => {
    await page.click('.item .thumb');
    await page.waitForFunction('window.pelashotEditor');
    expect(await page.$eval('#what', (e) => e.textContent)).toBe('Screenshot of Inner scroll test page');
  });

  it('deletes selected captures and their images', async () => {
    await goto('history.html');
    // The two pages that have words came with them (the third is all pictures).
    expect(await kept()).toEqual(await ids());
    expect((await kept()).length).toBe(2);
    const boxes = await page.$$('.item input[type="checkbox"]');
    await boxes[0].click(); await boxes[2].click();
    expect(await page.$eval('#del', (e) => e.textContent)).toBe('Delete selected (2)');
    await page.click('#del');
    await page.waitForFunction(() => document.querySelectorAll('.item').length === 1);
    expect(await cards()).toEqual(['Lazy images test page']);
    expect(await ext.driver.evaluate(async () => (await (window as any).fsAll('tiles')).length)).toBe(1);
    // The words go with the picture.
    expect(await kept()).toEqual([]);
  });

  it('removes captures older than the retention setting', async () => {
    await page.evaluate(async () => {
      const db: IDBDatabase = await new Promise((res) => { const r = indexedDB.open('fullshot'); r.onsuccess = () => res(r.result); });
      const store = () => db.transaction('captures', 'readwrite').objectStore('captures');
      const all: any[] = await new Promise((res) => { const r = store().getAll(); r.onsuccess = () => res(r.result); });
      const old = { ...all[0], id: 'old-one', title: 'Old capture', createdAt: Date.now() - 40 * 86400000 };
      await new Promise((res) => { const r = store().put(old); r.onsuccess = res; });
      db.close();
    });
    await goto('history.html');
    expect(await cards()).toEqual(['Lazy images test page', 'Old capture']);
    await ext.set({ retentionDays: 30 });
    await goto('history.html');
    expect(await cards()).toEqual(['Lazy images test page']);
    await ext.set({ retentionDays: 0 });
  });

  it('clears everything', async () => {
    // Something else in the same store, as the chosen save folder is, must survive.
    await ext.driver.evaluate(async () => {
      const db: IDBDatabase = await (window as any).fsdb();
      await new Promise<void>((res, rej) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put('stays', 'not-page-text');
        tx.objectStore('kv').put({ v: 1, words: [[0, 0, 10, 10, 'left-over']], links: [] }, 'text:left-over');
        tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
      });
      db.close();
    });
    expect(await kept()).toEqual(['not-page-text', 'text:left-over']);
    await page.click('#clear');
    await page.waitForFunction(() => document.querySelectorAll('.item').length === 0);
    expect(await page.$eval('#empty', (e) => e.textContent)).toMatch(/No captures yet/);
    expect(await ext.driver.evaluate(async () => (await (window as any).fsAll('tiles')).length + (await (window as any).fsAll('captures')).length)).toBe(0);
    expect(await kept()).toEqual(['not-page-text']);
  });
});

describe('settings page', () => {
  it('saves every kind of control', async () => {
    await goto('options.html');
    await page.select('#f-format', 'jpeg');
    await page.click('#f-hideFixed');
    await page.select('#f-retentionDays', '90');
    await page.$eval('#f-settleDelay', (e) => { (e as HTMLInputElement).value = '400'; e.dispatchEvent(new Event('change')); });
    await page.$eval('#f-quality', (e) => { (e as HTMLInputElement).value = '70'; e.dispatchEvent(new Event('change')); });
    await page.$eval('#f-filenameTemplate', (e) => { (e as HTMLInputElement).value = '{title}-{n}'; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); });
    await wait(300);
    expect(await stored()).toMatchObject({ format: 'jpeg', hideFixed: false, retentionDays: 90, settleDelay: 400, quality: 70, filenameTemplate: '{title}-{n}' });
    expect(await page.$eval('.hint span', (e) => e.textContent)).toBe('Example: Quarterly report-12.png');
    // Settings stay in this browser profile: nothing is written to the storage Chrome can sync.
    expect(await synced()).toEqual({});
  });

  it('moves settings left in synced storage by an older build onto the device, once', async () => {
    await ext.driver.evaluate(async () => {
      const mine = await chrome.storage.local.get(null);
      await chrome.storage.local.remove(['settingsOnDevice', 'format', 'quality', 'retentionDays']);
      await chrome.storage.sync.set({ format: 'webp', quality: 55, hideFixed: true, notASetting: 'x' });
      (window as any).before = mine;
    });
    await goto('options.html');
    await page.waitForFunction(() => (document.querySelector('#f-format') as HTMLSelectElement | null)?.value === 'webp');
    const now = await stored();
    // What the old build had synced arrives, but a value already set on this device wins.
    expect(now).toMatchObject({ settingsOnDevice: true, format: 'webp', quality: 55, hideFixed: false });
    expect(await synced()).toEqual({ notASetting: 'x' });
    await ext.driver.evaluate(async () => { await chrome.storage.sync.clear(); await chrome.storage.local.set((window as any).before); });
    await goto('options.html');
    expect(await page.$eval('#f-format', (e) => (e as HTMLSelectElement).value)).toBe('jpeg');
  });

  it('lists the shortcuts the browser assigned', async () => {
    const keys = await page.$eval('#keys', (e) => e.textContent);
    expect(keys).toContain('Capture full pageAlt+Shift+F');
    expect(keys).toContain('Capture a regionAlt+Shift+S');
  });

  it('is light by default and switches theme', async () => {
    // The default is the light look, whatever the system prefers.
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(251, 250, 230)');
    // The header band is the site's yellow, and purple is ink, not a surface.
    expect(await page.$eval('#top', (e) => getComputedStyle(e).backgroundColor)).toBe('rgb(248, 223, 141)');
    expect(await page.$eval('#top .name', (e) => getComputedStyle(e).color)).toBe('rgb(69, 37, 96)');
    expect(await page.evaluate(() => document.fonts.check('900 20px Nunito'))).toBe(true);
    await page.select('#f-theme', 'dark');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(29, 28, 32)');
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await page.select('#f-theme', 'system');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'system');
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(29, 28, 32)');
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(251, 250, 230)');
    await page.emulateMediaFeatures([]);
    await page.select('#f-theme', 'light');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  });

  it('exports settings to a file and imports them back, ignoring junk', async () => {
    const before = new Set(readdirSync(ext.downloads));
    await page.click('#exportSettings');
    let file = '';
    for (let i = 0; i < 50 && !file; i++) { await wait(200); file = readdirSync(ext.downloads).find((f) => !before.has(f) && !f.endsWith('.crdownload')) ?? ''; }
    const full = path.join(ext.downloads, file);
    expect(statSync(full).size).toBeGreaterThan(100);
    const data = JSON.parse(readFileSync(full, 'utf8'));
    expect(data.app).toBe('PelaShot');
    expect(data.settings).toMatchObject({ format: 'jpeg', retentionDays: 90 });
    data.settings.format = 'webp'; data.settings.quality = 5000; data.settings.evil = '<script>'; data.settings.settleDelay = 'fast';
    const edited = path.join(ext.downloads, 'edited.json');
    writeFileSync(edited, JSON.stringify(data));
    await (await page.$<'input'>('#importFile' as 'input'))!.uploadFile(edited);
    await page.waitForFunction(() => document.querySelector('.toast')?.textContent === 'Settings imported');
    const s = await stored();
    expect(s).toMatchObject({ format: 'webp', quality: 100, settleDelay: 150, retentionDays: 90 });
    expect('evil' in s).toBe(false);
    expect(await page.$eval('#f-format', (e) => (e as HTMLSelectElement).value)).toBe('webp');
    writeFileSync(edited, 'not json');
    await (await page.$<'input'>('#importFile' as 'input'))!.uploadFile(edited);
    await page.waitForFunction(() => document.querySelector('.toast')?.textContent?.includes('not a PelaShot settings file'));
    expect((await stored()).format).toBe('webp');
  });

  it('makes the toolbar icon start a capture when asked to', async () => {
    await page.select('#f-iconAction', 'visible');
    await page.select('#f-afterCapture', 'save');
    await wait(400);
    expect(await ext.driver.evaluate(() => chrome.action.getPopup({}))).toBe('');
    const opened = await ext.open(`${server.url}/bands.html?n=6`);
    const t0 = Date.now();
    await ext.clickIcon(opened.page);
    const shot = await ext.latest(t0);
    expect(shot.record.mode).toBe('visible');
    await ext.set({ iconAction: 'popup', afterCapture: 'editor' });
    await wait(400);
    expect(await ext.driver.evaluate(() => chrome.action.getPopup({}))).toMatch(/popup\.html$/);
  });
});
