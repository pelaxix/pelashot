import { FOLLOW_DONE_HINT, FOLLOW_ENDING, FOLLOW_INTRO, FOLLOW_LIVE_TITLE, FOLLOW_NO_START, FOLLOW_PANEL_NOTE, FOLLOW_STARTING, FOLLOW_STEPS, followStatus } from '../shared/followwords';
import { MODE_ICONS, MODE_ITEMS, MORE_ITEMS, modeKey, type ModeItem } from '../shared/modes';
import { detailsPage, fileHint, isRefusal, menuNote, worksOn, type Reach } from '../shared/protected';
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
/** Whether PelaShot may open files on the computer: a switch on its page among the browser's extensions. */
let files = true;

/**
 * Whether the browser gives pictures of a page that takes no script. Its words on refusing the
 * script do not tell: they are the same for a page it shows to extensions and for a file it keeps
 * from them. So one small picture is asked for and thrown away.
 */
async function pictured(t: chrome.tabs.Tab): Promise<boolean> {
  try {
    await chrome.tabs.captureVisibleTab(t.windowId, { format: 'jpeg', quality: 1 });
    return true;
  } catch (err) {
    // Anything but a plain refusal (a tab that is being dragged, say) is no verdict on the page.
    return !isRefusal(String((err as Error)?.message ?? err));
  }
}

/**
 * Finds out how far PelaShot reaches into the page, without leaving anything in it: no script is
 * allowed on the browser's own pages, the PDF viewer keeps its document out of reach, and of a
 * few pages not even a picture may be taken.
 */
async function reachOf(t: chrome.tabs.Tab | undefined): Promise<Reach> {
  if (!t?.id) return 'open';
  const asked = chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => document.contentType, injectImmediately: true }).then(
    (res): Reach => (res?.[0]?.result === 'application/pdf' ? 'pdf' : 'open'),
    async (err): Promise<Reach> => {
      const said = String((err as Error)?.message ?? err);
      // A tab that went away while we asked says nothing about the page.
      if (/no tab|was removed|was closed|no longer exists/i.test(said)) return 'open';
      refusal = said;
      if (await pictured(t)) return 'closed';
      files = await chrome.extension.isAllowedFileSchemeAccess().catch(() => true);
      return 'none';
    },
  );
  // A page too busy to answer at once is taken for an ordinary one. The capture itself still finds out.
  return Promise.race([asked, new Promise<Reach>((r) => setTimeout(() => r('open'), 500))]);
}

const el = (id: string) => document.getElementById(id)!;

/**
 * "Follow my scrolling" is the one way to capture that asks something of its user while it runs,
 * so the menu says what, and starts only once they have read it. After that it stays open as a
 * small panel with the count and the button that ends it: a menu is no part of the page, so it
 * is in none of the pictures.
 */
function explain(wait: number): void {
  el('menu').hidden = true;
  el('follow').hidden = false;
  el('follow-title').textContent = 'Follow my scrolling';
  el('follow-intro').textContent = FOLLOW_INTRO;
  el('follow-steps').replaceChildren(...FOLLOW_STEPS.map((step) => h('li', {}, step)));
  el('follow-note').textContent = FOLLOW_PANEL_NOTE;
  for (const id of ['follow-how', 'follow-start', 'follow-back']) el(id).hidden = false;
  for (const id of ['follow-status', 'follow-hint', 'follow-done']) el(id).hidden = true;
  const start = el('follow-start') as HTMLButtonElement;
  start.disabled = false;
  start.onclick = async () => {
    start.disabled = true;
    const began = Date.now();
    try {
      await chrome.runtime.sendMessage({ ns: 'pelashot', type: 'start', tabId: tab?.id, mode: 'follow', opts: { delay: wait } });
      watch(began);
    } catch (err) {
      start.disabled = false;
      const status = el('follow-status');
      status.hidden = false;
      status.className = 'lost';
      status.textContent = `Could not start. ${String((err as Error)?.message ?? err)}`;
    }
  };
  el('follow-back').onclick = () => {
    el('follow').hidden = true;
    el('menu').hidden = false;
  };
  start.focus();
}

interface Following { state: 'none' | 'starting' | 'on' | 'ending'; kept?: number; tracking?: boolean; gaps?: number; error?: string; cancelled?: string; at?: number }

/** The panel while PelaShot follows: how it is going, and the button that says that is all. `began` is when Start was pressed. */
function watch(began: number): void {
  el('follow-title').textContent = FOLLOW_LIVE_TITLE;
  for (const id of ['follow-how', 'follow-start', 'follow-back']) el(id).hidden = true;
  const status = el('follow-status'), hint = el('follow-hint'), done = el('follow-done') as HTMLButtonElement;
  status.hidden = hint.hidden = done.hidden = false;
  status.className = '';
  status.textContent = FOLLOW_STARTING;
  hint.textContent = FOLLOW_DONE_HINT;
  done.disabled = false;
  let starting = false, on = false, asked = false;
  done.onclick = () => {
    asked = true;
    done.disabled = true;
    status.className = '';
    status.textContent = FOLLOW_ENDING;
    void chrome.runtime.sendMessage({ ns: 'pelashot', type: 'done' }).catch(() => {});
  };
  const failed = (why: string) => {
    status.className = 'lost';
    status.textContent = why;
    hint.hidden = done.hidden = true;
    el('follow-back').hidden = false;
  };
  const look = async () => {
    const s = (await chrome.runtime.sendMessage({ ns: 'pelashot', type: 'following' }).catch(() => null)) as Following | null;
    if (s?.state === 'starting') starting = true;
    else if (s?.state === 'on') {
      on = true;
      if (!asked) { status.className = !(s.tracking ?? true) ? 'lost' : s.gaps ? 'gap' : ''; status.textContent = followStatus(s.kept ?? 0, s.tracking ?? true, s.gaps ?? 0); }
    } else if (s?.state === 'ending') {
      on = true;
      done.disabled = true;
      status.className = '';
      status.textContent = FOLLOW_ENDING;
    } else if (s?.state === 'none') {
      // It has come to its end: the picture opens, or is saved, without this panel.
      if (on || asked) { window.close(); return; }
      // It never began. What the last capture ended with is this one's end if it is from after Start was pressed.
      if (starting || (s.at !== undefined && s.at >= began)) { if (s.error) failed(s.error); else window.close(); return; }
      if (Date.now() - began > 4000) { failed(FOLLOW_NO_START); return; }
    }
    setTimeout(() => void look(), 300);
  };
  void look();
}

async function choose(item: ModeItem, e: MouseEvent): Promise<void> {
  // Holding Alt gives a quick delayed capture, for menus and hover states.
  const wait = Number(delay.value) || (e.altKey ? 3 : 0);
  if (item.mode === 'follow') { explain(wait); return; }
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
    if (reach === 'none' && !files) {
      // The one page of this kind that can be opened up: the note leads to the switch for it,
      // on one of the browser's own pages, which a plain link may not open.
      const [before, words, after] = fileHint(tab?.url);
      const link = h('a', { href: '#', id: 'files' }, words);
      link.addEventListener('click', async (e) => {
        e.preventDefault();
        await chrome.tabs.create({ url: detailsPage(chrome.runtime.id) });
        window.close();
      });
      note.replaceChildren(before, link, after);
    } else {
      note.textContent = menuNote(tab?.url, reach, refusal, files);
    }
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
