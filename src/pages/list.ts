// Capturing a list of pages: paste the addresses, press the button, and each page is opened,
// captured and closed in turn by the service worker. This page shows how it is going.
import { getSettings, onSettingsChanged, setSettings, type Settings } from '../shared/settings';
import type { Batch, BatchItem } from '../shared/types';
import { applyTheme, h } from '../shared/ui';
import { MAX_LIST, parseUrls } from '../shared/urls';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const box = $<HTMLTextAreaElement>('urls'), go = $<HTMLButtonElement>('go');
const mode = $<HTMLSelectElement>('mode'), output = $<HTMLSelectElement>('output'), delay = $<HTMLSelectElement>('delay');
const ALL_SITES = { origins: ['<all_urls>'] };
const STATES: Record<BatchItem['state'], string> = { waiting: 'Waiting', loading: 'Opening…', capturing: 'Capturing…', done: 'Captured', failed: 'Not captured' };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

let running = false;

function say(text: string, problem = false): void {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('problem', problem);
}

/** Says what the button would do with the list as it stands. */
function count(): void {
  const list = parseUrls(box.value);
  const parts: string[] = [];
  if (list.urls.length) parts.push(`${plural(list.urls.length, 'page')} to capture.`);
  else if (box.value.trim()) parts.push('There is no web address on the list yet.');
  if (list.skipped.length) parts.push(`${plural(list.skipped.length, 'line has', 'lines have')} no web address and will be left out.`);
  if (list.repeats) parts.push(`${plural(list.repeats, 'address is', 'addresses are')} on the list more than once and will be captured once.`);
  if (list.over) parts.push(`A list can have ${MAX_LIST} pages: the last ${list.over} will be left out.`);
  $('count').textContent = parts.join(' ');
  go.textContent = list.urls.length ? `Capture ${plural(list.urls.length, 'page')}` : 'Capture';
  go.disabled = running || !list.urls.length;
}

function row(item: BatchItem, i: number): HTMLElement {
  const state = h('span', { class: 'state' }, STATES[item.state]);
  if (item.state === 'done' && item.id) state.append(' · ', h('a', { href: `editor.html?id=${item.id}`, target: '_blank' }, 'Open'));
  const el = h('div', { class: `res ${item.state}` }, h('span', { class: 'n' }, String(i + 1)), h('span', { class: 'url' }, item.url), state);
  if (item.note) el.append(h('div', { class: 'note' }, item.note));
  return el;
}

/** Shows a list that is being captured, or how the last one went. */
function show(batch: Batch | undefined): void {
  running = !!batch?.running;
  for (const el of [box, mode, output, delay]) el.disabled = running;
  $('done').hidden = !batch;
  if (!batch) { count(); return; }
  $('results').replaceChildren(...batch.items.map(row));
  const made = batch.items.filter((i) => i.state === 'done').length;
  const failed = batch.items.filter((i) => i.state === 'failed').length;
  const total = batch.items.length;
  if (batch.running) {
    const at = batch.items.findIndex((i) => i.state === 'loading' || i.state === 'capturing');
    $('doneTitle').textContent = 'How it is going';
    say(`Capturing page ${Math.max(1, at + 1)} of ${total}…`);
  } else {
    $('doneTitle').textContent = 'How it went';
    const parts = [made === total ? `Captured ${total === 1 ? 'the page' : `all ${total} pages`}.` : `Captured ${made} of ${plural(total, 'page')}.`];
    if (batch.stopped) parts.push(batch.stopped);
    if (batch.saved) parts.push(batch.saved);
    else if (made) parts.push(made === 1 ? 'It is in History.' : 'They are in History.');
    say(parts.join(' '), failed > 0 || !!batch.stopped);
  }
  count();
}

async function start(): Promise<void> {
  const { urls } = parseUrls(box.value);
  if (!urls.length || running) return;
  // Asking has to be the first thing the click does, or the browser will not show the question.
  const ok = await chrome.permissions.request(ALL_SITES).catch(() => false);
  if (!ok) { say('PelaShot may not open and read the pages on your list, so nothing was captured.', true); return; }
  $('access').hidden = true;
  say('Starting…');
  try {
    const res = (await chrome.runtime.sendMessage({ ns: 'pelashot', type: 'urls', urls })) as { error?: string } | undefined;
    if (res?.error) say(res.error, true);
  } catch (e) {
    say(`Could not start. ${String((e as Error)?.message ?? e)}`, true);
  }
}

function applySettings(s: Settings): void {
  mode.value = s.allTabsMode;
  output.value = s.allTabsOutput;
  // A wait set in Settings that is not one of the choices here gets a choice of its own.
  if (![...delay.options].some((o) => Number(o.value) === s.batchDelay)) delay.append(h('option', { value: String(s.batchDelay) }, plural(s.batchDelay, 'second')));
  delay.value = String(s.batchDelay);
}

async function init(): Promise<void> {
  void applyTheme();
  const [saved, session, s, allowed] = await Promise.all([
    chrome.storage.local.get('urlList'), chrome.storage.session.get('batch'), getSettings(), chrome.permissions.contains(ALL_SITES).catch(() => false),
  ]);
  if (typeof saved.urlList === 'string') box.value = saved.urlList;
  applySettings(s);
  $('access').hidden = allowed;
  show(session.batch as Batch | undefined);

  // The list is kept in this browser, so a list that is captured again and again need not be pasted again.
  let timer = 0;
  box.addEventListener('input', () => {
    count();
    clearTimeout(timer);
    timer = window.setTimeout(() => void chrome.storage.local.set({ urlList: box.value }), 300);
  });
  mode.addEventListener('change', () => void setSettings({ allTabsMode: mode.value as Settings['allTabsMode'] }));
  output.addEventListener('change', () => void setSettings({ allTabsOutput: output.value as Settings['allTabsOutput'] }));
  delay.addEventListener('change', () => void setSettings({ batchDelay: Number(delay.value) }));
  onSettingsChanged(() => void getSettings().then(applySettings));
  go.addEventListener('click', () => void start());
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.batch) show(changes.batch.newValue as Batch | undefined);
  });
}
void init();
