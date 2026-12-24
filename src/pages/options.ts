// Settings page. Every control writes straight to the settings store, which stays on this device.
import { clearAll, listCaptures } from '../shared/db';
import { buildFilename } from '../shared/filename';
import { chooseFolder, forgetFolder, getFolder } from '../shared/folder';
import { DEFAULTS, getSettings, onSettingsChanged, sanitizeSettings, setSettings, type Settings } from '../shared/settings';
import { NARROWEST, STEPS } from '../shared/sharper';
import { applyTheme, formatBytes, h, toast } from '../shared/ui';

type Field = { key: keyof Settings; label: string; hint?: string; /** Shown only while this holds. */ when?: (s: Settings) => boolean } & (
  | { type: 'select'; options: [string | number, string][] }
  | { type: 'check' }
  | { type: 'number'; min: number; max: number; step?: number; unit?: string }
  | { type: 'range'; min: number; max: number; step?: number }
  | { type: 'text'; placeholder?: string }
);

const SHARPER_HINT = `PelaShot zooms the page in while it captures it, up to twice, and puts it back afterwards, so letters have more detail when you zoom into the picture or its PDF. The page is laid out as in a narrower window meanwhile: it comes out longer, sometimes arranged a little differently, and takes two to four times as long. For Full page, in a window at least ${Math.round(NARROWEST * STEPS[STEPS.length - 1]).toLocaleString('en-US')} px wide.`;

const SECTIONS: { title: string; fields: Field[] }[] = [
  {
    title: 'Capturing',
    fields: [
      { key: 'iconAction', label: 'Clicking the toolbar icon', type: 'select', options: [['popup', 'Shows the menu'], ['full', 'Captures the full page'], ['visible', 'Captures the visible area'], ['region', 'Starts a region capture'], ['element', 'Starts an element capture']] },
      { key: 'afterCapture', label: 'After a capture', type: 'select', options: [['editor', 'Open it in the editor'], ['save', 'Save it straight away']] },
      { key: 'hideFixed', label: 'Show pinned headers and bars only once', hint: 'Sticky headers, cookie bars and chat bubbles are hidden after the first screen so they do not repeat down the page.', type: 'check' },
      { key: 'footerAtBottom', label: 'Keep bottom-pinned bars at the bottom', hint: 'A bar pinned to the bottom of the window is drawn once, at the very end of the page.', type: 'check' },
      { key: 'hideScrollbars', label: 'Hide scrollbars in captures', type: 'check' },
      { key: 'sharper', label: 'Sharper full page captures', hint: SHARPER_HINT, type: 'check' },
      { key: 'captureText', label: 'Keep the page\'s words and links with each capture', hint: 'Needed for PDFs you can search, copy text from and click links in. Only what can be seen on the page is kept, and it stays in this browser with the capture.', type: 'check' },
      { key: 'settleDelay', label: 'Pause after each scroll step', hint: 'Raise this for pages that animate or load content as you scroll. Lower is faster.', type: 'number', min: 0, max: 5000, step: 50, unit: 'ms' },
      { key: 'maxCaptureSeconds', label: 'Longest time one capture may take', type: 'number', min: 5, max: 1800, step: 5, unit: 'seconds' },
    ],
  },
  {
    title: 'Endless pages',
    fields: [
      { key: 'infiniteMaxHeight', label: 'Stop an endless page at this height', type: 'number', min: 1000, max: 500000, step: 1000, unit: 'px' },
      { key: 'infiniteMaxSeconds', label: 'Stop loading an endless page after', type: 'number', min: 2, max: 600, step: 1, unit: 'seconds' },
    ],
  },
  {
    title: 'Several pages at once',
    fields: [
      { key: 'allTabsMode', label: 'Of each page, capture', hint: 'Used for "All tabs in this window" and for "Capture a list of pages".', type: 'select', options: [['full', 'The full page'], ['visible', 'The visible area']] },
      { key: 'allTabsOutput', label: 'Then save them as', hint: 'The captures are in History whichever you choose. Files go to the usual place without asking, even if "Ask where to save each time" is on.', type: 'select', options: [['files', 'Separate image files'], ['pdf', 'One PDF'], ['history', 'Nothing: keep them in History only']] },
      { key: 'batchDelay', label: 'Give each page of a list this long after it loads', hint: 'Raise this for pages that go on loading or animating after they open.', type: 'number', min: 0, max: 60, step: 1, unit: 'seconds' },
    ],
  },
  {
    title: 'Saving',
    fields: [
      { key: 'format', label: 'Image format', type: 'select', options: [['png', 'PNG (sharpest)'], ['jpeg', 'JPEG (smaller)'], ['webp', 'WebP (smallest)']] },
      { key: 'quality', label: 'JPEG and WebP quality', type: 'range', min: 10, max: 100, step: 5 },
      { key: 'filenameTemplate', label: 'File name', type: 'text', placeholder: DEFAULTS.filenameTemplate },
      { key: 'subfolder', label: 'Folder inside Downloads', hint: 'Leave empty to save directly in Downloads.', type: 'text', placeholder: 'PelaShot' },
      { key: 'saveAs', label: 'Ask where to save each time', type: 'check' },
    ],
  },
  {
    title: 'PDF',
    fields: [
      { key: 'pdfPaper', label: 'Page size', type: 'select', options: [['long', 'One long page'], ['a4', 'A4'], ['a3', 'A3'], ['letter', 'Letter'], ['legal', 'Legal'], ['custom', 'Custom size']] },
      { key: 'pdfLandscape', label: 'Landscape (pages on their side)', type: 'check', when: (s) => s.pdfPaper !== 'long' && s.pdfPaper !== 'custom' },
      { key: 'pdfCustomW', label: 'Page width', type: 'number', min: 30, max: 5080, step: 1, unit: 'mm', when: (s) => s.pdfPaper === 'custom' },
      { key: 'pdfCustomH', label: 'Page height', type: 'number', min: 30, max: 5080, step: 1, unit: 'mm', when: (s) => s.pdfPaper === 'custom' },
      { key: 'pdfMargin', label: 'Margin', type: 'number', min: 0, max: 50, step: 1, unit: 'mm', when: (s) => s.pdfPaper !== 'long' },
      { key: 'pdfHeader', label: 'Header and footer with title, URL, date and page number', type: 'check' },
      { key: 'pdfText', label: 'Searchable text and links', hint: 'The words and links of the page go into the PDF on top of the picture, so you can search it, select and copy text, and click links. Text you blurred, blacked out or cropped away is left out.', type: 'check' },
    ],
  },
  {
    title: 'History and appearance',
    fields: [
      { key: 'retentionDays', label: 'Keep captures in history for', type: 'select', options: [[7, '7 days'], [30, '30 days'], [90, '90 days'], [0, 'Forever']] },
      { key: 'theme', label: 'Theme', type: 'select', options: [['light', 'Light'], ['dark', 'Dark'], ['system', 'Match the system']] },
    ],
  },
];

const main = document.getElementById('main')!;
const refreshers: ((s: Settings) => void)[] = [];
let extra: Record<string, HTMLElement> = {};

function control(f: Field, s: Settings): HTMLElement {
  const save = (v: unknown) => void setSettings({ [f.key]: v } as Partial<Settings>);
  if (f.type === 'select') {
    const numeric = typeof f.options[0][0] === 'number';
    const el = h('select', { id: `f-${f.key}` }, ...f.options.map(([v, label]) => h('option', { value: String(v) }, label))) as HTMLSelectElement;
    el.addEventListener('change', () => save(numeric ? Number(el.value) : el.value));
    refreshers.push((cur) => { el.value = String(cur[f.key]); });
    return el;
  }
  if (f.type === 'check') {
    const el = h('input', { type: 'checkbox', id: `f-${f.key}` }) as HTMLInputElement;
    el.addEventListener('change', () => save(el.checked));
    refreshers.push((cur) => { el.checked = !!cur[f.key]; });
    return el;
  }
  if (f.type === 'range') {
    const el = h('input', { type: 'range', id: `f-${f.key}`, min: f.min, max: f.max, step: f.step ?? 1 }) as HTMLInputElement;
    const out = h('span', { class: 'unit' });
    el.addEventListener('input', () => { out.textContent = el.value; });
    el.addEventListener('change', () => save(Number(el.value)));
    refreshers.push((cur) => { el.value = String(cur[f.key]); out.textContent = el.value; });
    return h('div', { class: 'ctl', style: 'width:100%' }, el, out);
  }
  if (f.type === 'number') {
    const el = h('input', { type: 'number', id: `f-${f.key}`, min: f.min, max: f.max, step: f.step ?? 1 }) as HTMLInputElement;
    el.addEventListener('change', () => { const v = Math.min(f.max, Math.max(f.min, Number(el.value) || 0)); el.value = String(v); save(v); });
    refreshers.push((cur) => { el.value = String(cur[f.key]); });
    return h('div', { class: 'ctl' }, el, h('span', { class: 'unit' }, f.unit ?? ''));
  }
  const el = h('input', { type: 'text', id: `f-${f.key}`, placeholder: f.placeholder ?? '', spellcheck: false }) as HTMLInputElement;
  el.addEventListener('change', () => save(el.value.trim()));
  el.addEventListener('input', () => { if (f.key === 'filenameTemplate') preview(el.value); });
  refreshers.push((cur) => { if (document.activeElement !== el) el.value = String(cur[f.key]); });
  void s;
  return el;
}

function preview(template: string): void {
  const name = buildFilename(template, { title: 'Quarterly report', url: 'https://www.example.com/reports/q3', mode: 'full', date: new Date(), n: 12 });
  extra.preview.textContent = `Example: ${name}.png`;
}

function row(label: string, ctl: HTMLElement, hint?: string | HTMLElement): HTMLElement {
  const r = h('div', { class: 'row' }, h('label', {}, label), h('div', { class: 'ctl' }, ctl));
  if (hint) r.append(typeof hint === 'string' ? h('div', { class: 'hint' }, hint) : hint);
  return r;
}

async function folderRow(): Promise<void> {
  const s = await getSettings();
  const dir = s.useFolder ? await getFolder() : undefined;
  extra.folder.textContent = dir
    ? `Captures are saved to the folder "${dir.name}". If the browser ever needs your permission again, it asks once the next time you save from the editor; until then files go to Downloads.`
    : 'Captures are saved to Downloads. Pick a folder to save anywhere else, including a cloud-synced folder such as OneDrive or Google Drive.';
  extra.clearFolder.hidden = !dir;
}

async function storageRow(): Promise<void> {
  const all = await listCaptures();
  const est = await navigator.storage.estimate().catch(() => null);
  const used = Math.max(all.reduce((n, c) => n + c.bytes, 0), est?.usage ?? 0);
  extra.storage.textContent = all.length ? `${all.length} capture${all.length === 1 ? '' : 's'} in history, using ${formatBytes(used)}.` : 'History is empty.';
  (extra.clearAll as HTMLButtonElement).disabled = all.length === 0;
}

async function keysRow(): Promise<void> {
  const cmds = (await chrome.commands.getAll()).filter((c) => c.name && !c.name.startsWith('_'));
  extra.keys.replaceChildren(...cmds.flatMap((c) => [h('span', {}, c.description ?? c.name ?? ''), c.shortcut ? h('kbd', {}, c.shortcut) : h('span', { class: 'muted' }, 'Not set')]));
}

async function build(): Promise<void> {
  await applyTheme();
  const s = await getSettings();
  for (const sec of SECTIONS) {
    const card = h('section', { class: 'card' }, h('h2', {}, sec.title));
    for (const f of sec.fields) {
      let hint: string | HTMLElement | undefined = f.hint;
      if (f.key === 'filenameTemplate') {
        extra.preview = h('span', {});
        hint = h('div', { class: 'hint' }, 'Tokens: ', ...['{title}', '{domain}', '{url}', '{date}', '{time}', '{mode}', '{n}'].flatMap((t) => [h('code', {}, t), ' ']), h('br'), extra.preview);
      }
      const line = row(f.label, control(f, s), hint);
      if (f.when) { const when = f.when; refreshers.push((cur) => { line.hidden = !when(cur); }); }
      card.append(line);
    }
    if (sec.title === 'Saving') {
      extra.folder = h('div', { class: 'hint', id: 'folderInfo' });
      extra.clearFolder = h('button', { onclick: async () => { await setSettings({ useFolder: false }); await forgetFolder(); await folderRow(); } }, 'Use Downloads');
      const pick = h('button', { id: 'pickFolder', onclick: async () => {
        try { const name = await chooseFolder(); if (name) { await setSettings({ useFolder: true }); toast(`Captures will be saved to "${name}"`); } } catch (e) { toast(String((e as Error).message ?? e), 5000); }
        await folderRow();
      } }, 'Choose a folder…');
      card.append(row('Save to any folder', h('div', { class: 'ctl' }, pick, extra.clearFolder), extra.folder));
    }
    if (sec.title === 'History and appearance') {
      extra.storage = h('div', { class: 'hint', id: 'storageInfo' });
      extra.clearAll = h('button', { class: 'danger', id: 'clearAll', onclick: async () => {
        if (!confirm('Delete every capture in history? Files you already saved are not affected. This cannot be undone.')) return;
        await clearAll(); await storageRow(); toast('History cleared');
      } }, 'Clear all history');
      card.append(row('Storage', h('div', { class: 'ctl' }, h('a', { href: 'history.html' }, 'Open history'), extra.clearAll), extra.storage));
    }
    main.append(card);
  }

  extra.keys = h('div', { id: 'keys' });
  main.append(h('section', { class: 'card' }, h('h2', {}, 'Keyboard shortcuts'), extra.keys,
    row('Change shortcuts', h('button', { onclick: () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }) }, 'Open the browser shortcut page'), 'The browser owns these keys. If one shows "Not set", another program or the browser itself already uses it; pick a different one on the shortcut page.')));

  const file = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, id: 'importFile' }) as HTMLInputElement;
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not a settings file');
      await setSettings(sanitizeSettings(data.settings ?? data));
      toast('Settings imported');
    } catch { toast('That file is not a PelaShot settings file', 5000); }
    file.value = '';
  });
  const exportBtn = h('button', { id: 'exportSettings', onclick: async () => {
    const blob = new Blob([JSON.stringify({ app: 'PelaShot', version: chrome.runtime.getManifest().version, settings: await getSettings() }, null, 2)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: 'pelashot-settings.json' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } }, 'Export to a file');
  const reset = h('button', { class: 'danger', onclick: async () => { if (confirm('Put every setting back to its default?')) { await setSettings(DEFAULTS); toast('Settings reset'); } } }, 'Reset to defaults');
  main.append(h('section', { class: 'card' }, h('h2', {}, 'Back up settings'),
    row('Copy your settings to another computer', h('div', { class: 'ctl' }, exportBtn, h('button', { onclick: () => file.click() }, 'Import from a file'), file)),
    row('Start over', reset)));

  main.append(h('section', { class: 'card' }, h('h2', {}, 'Privacy'),
    h('p', {}, 'PelaShot works entirely inside your browser. It has no server, no account, no analytics and no ads, and it never sends a capture, a setting or anything else over the network. Captures and settings stay in this browser profile until you delete them.'),
    h('p', { class: 'muted' }, `Version ${chrome.runtime.getManifest().version} · `, h('a', { href: 'welcome.html' }, 'How PelaShot works'), ' · ', h('a', { href: 'licenses.txt', target: '_blank' }, 'Open source licences'))));

  const refresh = async () => {
    const cur = await getSettings();
    for (const fn of refreshers) fn(cur);
    preview(cur.filenameTemplate);
    await folderRow();
  };
  await refresh();
  await storageRow();
  await keysRow();
  onSettingsChanged(() => void refresh());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { void storageRow(); void keysRow(); } });
}
void build();
