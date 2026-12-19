import { MODE_ICONS, MODE_ITEMS, MORE_ITEMS, modeKey, type ModeItem } from '../shared/modes';
import { menuNote, worksOn, type Reach } from '../shared/protected';
import { applyTheme, h } from '../shared/ui';

const AVAILABLE = new Set(__MODES__);

declare const __MODES__: string[];

const host = document.getElementById('modes')!;
const delay = document.getElementById('delay') as HTMLSelectElement;
const say = (text: string) => { const m = document.getElementById('msg')!; m.hidden = false; m.textContent = text; };

async function shortcuts(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const c of await chrome.commands.getAll()) if (c.name) out[c.name.replace('capture-', '')] = c.shortcut ?? '';
  return out;
}

/** The tab this menu was opened on: the one the click on the toolbar button gave access to. */
let tab: chrome.tabs.Tab | undefined;
let reach: Reach = 'open';
/** The browser's words when it refused a script on the page. They say what kind of page it is protecting. */
let refusal = '';

/**
 * Finds out how far PelaShot reaches into the page, without leaving anything in it: no script is
 * allowed on the browser's own pages, and the PDF viewer keeps its document out of reach.
 */
async function reachOf(t: chrome.tabs.Tab | undefined): Promise<Reach> {
  if (!t?.id) return 'open';
  const asked = chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => document.contentType, injectImmediately: true }).then(
    (res): Reach => (res?.[0]?.result === 'application/pdf' ? 'pdf' : 'open'),
    (err): Reach => {
      const said = String((err as Error)?.message ?? err);
      // A tab that went away while we asked says nothing about the page.
      if (/no tab|was removed|was closed|no longer exists/i.test(said)) return 'open';
      refusal = said;
      return 'closed';
    },
  );
  // A page too busy to answer at once is taken for an ordinary one. The capture itself still finds out.
  return Promise.race([asked, new Promise<Reach>((r) => setTimeout(() => r('open'), 500))]);
}

async function choose(item: ModeItem, e: MouseEvent): Promise<void> {
  // Holding Alt gives a quick delayed capture, for menus and hover states.
  const wait = Number(delay.value) || (e.altKey ? 3 : 0);
  try {
    if (item.mode === 'alltabs') {
      // Reading and scripting every tab needs wider access, asked for only here, on first use.
      // The request has to be the first thing the click does, or the browser refuses to show it.
      const ok = await chrome.permissions.request({ permissions: ['tabs'], origins: ['<all_urls>'] }).catch(() => false);
      if (!ok) { say('Capturing all tabs needs access to every tab. Nothing was captured.'); return; }
      const win = await chrome.windows.getCurrent();
      await chrome.runtime.sendMessage({ ns: 'pelashot', type: 'alltabs', windowId: win.id });
    } else {
      const start = { ns: 'pelashot', type: 'start', tabId: tab?.id, mode: item.mode, opts: { ...item.opts, delay: wait } };
      if (reach === 'closed') {
        // PelaShot cannot show anything on a page like this one, so the menu stays open to say how it went.
        say('Capturing…');
        const res = (await chrome.runtime.sendMessage({ ...start, wait: true })) as { id?: string | null; error?: string; cancelled?: string } | undefined;
        if (!res?.id) { say(res?.error ?? (res?.cancelled ? 'The capture was stopped.' : 'Nothing was captured.')); return; }
      } else {
        await chrome.runtime.sendMessage(start);
      }
    }
    window.close();
  } catch (err) {
    say(`Could not start the capture. ${String((err as Error)?.message ?? err)}`);
  }
}

async function build(): Promise<void> {
  void applyTheme();
  delay.addEventListener('change', () => void chrome.storage.local.set({ delay: Number(delay.value) }));
  const page = chrome.tabs.query({ active: true, currentWindow: true }).then(async ([t]) => { tab = t; reach = await reachOf(t); });
  const [keys, stored] = await Promise.all([shortcuts(), chrome.storage.local.get('delay'), page.catch(() => {})]);
  if (stored.delay) delay.value = String(stored.delay);
  if (reach !== 'open') {
    const note = document.getElementById('note')!;
    note.textContent = menuNote(tab?.url, reach, refusal);
    note.hidden = false;
  }
  for (const item of MODE_ITEMS) {
    const mode = modeKey(item);
    if (!AVAILABLE.has(mode)) continue;
    // Capturing all tabs does not depend on the page in front.
    const works = mode === 'alltabs' || worksOn(reach, mode);
    const btn = h('button', { class: 'mode', title: works ? 'Alt+click to capture after a 3 second delay' : 'This cannot be done on this page' });
    btn.disabled = !works;
    btn.innerHTML = `<svg viewBox="0 0 20 20">${MODE_ICONS[mode]}</svg>`;
    btn.append(h('b', {}, item.label), h('kbd', {}, item.opts ? '' : keys[item.mode] ?? ''));
    btn.addEventListener('click', (e) => void choose(item, e));
    host.append(btn);
  }
  const more = document.getElementById('more')!;
  for (const item of MORE_ITEMS) {
    const btn = h('button', { class: 'more', title: item.title });
    btn.innerHTML = `<svg viewBox="0 0 20 20">${item.icon}</svg>`;
    btn.append(h('b', {}, item.label));
    btn.addEventListener('click', async () => {
      await chrome.tabs.create({ url: chrome.runtime.getURL(item.page) });
      window.close();
    });
    more.append(btn);
  }
}
void build();
