// The editor: shows a capture, lets you annotate, crop and resize it, and exports the result.
// The original image is never changed; edits are stored beside it and applied on export.
import { getCapture, updateCapture } from '../shared/db';
import { exportImages, formatFor, outputSize, TileStore, type ImageFormat } from '../shared/export';
import { bounds, drawItem, drawScene, emptyEdits, textLayout, type Edits, type Item, type ToolType } from '../shared/render';
import { CROP_HINT } from '../shared/protected';
import { extensionOf } from '../shared/save';
import { getSettings } from '../shared/settings';
import type { CaptureRecord, Rect } from '../shared/types';
import { applyTheme, h, toast } from '../shared/ui';
import { setupExtras } from './editor-extras';
import { setupImport } from './open-image';

type Tool = 'select' | 'crop' | ToolType;
interface Style { color: string; width: number; size: number; opacity: number; box: boolean }

const TOOLS: { id: Tool; label: string; key: string; icon: string }[] = [
  { id: 'select', label: 'Select and move', key: 'v', icon: '<path d="M5 3l11 6-5 1.5L9 16z"/>' },
  { id: 'crop', label: 'Crop', key: 'c', icon: '<path d="M6 2v12h12M2 6h12v12"/>' },
  { id: 'arrow', label: 'Arrow', key: 'a', icon: '<path d="M4 16 16 4M9 4h7v7"/>' },
  { id: 'line', label: 'Line', key: 'l', icon: '<path d="M4 16 16 4"/>' },
  { id: 'rect', label: 'Rectangle', key: 'r', icon: '<rect x="3" y="5" width="14" height="10" rx="1"/>' },
  { id: 'ellipse', label: 'Ellipse', key: 'e', icon: '<ellipse cx="10" cy="10" rx="7" ry="5"/>' },
  { id: 'pen', label: 'Pen', key: 'p', icon: '<path d="M3 17c3-1 3-5 6-6s2 4 5 2 2-7 3-9"/>' },
  { id: 'highlighter', label: 'Highlighter', key: 'h', icon: '<path d="M4 16h5l8-8-4-4-8 8zM3 18h14" /><path d="M11 6l4 4"/>' },
  { id: 'text', label: 'Text', key: 't', icon: '<path d="M4 5V4h12v1M10 4v12M8 16h4"/>' },
  { id: 'step', label: 'Numbered step', key: 'n', icon: '<circle cx="10" cy="10" r="7"/><path d="M9 8l1.5-1v6"/>' },
  { id: 'blur', label: 'Blur', key: 'b', icon: '<circle cx="10" cy="10" r="2.5"/><circle cx="10" cy="10" r="6.5" stroke-dasharray="1.5 2.5"/>' },
  { id: 'pixelate', label: 'Pixelate', key: 'x', icon: '<path d="M3 3h5v5H3zM12 3h5v5h-5zM7.5 7.5h5v5h-5zM3 12h5v5H3zM12 12h5v5h-5z"/>' },
  { id: 'blackout', label: 'Black-out box', key: 'k', icon: '<rect x="3" y="6" width="14" height="8" rx="1" fill="currentColor"/>' },
  { id: 'stamp', label: 'Emoji stamp', key: 's', icon: '<circle cx="10" cy="10" r="7"/><path d="M7 12c1.5 2 4.5 2 6 0M7.5 8v.5M12.5 8v.5"/>' },
];
const SWATCHES = ['#e11d48', '#f59e0b', '#facc15', '#16a34a', '#2563eb', '#452560', '#111111', '#ffffff'];
const EMOJI = ['✅', '❌', '⚠️', '❓', '❗', '👍', '👎', '👉', '👆', '⭐', '🔥', '🐞', '💡', '🔒', '📌', '🎯', '👀', '🚀', '💬', '⏰', '➕', '➖', '❤️', '😀'];
const DEFAULT_STYLE: Style = { color: '#e11d48', width: 4, size: 24, opacity: 100, box: true };
const TOOL_DEFAULTS: Partial<Record<Tool, Partial<Style>>> = {
  highlighter: { color: '#facc15', width: 10, opacity: 45 },
  blackout: { color: '#000000' },
  step: { size: 20 },
  stamp: { size: 28 },
};
const RECT_TOOLS = new Set<string>(['rect', 'ellipse', 'blur', 'pixelate', 'blackout']);
const PAD = 36;
const BRAND = '#452560', BRAND_YELLOW = '#f8df8d';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = $('stage'), canvas = $<HTMLCanvasElement>('view'), spacer = $('spacer');
const ctx = canvas.getContext('2d')!;

let rec: CaptureRecord;
/** False until the capture has been read from history. Nothing may touch `rec` before that. */
let loaded = false;
let store: TileStore;
let edits: Edits = emptyEdits();
let tool: Tool = 'select';
let selected: Item | null = null;
let zoom = 1;
let fitMode = true;
let styles: Partial<Record<Tool, Style>> = {};
let stampEmoji = EMOJI[0];
let cropDraft: Rect | null = null;
let undoStack: string[] = [];
let redoStack: string[] = [];
let lastSnap = '';
let nextId = 1;
let spaceDown = false;
let textEdit: { el: HTMLTextAreaElement; item: Item; isNew: boolean } | null = null;
let frame = 0;

const full = (): Rect => ({ x: 0, y: 0, w: rec.width, h: rec.height });
/** The part of the image on show: everything while cropping, otherwise the cropped area. */
const region = (): Rect => (tool === 'crop' ? full() : edits.crop ?? full());
const unit = () => rec.scale;
const styleOf = (t: Tool): Style => (styles[t] ??= { ...DEFAULT_STYLE, ...TOOL_DEFAULTS[t] });

// ---------- view ----------

function origin(): { x: number; y: number } {
  const r = region();
  const docW = r.w * zoom;
  const x = docW + 2 * PAD <= stage.clientWidth ? (stage.clientWidth - docW) / 2 : PAD - stage.scrollLeft;
  return { x, y: PAD - stage.scrollTop };
}

function toImage(e: { clientX: number; clientY: number }): { x: number; y: number } {
  const box = canvas.getBoundingClientRect();
  const o = origin(), r = region();
  return { x: (e.clientX - box.left - o.x) / zoom + r.x, y: (e.clientY - box.top - o.y) / zoom + r.y };
}

function toScreen(x: number, y: number): { x: number; y: number } {
  const o = origin(), r = region();
  return { x: (x - r.x) * zoom + o.x, y: (y - r.y) * zoom + o.y };
}

function layout(): void {
  if (!loaded) return;
  const r = region();
  if (fitMode) zoom = Math.min(1 / unit(), (stage.clientWidth - 2 * PAD) / r.w);
  zoom = Math.min(8, Math.max(0.02, zoom));
  spacer.style.width = `${r.w * zoom + 2 * PAD}px`;
  spacer.style.height = `${r.h * zoom + 2 * PAD}px`;
  $('zoomLabel').textContent = `${Math.round(zoom * unit() * 100)}%`;
  const out = outputSize(rec, edits);
  $('dims').textContent = `${out.w} × ${out.h} px${rec.tiles.length > 1 ? ` · ${rec.tiles.length} tiles` : ''}`;
  draw();
}

function setZoom(z: number, anchor?: { clientX: number; clientY: number }): void {
  if (!loaded) return;
  const box = canvas.getBoundingClientRect();
  const a = anchor ?? { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  const p = toImage(a);
  fitMode = false;
  zoom = z;
  layout();
  const r = region();
  stage.scrollLeft = (p.x - r.x) * zoom + PAD - (a.clientX - box.left);
  stage.scrollTop = (p.y - r.y) * zoom + PAD - (a.clientY - box.top);
  draw();
}

const fitZoom = (): number => Math.min(1 / unit(), (stage.clientWidth - 2 * PAD) / region().w);
const atFit = (): boolean => fitMode || Math.abs(zoom - fitZoom()) < 1e-6;
/** True when fitting the window and true size are the same thing, so there is nothing to switch. */
const fitIsFull = (): boolean => Math.abs(1 / unit() - fitZoom()) < 1e-6;

/** Switches between fitting the window and true size, keeping the given point where it is. */
function toggleFit(anchor?: { clientX: number; clientY: number }): void {
  if (!loaded) return;
  if (atFit()) {
    if (fitIsFull()) { fitMode = true; layout(); return; }
    setZoom(1 / unit(), anchor);
  } else {
    setZoom(fitZoom(), anchor);
    fitMode = true;
  }
}

function draw(): void {
  if (frame) return;
  frame = requestAnimationFrame(() => { frame = 0; paint(); });
}

function paint(): void {
  if (!loaded) return;
  const dpr = window.devicePixelRatio;
  const cw = stage.clientWidth, ch = stage.clientHeight;
  if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) { canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  const o = origin(), r = region();
  // Only the part of the image that is on screen gets drawn.
  const vis: Rect = { x: Math.max(r.x, r.x - o.x / zoom), y: Math.max(r.y, r.y - o.y / zoom), w: 0, h: 0 };
  vis.w = Math.min(r.x + r.w, r.x + (cw - o.x) / zoom) - vis.x;
  vis.h = Math.min(r.y + r.h, r.y + (ch - o.y) / zoom) - vis.y;
  if (vis.w > 0 && vis.h > 0) {
    // A frame and drop shadow, so the capture reads as a picture and not as the page itself.
    ctx.save();
    const look = getComputedStyle(document.documentElement);
    ctx.shadowColor = look.getPropertyValue('--frame-shadow').trim() || 'rgba(0,0,0,.4)'; ctx.shadowBlur = 26; ctx.shadowOffsetY = 8;
    ctx.fillStyle = '#fff';
    ctx.fillRect(o.x, o.y, r.w * zoom, r.h * zoom);
    ctx.restore();
    ctx.strokeStyle = look.getPropertyValue('--frame-line').trim() || 'rgba(0,0,0,.3)'; ctx.lineWidth = 1;
    ctx.strokeRect(o.x - 0.5, o.y - 0.5, r.w * zoom + 1, r.h * zoom + 1);
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.scale(zoom, zoom);
    ctx.translate(-r.x, -r.y);
    ctx.beginPath(); ctx.rect(r.x, r.y, r.w, r.h); ctx.clip();
    ctx.fillStyle = '#fff';
    ctx.fillRect(vis.x, vis.y, vis.w, vis.h);
    ctx.imageSmoothingQuality = 'high';
    ctx.imageSmoothingEnabled = zoom * dpr < 1.5;
    drawScene(ctx, store, edits.items.filter((it) => it !== textEdit?.item), unit(), vis);
    ctx.restore();
  }
  if (tool === 'crop') paintCrop(cw, ch);
  else if (selected) paintSelection(selected);
}

function paintSelection(it: Item): void {
  const b = bounds(it, unit());
  const a = toScreen(b.x, b.y);
  ctx.save();
  ctx.lineWidth = 1;
  if (it.type !== 'line' && it.type !== 'arrow') {
    // Purple with yellow dashes on top, so the outline shows on light and dark pictures alike.
    ctx.strokeStyle = BRAND;
    ctx.strokeRect(a.x - 3.5, a.y - 3.5, b.w * zoom + 7, b.h * zoom + 7);
    ctx.strokeStyle = BRAND_YELLOW;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(a.x - 3.5, a.y - 3.5, b.w * zoom + 7, b.h * zoom + 7);
    ctx.setLineDash([]);
  }
  for (const hd of handles(it)) {
    const p = toScreen(hd.x, hd.y);
    ctx.fillStyle = BRAND_YELLOW;
    ctx.fillRect(p.x - 4.5, p.y - 4.5, 9, 9);
    ctx.strokeStyle = BRAND;
    ctx.strokeRect(p.x - 4.5, p.y - 4.5, 9, 9);
  }
  ctx.restore();
}

function paintCrop(cw: number, ch: number): void {
  const c = cropDraft ?? edits.crop;
  if (!c) return;
  const a = toScreen(c.x, c.y);
  const w = c.w * zoom, hh = c.h * zoom;
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,.5)';
  ctx.beginPath(); ctx.rect(0, 0, cw, ch); ctx.rect(a.x, a.y, w, hh); ctx.fill('evenodd');
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.strokeRect(a.x + 0.5, a.y + 0.5, w, hh);
  for (const hd of rectHandles(c)) { const p = toScreen(hd.x, hd.y); ctx.fillStyle = BRAND_YELLOW; ctx.fillRect(p.x - 4.5, p.y - 4.5, 9, 9); ctx.strokeStyle = BRAND; ctx.strokeRect(p.x - 4.5, p.y - 4.5, 9, 9); }
  ctx.restore();
}

// ---------- geometry helpers ----------

interface Handle { x: number; y: number; id: string }
function rectHandles(r: Rect): Handle[] {
  const xs = [r.x, r.x + r.w / 2, r.x + r.w], ys = [r.y, r.y + r.h / 2, r.y + r.h];
  const out: Handle[] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (i !== 1 || j !== 1) out.push({ x: xs[i], y: ys[j], id: `${'wme'[i]}${'nms'[j]}` });
  return out;
}
function handles(it: Item): Handle[] {
  if (it.type === 'line' || it.type === 'arrow') return [{ x: it.x, y: it.y, id: 'p1' }, { x: it.x + it.w, y: it.y + it.h, id: 'p2' }];
  return RECT_TOOLS.has(it.type) ? rectHandles(it) : [];
}
function handleAt(list: Handle[], p: { x: number; y: number }): Handle | null {
  const tol = 8 / zoom;
  return list.find((hd) => Math.abs(hd.x - p.x) <= tol && Math.abs(hd.y - p.y) <= tol) ?? null;
}
function dragRect(r: Rect, id: string, p: { x: number; y: number }): void {
  let x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h;
  if (id[0] === 'w') x0 = p.x; else if (id[0] === 'e') x1 = p.x;
  if (id[1] === 'n') y0 = p.y; else if (id[1] === 's') y1 = p.y;
  r.x = Math.min(x0, x1); r.y = Math.min(y0, y1); r.w = Math.abs(x1 - x0); r.h = Math.abs(y1 - y0);
}
function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function hit(it: Item, p: { x: number; y: number }): boolean {
  const tol = Math.max(6 / zoom, it.width * unit() * 0.5 + 3 / zoom);
  if (it.type === 'line' || it.type === 'arrow') return segDist(p.x, p.y, it.x, it.y, it.x + it.w, it.y + it.h) <= tol;
  if (it.type === 'pen' || it.type === 'highlighter') {
    const pts = it.points ?? [];
    const t = it.type === 'highlighter' ? tol * 2.5 : tol;
    for (let i = 0; i + 3 < pts.length; i += 2) if (segDist(p.x, p.y, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]) <= t) return true;
    return pts.length === 2 && Math.hypot(p.x - pts[0], p.y - pts[1]) <= t;
  }
  const b = bounds(it, unit());
  const inside = p.x >= b.x - tol && p.x <= b.x + b.w + tol && p.y >= b.y - tol && p.y <= b.y + b.h + tol;
  if (!inside || (it.type !== 'rect' && it.type !== 'ellipse')) return inside;
  // Outlines are grabbed by their edge, so you can still reach things inside them.
  if (it.type === 'rect') return !(p.x > b.x + tol && p.x < b.x + b.w - tol && p.y > b.y + tol && p.y < b.y + b.h - tol);
  const rx = b.w / 2, ry = b.h / 2;
  const d = Math.hypot((p.x - b.x - rx) / Math.max(1, rx), (p.y - b.y - ry) / Math.max(1, ry));
  return Math.abs(d - 1) * Math.min(rx, ry) <= tol;
}
function moveItem(it: Item, dx: number, dy: number): void {
  it.x += dx; it.y += dy;
  if (it.points) for (let i = 0; i < it.points.length; i += 2) { it.points[i] += dx; it.points[i + 1] += dy; }
}
function clampRect(r: Rect): Rect {
  const x = Math.max(0, Math.round(r.x)), y = Math.max(0, Math.round(r.y));
  return { x, y, w: Math.min(rec.width, Math.round(r.x + r.w)) - x, h: Math.min(rec.height, Math.round(r.y + r.h)) - y };
}

// ---------- history (undo/redo) and saving edits ----------

const snap = () => JSON.stringify(edits);
let saveTimer = 0;
let unsaved = false;
/** Writes that have been started here and are not through yet. */
let writing = 0;
/** Writes the edits to history now, if there is anything new to write. */
async function saveNow(): Promise<void> {
  clearTimeout(saveTimer);
  if (!unsaved || !loaded) return;
  unsaved = false;
  const now = JSON.parse(snap());
  writing++;
  try {
    await updateCapture(rec.id, (c) => { c.edits = now; });
  } catch {
    unsaved = true;
  } finally {
    writing--;
  }
}
/** Edits are written a moment after each change, so a burst of changes is one write. */
function persist(): void {
  unsaved = true;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveNow(), 400);
}
// A page that is hidden or left before that moment writes at once, so the last change is not lost.
document.addEventListener('visibilitychange', () => { if (document.hidden) void saveNow(); });
window.addEventListener('pagehide', () => {
  // A tab that is being closed can be gone before its own write is through. The background
  // worker stays, so it is handed the edits as well and writes them if this page cannot.
  if (loaded && (unsaved || writing > 0)) {
    try {
      void chrome.runtime.sendMessage({ ns: 'pelashot', type: 'edits', id: rec.id, edits: JSON.parse(snap()) }).catch(() => {});
    } catch { /* the page's own write below is still tried */ }
  }
  void saveNow();
});
// A link that leaves this page in the same tab waits for the write.
document.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
  if (!a || a.target === '_blank' || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (textEdit) closeText(true);
  if (!unsaved) return;
  e.preventDefault();
  void saveNow().finally(() => { location.href = a.href; });
});
/** Call after every finished change. */
function commit(): void {
  const s = snap();
  if (s === lastSnap) return;
  undoStack.push(lastSnap);
  redoStack = [];
  lastSnap = s;
  persist();
  refreshButtons();
  extras.changed();
}
function restore(s: string): void {
  edits = JSON.parse(s);
  lastSnap = s;
  selected = null;
  cropDraft = null;
  persist();
  refreshButtons();
  extras.changed();
  layout();
}
function undo(): void { if (!undoStack.length) return; closeText(false); redoStack.push(snap()); restore(undoStack.pop()!); }
function redo(): void { if (!redoStack.length) return; closeText(false); undoStack.push(snap()); restore(redoStack.pop()!); }

// ---------- tools ----------

function setTool(t: Tool): void {
  closeText(true);
  if (tool === 'crop' && t !== 'crop') cropDraft = null;
  const wasCrop = tool === 'crop';
  tool = t;
  if (t !== 'select') selected = null;
  if (t === 'crop') cropDraft = edits.crop ? { ...edits.crop } : null;
  for (const b of document.querySelectorAll<HTMLElement>('.tool[data-tool]')) b.classList.toggle('on', b.dataset.tool === t);
  canvas.style.cursor = t === 'select' ? 'default' : t === 'text' ? 'text' : 'crosshair';
  syncStyleInputs();
  refreshButtons();
  if (wasCrop || t === 'crop') layout(); else draw();
}

function activeStyle(): Style {
  return selected ? { color: selected.color, width: selected.width, size: selected.size, opacity: selected.opacity, box: !!selected.box } : styleOf(tool);
}
function syncStyleInputs(): void {
  const s = activeStyle();
  $<HTMLInputElement>('color').value = s.color;
  for (const k of ['width', 'size', 'opacity'] as const) { $<HTMLInputElement>(k).value = String(s[k]); $(`${k}Out`).textContent = String(s[k]); }
  $<HTMLInputElement>('box').checked = s.box;
}
function applyStyle(patch: Partial<Style>, final: boolean): void {
  if (selected) { Object.assign(selected, patch); if (final) commit(); }
  const t = selected ? (selected.type as Tool) : tool;
  Object.assign(styleOf(t), patch);
  if (final) void chrome.storage.local.set({ toolStyles: styles });
  syncStyleInputs();
  draw();
}

function newItem(type: ToolType, p: { x: number; y: number }): Item {
  const s = styleOf(type);
  return { id: nextId++, type, color: s.color, width: s.width, size: s.size, opacity: s.opacity, x: p.x, y: p.y, w: 0, h: 0 };
}

function openText(item: Item, isNew: boolean): void {
  closeText(true);
  const el = document.createElement('textarea');
  el.id = 'textedit';
  el.value = item.text ?? '';
  el.spellcheck = false;
  document.body.appendChild(el);
  textEdit = { el, item, isNew };
  const fit = () => {
    item.text = el.value;
    const L = textLayout(ctx, item, unit());
    const box = canvas.getBoundingClientRect();
    const p = toScreen(item.x, item.y);
    el.style.left = `${box.left + p.x}px`;
    el.style.top = `${box.top + p.y}px`;
    el.style.fontSize = `${L.size * zoom}px`;
    el.style.padding = `${L.pad * zoom}px`;
    el.style.width = `${Math.max(L.w * zoom + 14, 40)}px`;
    el.style.height = `${L.h * zoom + 4}px`;
    el.style.color = item.box ? '#111' : item.color;
  };
  fit();
  el.addEventListener('input', fit);
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); closeText(true); }
  });
  el.addEventListener('blur', () => setTimeout(() => { if (textEdit?.el === el) closeText(true); }, 0));
  setTimeout(() => el.focus(), 0);
  draw();
}
function closeText(keep: boolean): void {
  const t = textEdit;
  if (!t) return;
  textEdit = null;
  t.item.text = t.el.value.replace(/\s+$/, '');
  t.el.remove();
  const empty = !keep || !t.item.text;
  if (empty) edits.items = edits.items.filter((it) => it !== t.item);
  else if (t.isNew) { selected = null; }
  textLayoutUpdate(t.item);
  commit();
  draw();
}
function textLayoutUpdate(it: Item): void { const L = textLayout(ctx, it, unit()); it.w = L.w; it.h = L.h; }

function inRegion(p: { x: number; y: number }): boolean {
  const r = region();
  return p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;
}
/** The pointer shown by the select tool: move over an annotation, a magnifier where a click would zoom. */
function hoverCursor(p: { x: number; y: number }): string {
  if (spaceDown) return 'grab';
  if ((selected && handleAt(handles(selected), p)) || edits.items.some((it) => hit(it, p))) return 'move';
  if (selected || !inRegion(p)) return 'default';
  return atFit() ? (fitIsFull() ? 'default' : 'zoom-in') : 'zoom-out';
}

interface Drag { move(p: { x: number; y: number }, e: PointerEvent): void; end(): void }
let drag: Drag | null = null;

function startDrag(e: PointerEvent): Drag | null {
  const p = toImage(e);
  if (e.button === 1 || spaceDown) {
    const start = { x: e.clientX, y: e.clientY, l: stage.scrollLeft, t: stage.scrollTop };
    return { move: (_p, ev) => { stage.scrollLeft = start.l - (ev.clientX - start.x); stage.scrollTop = start.t - (ev.clientY - start.y); }, end: () => {} };
  }
  if (e.button !== 0) return null;

  if (tool === 'crop') {
    const current = cropDraft;
    const hd = current ? handleAt(rectHandles(current), p) : null;
    if (current && hd) return { move: (q) => { dragRect(current, hd.id, q); draw(); }, end: () => { cropDraft = clampRect(current); refreshButtons(); draw(); } };
    if (current && p.x > current.x && p.x < current.x + current.w && p.y > current.y && p.y < current.y + current.h) {
      const off = { x: p.x - current.x, y: p.y - current.y };
      return { move: (q) => { current.x = Math.max(0, Math.min(rec.width - current.w, q.x - off.x)); current.y = Math.max(0, Math.min(rec.height - current.h, q.y - off.y)); draw(); }, end: () => { cropDraft = clampRect(current); draw(); } };
    }
    const r: Rect = { x: p.x, y: p.y, w: 0, h: 0 };
    cropDraft = r;
    return { move: (q) => { r.x = Math.min(p.x, q.x); r.y = Math.min(p.y, q.y); r.w = Math.abs(q.x - p.x); r.h = Math.abs(q.y - p.y); draw(); }, end: () => { const c = clampRect(r); cropDraft = c.w > 4 && c.h > 4 ? c : null; refreshButtons(); draw(); } };
  }

  if (tool === 'select') {
    if (selected) {
      const it = selected;
      const hd = handleAt(handles(it), p);
      if (hd) {
        return {
          move: (q, ev) => {
            if (hd.id === 'p1') { const ex = it.x + it.w, ey = it.y + it.h; it.x = q.x; it.y = q.y; it.w = ex - q.x; it.h = ey - q.y; }
            else if (hd.id === 'p2') { const c = constrain(it.x, it.y, q, ev.shiftKey); it.w = c.x - it.x; it.h = c.y - it.y; }
            else dragRect(it, hd.id, q);
            draw();
          },
          end: commit,
        };
      }
    }
    const had = selected;
    const target = [...edits.items].reverse().find((it) => hit(it, p)) ?? null;
    selected = target;
    syncStyleInputs();
    refreshButtons();
    draw();
    if (!target) {
      // With nothing selected the picture behaves like an image viewer: drag to move around, click to switch between fit and true size.
      if (had || textEdit) return null;
      const start = { x: e.clientX, y: e.clientY, l: stage.scrollLeft, t: stage.scrollTop };
      const inside = inRegion(p);
      let moved = false;
      return {
        move: (_q, ev) => {
          if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 5) return;
          moved = true;
          canvas.style.cursor = 'grabbing';
          stage.scrollLeft = start.l - (ev.clientX - start.x);
          stage.scrollTop = start.t - (ev.clientY - start.y);
        },
        end: () => { if (!moved && inside) toggleFit({ clientX: start.x, clientY: start.y }); canvas.style.cursor = hoverCursor(p); },
      };
    }
    let last = p;
    return { move: (q) => { moveItem(target, q.x - last.x, q.y - last.y); last = q; draw(); }, end: commit };
  }

  if (tool === 'text') {
    if (textEdit) { closeText(true); return null; }
    const it = newItem('text', p);
    it.text = '';
    it.box = styleOf('text').box;
    edits.items.push(it);
    openText(it, true);
    return null;
  }
  if (tool === 'step' || tool === 'stamp') {
    const it = newItem(tool, p);
    if (tool === 'step') it.n = Math.max(0, ...edits.items.filter((i) => i.type === 'step').map((i) => i.n ?? 0)) + 1;
    else it.emoji = stampEmoji;
    edits.items.push(it);
    draw();
    return { move: (q) => { it.x = q.x; it.y = q.y; draw(); }, end: commit };
  }

  const it = newItem(tool, p);
  edits.items.push(it);
  if (tool === 'pen' || tool === 'highlighter') {
    it.points = [p.x, p.y];
    return {
      move: (q, ev) => {
        const pts = it.points!;
        if (ev.shiftKey) { pts.length = 2; pts.push(q.x, tool === 'highlighter' ? p.y : q.y); }
        else if (Math.hypot(q.x - pts[pts.length - 2], q.y - pts[pts.length - 1]) >= 1.5 / zoom) pts.push(q.x, q.y);
        draw();
      },
      end: () => {
        const pts = it.points!;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < pts.length; i += 2) { x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]); y0 = Math.min(y0, pts[i + 1]); y1 = Math.max(y1, pts[i + 1]); }
        it.x = x0; it.y = y0; it.w = x1 - x0; it.h = y1 - y0;
        commit();
      },
    };
  }
  if (tool === 'line' || tool === 'arrow') {
    return {
      move: (q, ev) => { const c = constrain(p.x, p.y, q, ev.shiftKey); it.w = c.x - p.x; it.h = c.y - p.y; draw(); },
      end: () => { if (Math.hypot(it.w, it.h) < 4 / zoom) edits.items.pop(); commit(); draw(); },
    };
  }
  return {
    move: (q, ev) => {
      let w = q.x - p.x, hh = q.y - p.y;
      if (ev.shiftKey) { const m = Math.max(Math.abs(w), Math.abs(hh)); w = Math.sign(w || 1) * m; hh = Math.sign(hh || 1) * m; }
      it.x = Math.min(p.x, p.x + w); it.y = Math.min(p.y, p.y + hh); it.w = Math.abs(w); it.h = Math.abs(hh);
      draw();
    },
    end: () => { if (it.w < 4 / zoom || it.h < 4 / zoom) edits.items.pop(); commit(); draw(); },
  };
}

/** With Shift held, snaps a line to the nearest 45 degrees. */
function constrain(x0: number, y0: number, q: { x: number; y: number }, on: boolean): { x: number; y: number } {
  if (!on) return q;
  const len = Math.hypot(q.x - x0, q.y - y0);
  const ang = Math.round(Math.atan2(q.y - y0, q.x - x0) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: x0 + Math.cos(ang) * len, y: y0 + Math.sin(ang) * len };
}

canvas.addEventListener('pointerdown', (e) => {
  if (!loaded) return;
  drag = startDrag(e);
  if (drag) { canvas.setPointerCapture(e.pointerId); e.preventDefault(); }
});
canvas.addEventListener('pointermove', (e) => {
  if (!loaded) return;
  if (drag) { drag.move(toImage(e), e); return; }
  if (tool === 'select') {
    const p = toImage(e);
    canvas.style.cursor = hoverCursor(p);
  }
});
const endDrag = () => { const d = drag; drag = null; d?.end(); };
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('dblclick', (e) => {
  if (!loaded) return;
  const p = toImage(e);
  const it = [...edits.items].reverse().find((i) => i.type === 'text' && hit(i, p));
  if (it) { if (tool !== 'select') setTool('select'); selected = null; openText(it, false); }
});
stage.addEventListener('scroll', () => { if (textEdit) closeText(true); draw(); });
stage.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  setZoom(zoom * Math.exp(-e.deltaY * 0.0015), e);
}, { passive: false });
/**
 * Keeps the picture fitted when the window changes size. The work waits for the next frame: doing
 * it inside the observer can change the stage's own size (a scrollbar appears), which the browser
 * reports as a "ResizeObserver loop" error.
 */
function watchResize(): void {
  let pending = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(layout);
  }).observe(stage);
}

function applyCrop(): void {
  if (!cropDraft) return;
  edits.crop = clampRect(cropDraft);
  if (edits.crop.w >= rec.width && edits.crop.h >= rec.height) edits.crop = null;
  commit();
  stage.scrollTo(0, 0);
  setTool('select');
}
function resetCrop(): void { edits.crop = null; cropDraft = null; commit(); layout(); refreshButtons(); }
function deleteSelected(): void {
  if (!selected) return;
  edits.items = edits.items.filter((it) => it !== selected);
  selected = null;
  commit();
  refreshButtons();
  draw();
}

// ---------- pop-ups ----------

function popup(anchor: HTMLElement, build: (el: HTMLElement, close: () => void) => void, cls = ''): void {
  document.querySelector('.pop')?.remove();
  const el = h('div', { class: `pop ${cls}` });
  const close = () => { el.remove(); document.removeEventListener('pointerdown', away, true); };
  const away = (e: Event) => { if (!el.contains(e.target as Node)) close(); };
  build(el, close);
  document.body.appendChild(el);
  const r = anchor.getBoundingClientRect();
  el.style.top = `${r.bottom + 6}px`;
  el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8))}px`;
  setTimeout(() => document.addEventListener('pointerdown', away, true), 0);
}

function resizePopup(anchor: HTMLElement): void {
  popup(anchor, (el, close) => {
    const r = edits.crop ?? full();
    const wIn = h('input', { type: 'number', min: 10, value: Math.round(r.w * edits.outScale) }) as HTMLInputElement;
    const hIn = h('input', { type: 'number', min: 10, value: Math.round(r.h * edits.outScale) }) as HTMLInputElement;
    const pIn = h('input', { type: 'number', min: 1, max: 400, value: Math.round(edits.outScale * 100) }) as HTMLInputElement;
    wIn.addEventListener('input', () => { const s = Number(wIn.value) / r.w; hIn.value = String(Math.round(r.h * s)); pIn.value = String(Math.round(s * 100)); });
    hIn.addEventListener('input', () => { const s = Number(hIn.value) / r.h; wIn.value = String(Math.round(r.w * s)); pIn.value = String(Math.round(s * 100)); });
    pIn.addEventListener('input', () => { const s = Number(pIn.value) / 100; wIn.value = String(Math.round(r.w * s)); hIn.value = String(Math.round(r.h * s)); });
    const apply = () => {
      const s = Number(wIn.value) / r.w;
      if (!(s > 0)) return;
      edits.outScale = Math.min(4, Math.max(0.01, s));
      commit(); layout(); close();
      toast(`Exports will be ${outputSize(rec, edits).w} × ${outputSize(rec, edits).h} px`);
    };
    el.append(
      h('div', { class: 'muted' }, 'Size of the exported image'),
      h('div', { class: 'line' }, h('label', {}, 'Width (px)'), wIn),
      h('div', { class: 'line' }, h('label', {}, 'Height (px)'), hIn),
      h('div', { class: 'line' }, h('label', {}, 'Scale (%)'), pIn),
      h('div', { class: 'line' }, h('button', { class: 'primary', onclick: apply }, 'Apply'), h('button', { onclick: () => { pIn.value = '100'; pIn.dispatchEvent(new Event('input')); apply(); } }, 'Original size')),
    );
  });
}

// ---------- export ----------

const formatSel = h('select', { title: 'File format' }, h('option', { value: 'png' }, 'PNG'), h('option', { value: 'jpeg' }, 'JPEG'), h('option', { value: 'webp' }, 'WebP')) as HTMLSelectElement;
const qualityIn = h('input', { type: 'range', min: 10, max: 100, step: 5, title: 'Quality' }) as HTMLInputElement;
const qualityOut = h('output', {});
const qualityWrap = h('div', { class: 'row' }, h('span', {}, 'Quality'), qualityIn, qualityOut);

async function render(format: ImageFormat = formatSel.value as ImageFormat): Promise<Blob[]> {
  closeText(true);
  return exportImages(rec, edits, format, Number(qualityIn.value));
}

async function download(): Promise<void> {
  const asked = formatSel.value as ImageFormat;
  const format = formatFor(asked, outputSize(rec, edits).w);
  const note = format === asked ? '' : `It is a PNG file, because a ${asked === 'webp' ? 'WebP' : 'JPEG'} file cannot be this wide.`;
  await extras.deliver(() => render(format), extensionOf(format), note);
}

async function copy(): Promise<void> {
  try {
    const blobs = await render('png');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobs[0] })]);
    toast(blobs.length > 1 ? 'Copied the first part (the image is too tall to copy in one piece)' : 'Copied to clipboard');
  } catch (e) { toast(`Could not copy: ${String((e as Error).message ?? e)}`, 5000); }
}

// ---------- toolbar ----------

const btn: Record<string, HTMLButtonElement> = {};
function refreshButtons(): void {
  btn.undo.disabled = !undoStack.length;
  btn.redo.disabled = !redoStack.length;
  btn.del.disabled = !selected;
  const cropping = tool === 'crop';
  btn.applyCrop.hidden = btn.cancelCrop.hidden = !cropping;
  btn.applyCrop.disabled = !cropDraft;
  btn.resetCrop.hidden = !(edits.crop && cropping);
  // While cropping, the bar holds the crop's own buttons in place of these, so it stays one row on a small screen.
  for (const el of document.querySelectorAll<HTMLElement>('#tools .away-in-crop')) el.hidden = cropping;
}

function buildToolbar(): void {
  const bar = $('tools');
  for (const t of TOOLS) {
    const b = h('button', { class: 'tool', title: `${t.label} (${t.key.toUpperCase()})`, 'data-tool': t.id, 'aria-label': t.label, onclick: (e: Event) => { setTool(t.id); if (t.id === 'stamp') stampPopup(e.currentTarget as HTMLElement); } });
    b.innerHTML = `<svg viewBox="0 0 20 20">${t.icon}</svg>`;
    bar.append(b);
  }
  const mk = (id: string, label: string, title: string, fn: (e: Event) => void, cls = '') => (btn[id] = h('button', { class: cls, title, onclick: fn }, label));
  const away = 'away-in-crop';
  bar.append(
    h('span', { class: 'sep' }),
    mk('undo', 'Undo', 'Undo (Ctrl+Z)', undo, away), mk('redo', 'Redo', 'Redo (Ctrl+Shift+Z)', redo, away), mk('del', 'Delete', 'Delete selected (Del)', deleteSelected, away),
    h('span', { class: `sep ${away}` }),
    mk('applyCrop', 'Apply crop', 'Apply crop (Enter)', applyCrop, 'primary'), mk('resetCrop', 'Remove crop', 'Show the whole image again', resetCrop), mk('cancelCrop', 'Cancel', 'Cancel (Esc)', () => setTool('select')),
    mk('resize', 'Resize', 'Change the exported size', (e) => resizePopup(e.currentTarget as HTMLElement), away),
  );
  $('actions').append(
    h('div', { class: 'row' }, h('span', {}, 'Format'), formatSel),
    qualityWrap,
    mk('save', 'Download image', 'Save the image (Ctrl+S)', () => void download(), 'primary'),
    mk('copy', 'Copy to clipboard', 'Copy to clipboard (Ctrl+C)', () => void copy(), 'soft'),
  );
  const sw = $('swatches');
  for (const c of SWATCHES) sw.append(h('button', { class: 'swatch', style: `background:${c}`, title: c, onclick: () => applyStyle({ color: c }, true) }));
  const color = $<HTMLInputElement>('color');
  color.addEventListener('input', () => applyStyle({ color: color.value }, false));
  color.addEventListener('change', () => applyStyle({ color: color.value }, true));
  for (const k of ['width', 'size', 'opacity'] as const) {
    const el = $<HTMLInputElement>(k);
    el.addEventListener('input', () => applyStyle({ [k]: Number(el.value) }, false));
    el.addEventListener('change', () => applyStyle({ [k]: Number(el.value) }, true));
  }
  $<HTMLInputElement>('box').addEventListener('change', (e) => applyStyle({ box: (e.target as HTMLInputElement).checked }, true));
  $('zoomIn').addEventListener('click', () => setZoom(zoom * 1.25));
  $('zoomOut').addEventListener('click', () => setZoom(zoom / 1.25));
  $('zoomLabel').addEventListener('click', toggleFit);
  const syncQ = () => { qualityWrap.hidden = formatSel.value === 'png'; qualityOut.textContent = qualityIn.value; };
  formatSel.addEventListener('change', syncQ);
  qualityIn.addEventListener('input', syncQ);
  void getSettings().then((s) => { formatSel.value = s.format; qualityIn.value = String(s.quality); syncQ(); });
}

function stampPopup(anchor: HTMLElement): void {
  popup(anchor, (el, close) => {
    for (const e of EMOJI) el.append(h('button', { onclick: () => { stampEmoji = e; close(); } }, e));
  }, 'grid');
}

window.addEventListener('keydown', (e) => {
  if (!loaded) return;
  if (textEdit) { if (e.key === 'Escape') closeText(true); return; }
  if ((e.target as HTMLElement).matches?.('input, select, textarea')) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (k === ' ') { spaceDown = true; canvas.style.cursor = 'grab'; e.preventDefault(); return; }
  if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (mod && k === 'c') { e.preventDefault(); void copy(); return; }
  if (mod && k === 's') { e.preventDefault(); void download(); return; }
  if (mod && k === 'p') { e.preventDefault(); void extras.print(); return; }
  if (mod) return;
  if (k === 'delete' || k === 'backspace') { deleteSelected(); return; }
  if (k === 'escape') { if (tool === 'crop') setTool('select'); else { selected = null; refreshButtons(); draw(); } return; }
  if (k === 'enter' && tool === 'crop') { applyCrop(); return; }
  if (k === '+' || k === '=') { setZoom(zoom * 1.25); return; }
  if (k === '-') { setZoom(zoom / 1.25); return; }
  if (k === '0') { toggleFit(); return; }
  if (selected && k.startsWith('arrow')) {
    const d = (e.shiftKey ? 10 : 1) * unit();
    moveItem(selected, k === 'arrowleft' ? -d : k === 'arrowright' ? d : 0, k === 'arrowup' ? -d : k === 'arrowdown' ? d : 0);
    commit(); draw(); e.preventDefault(); return;
  }
  const t = TOOLS.find((x) => x.key === k);
  if (t) setTool(t.id);
});
window.addEventListener('keyup', (e) => { if (e.key === ' ') { spaceDown = false; canvas.style.cursor = tool === 'select' ? 'default' : 'crosshair'; } });

// ---------- start ----------

const extras = setupExtras({
  panel: () => $('actions'),
  record: () => rec,
  edits: () => edits,
  store: () => store,
  render,
  flush: () => closeText(true),
});

const importer = setupImport({
  draggingOut: () => extras.draggingOut(),
  async show(made) {
    const page = made.length === 1 ? `editor.html?id=${made[0].id}` : 'history.html';
    if (!loaded) { location.replace(page); return; }
    // The capture being worked on stays where it is: the new picture gets the next tab.
    const me = await chrome.tabs.getCurrent();
    await chrome.tabs.create({ url: chrome.runtime.getURL(page), index: me ? me.index + 1 : undefined, openerTabId: me?.id });
  },
});

async function init(): Promise<void> {
  void applyTheme();
  const id = new URLSearchParams(location.search).get('id');
  const found = id === null ? undefined : await getCapture(id);
  if (!found) {
    for (const bar of ['tools', 'styles']) $(bar).hidden = true;
    $('side').hidden = true;
    // Opened without a capture, this page is where a picture from the computer or the clipboard comes in.
    if (id === null) {
      document.title = 'Open an image · PelaShot';
      $('what').textContent = 'Open an image';
      importer.screen(stage);
    } else {
      stage.replaceChildren(h('div', { id: 'missing' }, h('h2', {}, 'This capture is no longer in history'), h('p', {}, 'It may have been deleted, or history was cleared.'), h('a', { href: 'history.html' }, 'Open history')));
    }
    return;
  }
  rec = found;
  store = new TileStore(rec.id, rec, 3);
  store.onload = draw;
  store.onfail = () => {
    $('notice').textContent = 'Part of this picture could not be loaded, so it shows as white. Reload this page to try again.';
    $('notice').hidden = false;
  };
  if (rec.edits) edits = { ...emptyEdits(), ...(rec.edits as Edits) };
  nextId = Math.max(0, ...edits.items.map((i) => i.id)) + 1;
  lastSnap = snap();
  const saved = (await chrome.storage.local.get('toolStyles')).toolStyles as typeof styles | undefined;
  if (saved) styles = saved;
  const opened = rec.mode === 'image';
  document.title = `${rec.title || rec.domain || 'Capture'} · PelaShot`;
  $('what').textContent = opened ? rec.title || 'Image' : `Screenshot of ${rec.title || rec.domain || 'page'}`;
  $('urlLabel').textContent = opened ? 'Picture' : 'Page';
  $('whenLabel').textContent = opened ? 'Opened' : 'Captured';
  $('url').textContent = rec.url || rec.title;
  $('url').title = rec.url;
  $('when').textContent = new Date(rec.createdAt).toLocaleString();
  if (rec.notice) { $('notice').textContent = rec.notice; $('notice').hidden = false; }
  // From here on the page is live: the steps below run in one go, so no event can arrive half way through.
  loaded = true;
  buildToolbar();
  extras.build();
  setTool('select');
  layout();
  watchResize();
  // A part of the page was asked for where nothing could be picked on the page itself: it is cut
  // out here instead. The address is put right so that opening this capture again starts as usual.
  const query = new URLSearchParams(location.search);
  if (query.has('crop')) {
    setTool('crop');
    $('notice').textContent = [rec.notice, CROP_HINT].filter(Boolean).join(' ');
    $('notice').hidden = false;
    history.replaceState(null, '', `editor.html?id=${encodeURIComponent(rec.id)}`);
  }
  // Handles for automated tests.
  Object.assign(window, {
    pelashotEditor: {
      get edits() { return edits; }, get zoom() { return zoom; }, get fit() { return atFit(); }, get selected() { return selected; }, get tool() { return tool; },
      undoCount: () => undoStack.length, redoCount: () => redoStack.length,
      toScreen: (x: number, y: number) => { const b = canvas.getBoundingClientRect(); const p = toScreen(x, y); return { x: b.left + p.x, y: b.top + p.y }; },
      setTool, undo, redo,
      async exportBase64(format: ImageFormat = 'png') {
        const blobs = await render(format);
        return Promise.all(blobs.map((b) => new Promise<string>((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(b); })));
      },
      drawItem,
    },
  });
}
void init();
