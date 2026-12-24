// History: every capture with a thumbnail, searchable, re-openable in the editor.
import { clearAll, deleteCapture, listCaptures } from '../shared/db';
import { applyRetention } from '../shared/retention';
import { getSettings } from '../shared/settings';
import type { CaptureRecord } from '../shared/types';
import { applyTheme, formatBytes, h, toast } from '../shared/ui';
import { setupImport } from './open-image';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const MODES: Record<string, string> = { full: 'Full page', visible: 'Visible area', region: 'Region', element: 'Element', scrollarea: 'Scroll area', follow: 'Followed scrolling', infinite: 'Endless page', image: 'Opened image' };
let all: CaptureRecord[] = [];
const selected = new Set<string>();
const urls = new Map<string, string>();

function matches(c: CaptureRecord): boolean {
  const q = $<HTMLInputElement>('q').value.trim().toLowerCase();
  if (q && !`${c.title} ${c.domain} ${c.url}`.toLowerCase().includes(q)) return false;
  const from = $<HTMLInputElement>('from').value, to = $<HTMLInputElement>('to').value;
  if (from && c.createdAt < new Date(`${from}T00:00:00`).getTime()) return false;
  if (to && c.createdAt > new Date(`${to}T23:59:59.999`).getTime()) return false;
  return true;
}

function thumbUrl(c: CaptureRecord): string {
  let u = urls.get(c.id);
  if (!u && c.thumb) { u = URL.createObjectURL(c.thumb); urls.set(c.id, u); }
  return u ?? '';
}

function render(): void {
  const shown = all.filter(matches);
  const grid = $('grid');
  grid.replaceChildren(...shown.map((c) => {
    const box = h('input', { type: 'checkbox', checked: selected.has(c.id), title: 'Select', onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) selected.add(c.id); else selected.delete(c.id); sync(); } });
    const open = () => { location.href = `editor.html?id=${c.id}`; };
    const el = h('div', { class: `card item${selected.has(c.id) ? ' sel' : ''}`, 'data-id': c.id },
      h('div', { class: 'thumb', style: `background-image:url("${thumbUrl(c)}")`, title: 'Open in the editor', onclick: open }),
      box,
      h('div', { class: 'body' },
        h('div', { class: 'title', title: c.title }, c.title || c.domain || 'Untitled'),
        h('div', { class: 'meta', title: c.url }, c.domain),
        h('div', { class: 'meta' }, `${new Date(c.createdAt).toLocaleString()} · ${MODES[c.mode] ?? c.mode}`),
        h('div', { class: 'meta' }, `${c.width} × ${c.height} px · ${formatBytes(c.bytes)}${c.edits ? ' · edited' : ''}`),
      ),
      h('div', { class: 'acts' }, h('button', { onclick: open }, 'Open'), h('button', { class: 'danger', onclick: () => void remove([c.id]) }, 'Delete')),
    );
    return el;
  }));
  const empty = $('empty');
  empty.hidden = shown.length > 0;
  empty.textContent = all.length ? 'Nothing matches that search.' : 'No captures yet. Click the PelaShot icon on any page to take one, or open an image you already have.';
  sync();
  void usage();
}

function sync(): void {
  const shown = all.filter(matches);
  for (const el of document.querySelectorAll<HTMLElement>('.item')) el.classList.toggle('sel', selected.has(el.dataset.id!));
  const picked = shown.filter((c) => selected.has(c.id)).length;
  $<HTMLButtonElement>('del').disabled = picked === 0;
  $('del').textContent = picked ? `Delete selected (${picked})` : 'Delete selected';
  const allBox = $<HTMLInputElement>('all');
  allBox.checked = shown.length > 0 && picked === shown.length;
  allBox.indeterminate = picked > 0 && picked < shown.length;
  $<HTMLButtonElement>('clear').disabled = all.length === 0;
}

async function usage(): Promise<void> {
  const images = all.reduce((n, c) => n + c.bytes, 0);
  const est = await navigator.storage.estimate().catch(() => null);
  const total = Math.max(images, est?.usage ?? 0);
  $('usage').textContent = all.length ? `${all.length} capture${all.length === 1 ? '' : 's'} · ${formatBytes(total)} used` : '';
}

async function remove(ids: string[]): Promise<void> {
  for (const id of ids) { await deleteCapture(id); selected.delete(id); const u = urls.get(id); if (u) { URL.revokeObjectURL(u); urls.delete(id); } }
  all = all.filter((c) => !ids.includes(c.id));
  render();
}

async function load(): Promise<void> {
  await applyRetention((await getSettings()).retentionDays);
  all = await listCaptures();
  render();
}

void applyTheme();
for (const id of ['q', 'from', 'to']) $(id).addEventListener('input', render);
$('all').addEventListener('change', (e) => {
  const on = (e.target as HTMLInputElement).checked;
  for (const c of all.filter(matches)) { if (on) selected.add(c.id); else selected.delete(c.id); }
  render();
});
$('del').addEventListener('click', () => {
  const ids = all.filter(matches).filter((c) => selected.has(c.id)).map((c) => c.id);
  if (ids.length && confirm(`Delete ${ids.length} capture${ids.length === 1 ? '' : 's'}? This cannot be undone.`)) void remove(ids);
});
$('clear').addEventListener('click', async () => {
  if (!confirm(`Delete all ${all.length} captures from history? Files you already saved are not affected. This cannot be undone.`)) return;
  await clearAll();
  selected.clear();
  all = [];
  render();
});
// A picture pasted or dropped here opens in the editor; several at once just join the list.
setupImport({
  show(made) {
    if (made.length === 1) { location.href = `editor.html?id=${made[0].id}`; return; }
    toast(`Opened ${made.length} pictures`);
    void load();
  },
});
// Pick up captures made while this page is open.
document.addEventListener('visibilitychange', () => { if (!document.hidden) void load(); });
void load();
