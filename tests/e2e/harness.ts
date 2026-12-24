// Launches Chrome with the test build of the extension, serves the test pages, and gives tests a
// way to start captures and read the results back as decoded pixels.
import http from 'node:http';
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import puppeteer, { type Browser, type Page, type Target, type WebWorker } from 'puppeteer-core';
import { PNG } from 'pngjs';
import type { TextLayer } from '../../src/shared/textlayer';

const ROOT = path.resolve(__dirname, '../..');

export function bandColor(i: number): [number, number, number] {
  return [(i * 37) % 256, (i * 91) % 256, (i * 53 + 80) % 256];
}

function solidPng(rgb: [number, number, number]): Buffer {
  const png = new PNG({ width: 8, height: 8 });
  for (let i = 0; i < 64; i++) { png.data[i * 4] = rgb[0]; png.data[i * 4 + 1] = rgb[1]; png.data[i * 4 + 2] = rgb[2]; png.data[i * 4 + 3] = 255; }
  return PNG.sync.write(png);
}

/** A small PDF with blank pages, to see how the browser's own PDF viewer is dealt with. */
function blankPdf(pages: number): string {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(' ')}]/Count ${pages}>>`];
  for (let i = 0; i < pages; i++) objs.push('<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]>>');
  let out = '%PDF-1.4\n';
  const at: number[] = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj${o}endobj\n`; });
  const xref = out.length;
  return `${out}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
}

/**
 * A PDF with something on every page: lines of grey bars of many lengths, as text is, and no two
 * lines alike. For following a PDF while it is scrolled, which needs things to go by.
 */
function markedPdf(pages: number): string {
  let seed = 17;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(' ')}]/Count ${pages}>>`];
  for (let i = 0; i < pages; i++) {
    let draw = '';
    for (let line = 0; line < 30; line++) {
      const y = 752 - line * 24;
      let x = 44;
      while (x < 520) {
        const w = 12 + Math.floor(next() * 70), g = (0.1 + next() * 0.5).toFixed(2);
        draw += `${g} ${g} ${g} rg ${x} ${y} ${Math.min(w, 556 - x)} 9 re f\n`;
        x += w + 8;
      }
    }
    objs.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents ${4 + i * 2} 0 R>>`, `<</Length ${draw.length}>>stream\n${draw}endstream`);
  }
  let out = '%PDF-1.4\n';
  const at: number[] = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj${o}endobj\n`; });
  const xref = out.length;
  return `${out}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
}

export function startServer(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/doc.pdf') { res.writeHead(200, { 'content-type': 'application/pdf' }); res.end(blankPdf(4)); return; }
    if (u.pathname === '/marks.pdf') { res.writeHead(200, { 'content-type': 'application/pdf' }); res.end(markedPdf(4)); return; }
    if (u.pathname === '/img') {
      const body = solidPng(bandColor(Number(u.searchParams.get('c') ?? 0)));
      setTimeout(() => { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }); res.end(body); }, Number(u.searchParams.get('delay') ?? 0));
      return;
    }
    const file = path.join(ROOT, 'test-pages', path.basename(u.pathname));
    if (!existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/html' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const { port } = server.address() as { port: number };
    resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close() });
  }));
}

export interface Shot { width: number; height: number; tiles: PNG[]; record: Record<string, any>; px(x: number, y: number): [number, number, number] }

export class Ext {
  browser!: Browser;
  driver!: Page;
  id = '';
  downloads = mkdtempSync(path.join(tmpdir(), 'pelashot-dl-'));
  /** The welcome page a new install opened, for a launch that asked to keep it. */
  welcome: Page | null = null;
  /** Uncaught exceptions and console errors from any part of the extension, including its scripts running in test pages. */
  errors: string[] = [];
  /** Every request the extension made that would leave the browser. It must stay empty. */
  requests: string[] = [];

  /** Returns the errors seen so far and forgets them. Every test file ends by checking this is empty. */
  takeErrors(): string[] {
    const out = this.errors;
    this.errors = [];
    return out;
  }

  /**
   * A worker that an extension page started (the text reader runs in some). Its errors and its
   * requests count like the page's own.
   */
  private watchWorker(worker: WebWorker, owner: string): void {
    if (!worker.url().startsWith('chrome-extension://')) return;
    const s = worker.client;
    const where = `a worker (${worker.url().split('/').pop()}) of ${owner}`;
    s.on('Runtime.exceptionThrown', (e) => this.errors.push(`[exception in ${where}] ${String(e.exceptionDetails.exception?.description ?? e.exceptionDetails.text)}`));
    s.on('Runtime.consoleAPICalled', (e) => { if (e.type === 'error') this.errors.push(`[console.error in ${where}] ${e.args.map((a) => a.value ?? a.description ?? '').join(' ')}`); });
    s.on('Network.requestWillBeSent', (e) => { if (/^(https?|wss?|ftp):/i.test(e.request.url)) this.requests.push(`${e.request.method} ${e.request.url} from ${where}`); });
    s.on('Network.webSocketCreated', (e) => this.requests.push(`WebSocket ${e.url} from ${where}`));
    void s.send('Network.enable').catch(() => {});
  }

  private watch(target: Target): void {
    if (!['page', 'service_worker', 'background_page', 'other'].includes(target.type())) return;
    const mine = (url?: string) => (url ?? '').startsWith('chrome-extension://');
    void (async () => {
      try {
        const s = await target.createCDPSession();
        s.on('Runtime.exceptionThrown', (e) => {
          const d = e.exceptionDetails;
          const text = String(d.exception?.description ?? d.text);
          if (mine(target.url()) || mine(d.url) || mine(d.stackTrace?.callFrames?.[0]?.url) || text.includes('chrome-extension://')) this.errors.push(`[exception in ${target.url()}] ${text}`);
        });
        s.on('Runtime.consoleAPICalled', (e) => {
          if (e.type !== 'error' || !(mine(target.url()) || mine(e.stackTrace?.callFrames?.[0]?.url))) return;
          this.errors.push(`[console.error in ${target.url()}] ${e.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
        });
        s.on('Log.entryAdded', (e) => {
          if (e.entry.level === 'error' && (mine(target.url()) || mine(e.entry.url))) this.errors.push(`[log in ${target.url()}] ${e.entry.text}`);
        });
        const leaves = (url: string) => /^(https?|wss?|ftp):/i.test(url);
        s.on('Network.requestWillBeSent', (e) => {
          const from = e.initiator?.stack?.callFrames?.[0]?.url ?? e.initiator?.url ?? '';
          // A test sending a tab that shows an extension page on to a web page is the test's doing,
          // like someone typing an address. A page that sends itself somewhere is still counted.
          const typed = e.type === 'Document' && e.initiator?.type === 'other';
          if (!typed && leaves(e.request.url) && (mine(target.url()) || mine(from))) this.requests.push(`${e.request.method} ${e.request.url} from ${target.url()}`);
        });
        s.on('Network.webSocketCreated', (e) => {
          if (mine(target.url()) || mine(e.initiator?.stack?.callFrames?.[0]?.url)) this.requests.push(`WebSocket ${e.url} from ${target.url()}`);
        });
        await s.send('Runtime.enable');
        await s.send('Log.enable').catch(() => {});
        await s.send('Network.enable').catch(() => {});
        // Some faults (a ResizeObserver loop, for one) only show up as an "error" event on the window,
        // which is also what the browser lists on its extension Errors page. Turn those into console errors.
        if (target.type() === 'page') {
          const page = await target.page();
          const hook = () => {
            const w = window as unknown as { __fsErrHook?: boolean };
            if (w.__fsErrHook) return;
            w.__fsErrHook = true;
            window.addEventListener('error', (e) => console.error(`window error event: ${e.message}`));
            window.addEventListener('unhandledrejection', (e) => console.error(`unhandled rejection: ${e.reason?.message ?? e.reason}`));
          };
          await page?.evaluateOnNewDocument(hook);
          await page?.evaluate(hook).catch(() => {});
          page?.on('workercreated', (worker) => this.watchWorker(worker, target.url()));
          for (const worker of page?.workers() ?? []) this.watchWorker(worker, target.url());
        }
      } catch { /* the target went away before we could attach */ }
    })();
  }

  /**
   * Starts the browser with the extension loaded. Most tests use the test build, which may start
   * captures without a toolbar click; `build: 'dist'` loads exactly what ships.
   */
  async launch(extraArgs: string[] = [], build: 'dist' | 'dist-test' = 'dist-test', opts: { keepWelcome?: boolean } = {}): Promise<void> {
    const dist = path.join(ROOT, build);
    this.browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
      headless: true,
      enableExtensions: true,
      pipe: true,
      defaultViewport: null,
      // Puppeteer hides scrollbars in headless mode by default. Real browsers on Windows and Linux
      // show 15 px ones that take up room, so the tests must too.
      ignoreDefaultArgs: ['--hide-scrollbars'],
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--window-size=1280,900', '--no-sandbox', ...extraArgs],
    });
    this.browser.on('targetcreated', (t) => this.watch(t));
    for (const t of this.browser.targets()) this.watch(t);
    const sw = await this.browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().includes('background.js'), { timeout: 15000 });
    this.id = new URL(sw.url()).host;
    // A new install opens the welcome page. Tests start from a browser without it, as it is on
    // every day after the first, unless the welcome page is what they are about.
    const welcome = await this.browser.waitForTarget((t) => t.type() === 'page' && t.url() === `chrome-extension://${this.id}/welcome.html`, { timeout: 15000 });
    this.welcome = (await welcome.page())!;
    if (!opts.keepWelcome) { await this.welcome.close(); this.welcome = null; }
    // The browser keeps its own list of an extension's errors, the one shown at chrome://extensions.
    // It is kept for extensions loaded by hand; for one given on the command line it has to be asked for.
    await this.onExtensionsPage(async (id) => {
      await (chrome as any).developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
      await (chrome as any).developerPrivate.updateExtensionConfiguration({ extensionId: id, errorCollection: true });
    });
    // The driver is an extension page in its own window, so the page under test stays the active tab.
    const cdp = await this.browser.target().createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: this.downloads, eventsEnabled: true });
    const { targetId } = await cdp.send('Target.createTarget', { url: `chrome-extension://${this.id}/history.html?driver`, newWindow: true });
    const target = await this.browser.waitForTarget((t) => (t as any)._targetId === targetId);
    this.driver = (await target.page())!;
    await this.resumeRestartedWorkers();
    // Opens the extension's database only once the extension has created it, so a test can
    // never create an empty one first.
    await this.driver.evaluate(() => {
      (window as any).fsdb = async (): Promise<IDBDatabase | null> => {
        if (!(await indexedDB.databases()).some((d) => d.name === 'fullshot')) return null;
        return new Promise((res, rej) => { const r = indexedDB.open('fullshot'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      };
      (window as any).fsAll = async (store: string): Promise<any[]> => {
        const db: IDBDatabase | null = await (window as any).fsdb();
        if (!db || !db.objectStoreNames.contains(store)) { db?.close(); return []; }
        const all: any[] = await new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        db.close();
        return all;
      };
    });
  }

  /** Capture records (without images) created at or after a time. */
  captures(after = 0): Promise<Record<string, any>[]> {
    return this.driver.evaluate(async (after) => {
      const all: any[] = await (window as any).fsAll('captures');
      return all.filter((c) => c.createdAt >= after).sort((a, b) => b.createdAt - a.createdAt).map((c) => ({ ...c, thumb: undefined }));
    }, after);
  }

  frameCount(): Promise<number> {
    return this.driver.evaluate(async () => (await (window as any).fsAll('frames')).length);
  }

  page: Page | null = null;

  /** Loads a URL in the single test tab, which stays the active tab of the main window. */
  async open(url: string): Promise<{ page: Page; tabId: number }> {
    this.page ??= (await this.browser.pages()).find((p) => p.url() === 'about:blank') ?? (await this.browser.newPage());
    const page = this.page;
    await page.goto(url, { waitUntil: 'load' });
    await page.bringToFront();
    const tabId = await this.driver.evaluate(async () => {
      const me = (await chrome.windows.getCurrent()).id;
      return (await chrome.tabs.query({ active: true })).find((t) => t.windowId !== me)!.id!;
    });
    return { page, tabId };
  }

  /** Clicks the toolbar button for real, which is the only way to get the activeTab grant. */
  async clickIcon(page: Page): Promise<void> {
    const extension = (await this.browser.extensions()).get(this.id)!;
    await page.triggerExtensionAction(extension);
  }

  /** Clicks the toolbar button and returns the menu that opens. */
  async openPopup(page: Page): Promise<Page> {
    const waiting = this.browser.waitForTarget((t) => t.url() === `chrome-extension://${this.id}/popup.html`, { timeout: 15000 });
    await this.clickIcon(page);
    const popup = await (await waiting).asPage();
    await popup.waitForSelector('button.mode');
    return popup;
  }

  /**
   * The text PelaShot is showing on a page (progress, pickers, messages). It is drawn in closed
   * shadow trees so pages cannot read or restyle it; the debugging protocol can still see inside.
   */
  async uiText(page: Page): Promise<string> {
    const cdp = await page.createCDPSession();
    try {
      const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
      const out: string[] = [];
      const walk = (n: any, inside: boolean): void => {
        const mine = inside || (n.attributes ?? []).includes('data-pelashot-ui');
        if (mine && n.nodeType === 3 && n.nodeValue.trim()) out.push(n.nodeValue.trim());
        for (const c of [...(n.children ?? []), ...(n.shadowRoots ?? [])]) walk(c, mine);
      };
      walk(root, false);
      return out.join(' | ');
    } finally { await cdp.detach().catch(() => {}); }
  }

  private swTarget(): Promise<Target> {
    return this.browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().includes('background.js'), { timeout: 15000 });
  }

  /** Runs code inside the service worker (through a fresh debugger session, so it also works after a restart). */
  async inWorker<T>(fn: (...args: any[]) => T | Promise<T>, ...args: unknown[]): Promise<T> {
    const s = await (await this.swTarget()).createCDPSession();
    try {
      const r = await s.send('Runtime.evaluate', { expression: `(${fn.toString()})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value as T;
    } finally { await s.detach().catch(() => {}); }
  }

  private swStatus: ((status: string) => void)[] = [];

  /**
   * A worker the browser restarts while a debugger is attached waits for the debugger before it
   * runs. Nobody is debugging here, so let it go as soon as it starts.
   */
  private async resumeRestartedWorkers(): Promise<void> {
    const cdp = await this.driver.createCDPSession();
    cdp.on('ServiceWorker.workerVersionUpdated', (e) => {
      for (const v of e.versions) {
        for (const fn of this.swStatus) fn(v.runningStatus);
        if (v.runningStatus !== 'starting') continue;
        void (async () => {
          for (const t of this.browser.targets().filter((x) => x.type() === 'service_worker')) {
            const s = await t.createCDPSession().catch(() => null);
            await s?.send('Runtime.runIfWaitingForDebugger').catch(() => {});
            await s?.detach().catch(() => {});
          }
        })();
      }
    });
    await cdp.send('ServiceWorker.enable');
    this.stopAll = async () => { await cdp.send('ServiceWorker.stopAllWorkers'); };
  }
  private stopAll: () => Promise<void> = async () => {};

  /** Stops the service worker the way the browser may at any moment. The next event starts a fresh one. */
  async stopWorker(): Promise<void> {
    const stopped = new Promise<void>((res) => { this.swStatus.push((st) => { if (st === 'stopped') res(); }); });
    await this.stopAll();
    await stopped;
    this.swStatus = [];
  }

  /** Records the file names the service worker asks the browser to save (headless Chrome renames files on disk). */
  async watchSaves(): Promise<() => Promise<string[]>> {
    await this.inWorker(() => {
      const g = globalThis as any;
      if (g.asked) return;
      g.asked = [];
      const real = chrome.downloads.download.bind(chrome.downloads);
      (chrome.downloads as any).download = (o: chrome.downloads.DownloadOptions) => { g.asked.push(o.filename); return real(o); };
    });
    return () => this.inWorker(() => (globalThis as any).asked as string[]);
  }

  /** Starts a capture without waiting for it, for modes that need a pick on the page first. */
  start(tabId: number, mode: string, opts: Record<string, unknown> = {}): Promise<void> {
    return this.driver.evaluate(async (tabId, mode, opts) => {
      await chrome.runtime.sendMessage({ ns: 'pelashot', type: 'start', tabId, mode, opts: { quiet: true, ...opts } });
    }, tabId, mode, opts as any);
  }

  async latest(after: number, timeout = 30000): Promise<Shot> {
    const t0 = Date.now();
    for (;;) {
      const id = (await this.captures(after))[0]?.id ?? null;
      if (id) return this.read(id);
      if (Date.now() - t0 > timeout) throw new Error('no new capture appeared');
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  set(settings: Record<string, unknown>): Promise<void> {
    return this.driver.evaluate((s) => chrome.storage.local.set(s), settings as any);
  }

  async capture(tabId: number, mode: string, opts: Record<string, unknown> = {}): Promise<Shot> {
    const id = await this.driver.evaluate(async (tabId, mode, opts) => {
      const res = await chrome.runtime.sendMessage({ ns: 'pelashot', type: 'start', tabId, mode, opts: { quiet: true, ...opts }, wait: true });
      return res?.id as string | null;
    }, tabId, mode, opts as any);
    if (!id) throw new Error('capture did not finish');
    return this.read(id);
  }

  async read(id: string): Promise<Shot> {
    const data = await this.driver.evaluate(async (id) => {
      const db: IDBDatabase = await (window as any).fsdb();
      const get = (store: string, key: IDBValidKey) => new Promise<any>((res, rej) => { const r = db.transaction(store).objectStore(store).get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const rec = await get('captures', id);
      const tiles: string[] = [];
      for (let i = 0; i < rec.tiles.length; i++) {
        const t = await get('tiles', [id, i]);
        tiles.push(await new Promise<string>((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(t.blob); }));
      }
      db.close();
      delete rec.thumb;
      return { rec, tiles };
    }, id);
    const tiles = data.tiles.map((b64) => PNG.sync.read(Buffer.from(b64, 'base64')));
    const offsets: number[] = [];
    let y = 0;
    for (const t of tiles) { offsets.push(y); y += t.height; }
    return {
      width: tiles[0].width, height: y, tiles, record: data.rec,
      px(x, yy) {
        let i = offsets.length - 1;
        while (i > 0 && offsets[i] > yy) i--;
        const t = tiles[i];
        const o = ((yy - offsets[i]) * t.width + x) * 4;
        return [t.data[o], t.data[o + 1], t.data[o + 2]];
      },
    };
  }

  /** The words and links kept with a capture, or undefined when there are none. */
  text(id: string): Promise<TextLayer | undefined> {
    return this.driver.evaluate(async (id) => {
      const db: IDBDatabase = await (window as any).fsdb();
      const v = await new Promise<any>((res, rej) => { const r = db.transaction('kv').objectStore('kv').get(`text:${id}`); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      db.close();
      return v;
    }, id);
  }

  /** The files the browser has saved, newest first. */
  downloadList(): Promise<{ file: string; state: string; mime: string; id: number }[]> {
    return this.driver.evaluate(async () => (await chrome.downloads.search({ orderBy: ['-startTime'], limit: 20 })).map((d) => ({ file: d.filename, state: d.state, mime: d.mime, id: d.id })));
  }

  /** Does something that saves files and returns the new downloads once they are complete. */
  async saved(click: () => Promise<unknown>, timeout = 60000): Promise<{ file: string; state: string; mime: string; id: number }[]> {
    const before = new Set((await this.downloadList()).map((d) => d.id));
    await click();
    const t0 = Date.now();
    for (;;) {
      const fresh = (await this.downloadList()).filter((d) => !before.has(d.id));
      if (fresh.length && fresh.every((d) => d.state === 'complete')) { await new Promise((r) => setTimeout(r, 200)); return fresh; }
      if (Date.now() - t0 > timeout) throw new Error('no download finished');
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** Entries a test brings about on purpose in the browser's own list of errors (see listedErrors). */
  expectedListed: RegExp[] = [];

  /** Runs something on the browser's Extensions page, the only place its list of an extension's errors can be switched on and read. */
  private async onExtensionsPage<T>(fn: (id: string) => Promise<T>): Promise<T> {
    const cdp = await this.browser.target().createCDPSession();
    const { targetId } = await cdp.send('Target.createTarget', { url: 'chrome://extensions', newWindow: true });
    const target = await this.browser.waitForTarget((t) => (t as any)._targetId === targetId);
    const page = (await target.page())!;
    try {
      await page.waitForFunction(() => !!(window as any).chrome?.developerPrivate, { timeout: 15000 });
      return await page.evaluate(fn, this.id);
    } finally {
      await page.close().catch(() => {});
      await cdp.detach().catch(() => {});
    }
  }

  /**
   * What the browser itself lists under "Errors" on the extension's card at chrome://extensions:
   * the very list a person looks at. Warnings are on it too, and count here as well.
   */
  listedErrors(): Promise<string[]> {
    return this.onExtensionsPage(async (id) => {
      const info = await (chrome as any).developerPrivate.getExtensionInfo(id);
      return [...info.manifestErrors, ...info.runtimeErrors].map((e: any) => `${e.message} (${e.severity ?? 'manifest'}, ${String(e.source).split('/').pop()}${e.contextUrl ? `, on ${String(e.contextUrl).split('/').pop()}` : ''})`);
    });
  }

  /** Closes the browser. Fails if the browser listed any error for the extension that no test asked for. */
  async close(): Promise<void> {
    if (!this.browser) return;
    let listed: string[] = [];
    if (this.id) listed = await this.listedErrors().catch((e) => [`The browser's list of errors could not be read: ${String(e?.message ?? e)}`]);
    await this.browser.close();
    const surprise = listed.filter((line) => !this.expectedListed.some((re) => re.test(line)));
    if (surprise.length) throw new Error(`The browser lists these under Errors for the extension:\n${surprise.join('\n')}`);
  }
}

export const same = (a: number[], b: number[], tol = 2) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

type Word = TextLayer['words'][number];
export type Colours = Record<string, [number, number, number]>;
export const pad = (i: number) => String(i).padStart(3, '0');
/** The ruler of text.html: word number i (M001, M002, …) has a colour of its own behind it. */
export const ruler = (from: number, to: number): Colours => Object.fromEntries(Array.from({ length: to - from + 1 }, (_, k) => {
  const i = from + k;
  return [`M${pad(i)}`, [(i * 37) % 256, (i * 91) % 256, (i * 53 + 80) % 256]];
}));
/** Other words of text.html with a colour behind them. */
export const MARKS: Colours = { MAGENTA: [255, 0, 255], YELLOWSHADOW: [255, 255, 0], CYANFRAME: [0, 255, 255], LASTMARK: [0, 255, 128] };

/** The words as a reader would get them: a space between words, except where one carries straight on from the last. */
export const textOf = (words: Word[]) => words.map((w, i) => (i && !w[5] ? ' ' : '') + w[4]).join('');

/**
 * The words as someone reading a PDF of the capture gets them: pieces that carry straight on from
 * each other on one line are a single word, and a word broken over two lines is two.
 */
export function readerWords(words: Word[]): string[] {
  const out: string[] = [];
  words.forEach((w, i) => {
    const prev = words[i - 1];
    if (i && w[5] && Math.abs(w[1] - prev[1]) < Math.max(w[3], prev[3]) * 0.6) out[out.length - 1] += w[4];
    else out.push(w[4]);
  });
  return out;
}

/**
 * Finds, in one pass over the picture, the box of the pixels that have exactly each given colour.
 * Test pages paint a solid colour behind certain words, so this tells where a word really is.
 */
export function colourBoxes(shot: Shot, colours: Colours): Record<string, { x: number; y: number; w: number; h: number } | undefined> {
  const names = new Map<number, string>();
  for (const [name, [r, g, b]] of Object.entries(colours)) names.set((r << 16) | (g << 8) | b, name);
  const found = new Map<string, [number, number, number, number]>();
  let top = 0;
  for (const t of shot.tiles) {
    const d = t.data;
    for (let y = 0; y < t.height; y++) {
      for (let x = 0, o = y * t.width * 4; x < t.width; x++, o += 4) {
        const name = names.get((d[o] << 16) | (d[o + 1] << 8) | d[o + 2]);
        if (name === undefined) continue;
        const b = found.get(name);
        if (!b) found.set(name, [x, top + y, x, top + y]);
        else { if (x < b[0]) b[0] = x; if (x > b[2]) b[2] = x; b[3] = top + y; }
      }
    }
    top += t.height;
  }
  const out: Record<string, { x: number; y: number; w: number; h: number } | undefined> = {};
  for (const [name, b] of found) out[name] = { x: b[0], y: b[1], w: b[2] - b[0] + 1, h: b[3] - b[1] + 1 };
  return out;
}

/**
 * Checks that each named word of the text layer lies on the colour painted behind it in the
 * picture. Returns what is wrong, empty when all is well.
 */
export function misplaced(shot: Shot, words: Word[], colours: Colours, tolerance = 1.5): string[] {
  const boxes = colourBoxes(shot, colours);
  const bad: string[] = [];
  for (const name of Object.keys(colours)) {
    const hits = words.filter((w) => w[4] === name);
    const box = boxes[name];
    if (hits.length !== 1) { bad.push(`${name}: in the text ${hits.length} times`); continue; }
    if (!box) { bad.push(`${name}: its colour is not in the picture`); continue; }
    const [x, y, w, h] = hits[0];
    const off = Math.max(Math.abs(x - box.x), Math.abs(y - box.y), Math.abs(x + w - box.x - box.w), Math.abs(y + h - box.y - box.h));
    if (off > tolerance) bad.push(`${name}: text at ${[x, y, w, h]} but pixels at ${[box.x, box.y, box.w, box.h]}`);
  }
  return bad;
}
