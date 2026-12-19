// Reads the words and links a person can see in the window right now. It runs in the page, between
// scrolling to a spot and taking its picture, so what it notes matches the pixels of that frame.
//
// Only text that is really showing is kept: nothing that is hidden, clipped away, scrolled out of
// its box, masked like a password, or sitting under something solid. A PDF made from the capture
// must never contain words that the picture does not show.
import type { LinkBox, Word } from './shared/textlayer';
import type { Rect } from './shared/types';

export interface Seen {
  words: Word[];
  /** Where each word came from, to put words in reading order once the capture is finished. */
  nodes: Node[];
  offsets: number[];
  links: LinkBox[];
  /** True when the time allowed ran out before the whole window was read. */
  partial: boolean;
}

interface Ctx {
  doc: Document;
  /** Add these to this document's window coordinates to get the top window's. */
  ox: number; oy: number;
  /** The part of this document's window that can be seen, in its own coordinates. */
  view: Rect;
  /** For a document inside a frame: the frame element and the document that holds it. */
  frame: Element | null;
  up: Ctx | null;
  styles: Map<Element, CSSStyleDeclaration>;
  clips: Map<Element, Rect | null>;
  owners: Map<Element, Owner | null>;
  /** Dialogs that block the rest of the page, looked up when first needed. */
  modals?: Element[];
}

/** What is known about the element a piece of text sits in. `el` is the element whose box holds the text. */
interface Owner { el: Element; clip: Rect; transform: string; clickThrough: boolean }

const VISIBLE = { checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true } as CheckVisibilityOptions;
const NEVER = new Set(['script', 'style', 'noscript', 'template', 'head', 'title', 'desc', 'metadata', 'option', 'optgroup', 'datalist', 'textarea', 'select', 'canvas', 'video', 'audio', 'object', 'embed', 'map']);
const REPLACED = new Set(['img', 'video', 'canvas', 'iframe', 'object', 'embed', 'input', 'textarea', 'select', 'picture']);
const TEXT_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'number', 'date', 'time', 'datetime-local', 'month', 'week', 'button', 'submit', 'reset']);
const MAX_WORDS = 60000;
const MAX_LINKS = 4000;
const SAFE_LINK = /^(https?:|mailto:|tel:)/i;

class OutOfTime extends Error {}

const intersect = (a: Rect, b: Rect): Rect | null => {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x, h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
};
const holds = (r: Rect, x: number, y: number) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

/** How solid a computed colour is, from 0 (see-through) to 1. */
function alpha(color: string): number {
  if (color.startsWith('rgba(')) return parseFloat(color.slice(color.lastIndexOf(',') + 1)) || 0;
  const slash = color.lastIndexOf('/');
  if (slash < 0) return 1;
  const a = color.slice(slash + 1);
  return a.includes('%') ? parseFloat(a) / 100 : parseFloat(a) || 0;
}

/** The parent in the tree as it is drawn: through slots and out of shadow trees. */
function drawnParent(el: Element): Element | null {
  if (el.assignedSlot) return el.assignedSlot;
  const p = el.parentNode;
  if (!p) return null;
  if (p.nodeType === 1) return p as Element;
  return p.nodeType === 11 ? (p as ShadowRoot).host ?? null : null;
}

/** True when `ancestor` is `node` or contains it, looking through shadow trees. */
function holdsNode(ancestor: Node, node: Node | null): boolean {
  for (let n = node; n; n = n.parentNode ?? (n as ShadowRoot).host ?? null) if (n === ancestor) return true;
  return false;
}

function shadowOf(el: Element): ShadowRoot | null {
  if (el.shadowRoot) return el.shadowRoot;
  // Content scripts may look inside closed shadow trees too; pages often keep their widgets there.
  try { return (chrome.dom?.openOrClosedShadowRoot(el as HTMLElement) as ShadowRoot | null) ?? null; } catch { return null; }
}

export function seeText(ownAttr: string, budgetMs = 1200): Seen {
  const started = performance.now();
  const out: Seen = { words: [], nodes: [], offsets: [], links: [], partial: false };
  let ticks = 0;
  const tick = () => { if ((++ticks & 63) === 0 && performance.now() - started > budgetMs) throw new OutOfTime(); };

  const style = (el: Element, c: Ctx) => {
    let s = c.styles.get(el);
    if (!s) { s = getComputedStyle(el); c.styles.set(el, s); }
    return s;
  };

  const paddingBox = (el: Element): Rect => {
    const r = el.getBoundingClientRect();
    return { x: r.left + el.clientLeft, y: r.top + el.clientTop, w: el.clientWidth, h: el.clientHeight };
  };

  /** The nearest ancestor that an absolutely positioned element is placed (and clipped) against. */
  function containingBlock(el: Element, c: Ctx): Element | null {
    for (let p = drawnParent(el); p; p = drawnParent(p)) {
      const s = style(p, c);
      if (s.position !== 'static' || s.transform !== 'none' || s.filter !== 'none' || s.perspective !== 'none' || /paint|layout|strict|content/.test(s.contain)) return p;
    }
    return null;
  }

  /**
   * The area in which the contents of `el` can show, after every box around it that cuts off what
   * sticks out (overflow hidden, scroll areas, clip paths). Null when nothing can show.
   */
  function clipInside(el: Element | null, c: Ctx): Rect | null {
    if (!el || el === c.doc.documentElement || el === c.doc.body) return c.view;
    const known = c.clips.get(el);
    if (known !== undefined) return known;
    const s = style(el, c);
    let r: Rect | null;
    if (s.position === 'fixed') r = c.view;
    else if (s.position === 'absolute') r = clipInside(containingBlock(el, c), c);
    else r = clipInside(drawnParent(el), c);
    if (r) {
      // The usual ways of hiding text from sight while keeping it for screen readers.
      if (/^(inset\((50|100)%|circle\(0)/.test(s.clipPath) || /^rect\(0(px)?[, ]+0(px)?[, ]+0(px)?[, ]+0(px)?\)$/.test(s.clip)) r = null;
    }
    if (r && s.display !== 'inline' && s.display !== 'contents') {
      const cutX = s.overflowX !== 'visible' || /paint|strict|content/.test(s.contain);
      const cutY = s.overflowY !== 'visible' || /paint|strict|content/.test(s.contain);
      if (cutX || cutY) {
        const box = paddingBox(el);
        r = intersect(r, { x: cutX ? box.x : r.x, y: cutY ? box.y : r.y, w: cutX ? box.w : r.w, h: cutY ? box.h : r.h });
      }
    }
    c.clips.set(el, r);
    return r;
  }

  /** Does this element paint something solid at the point, hiding what is under it? */
  function paints(el: Element, x: number, y: number, c: Ctx): boolean {
    const s = style(el, c);
    const solid = (cs: CSSStyleDeclaration) => parseFloat(cs.opacity) >= 0.6 && (alpha(cs.backgroundColor) >= 0.6 || cs.backgroundImage !== 'none');
    const r = el.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
      if (REPLACED.has(el.localName)) return true;
      // Shapes inside a drawing only count where they are painted, which is where the browser reports them.
      if (el instanceof SVGElement && el.localName !== 'svg') return true;
      if (solid(s)) return true;
    }
    for (const pseudo of ['::before', '::after']) {
      const ps = getComputedStyle(el, pseudo);
      if (ps.content !== 'none' && ps.content !== 'normal' && solid(ps)) return true;
    }
    if (el.localName === 'dialog' || el.matches(':popover-open, :fullscreen')) return solid(getComputedStyle(el, '::backdrop'));
    return false;
  }

  /**
   * For an element that is painted as a layer of its own (a "stacking context"): its place among
   * the layers, 0 when it has no number. Null for an ordinary element.
   */
  function layerZ(el: Element, c: Ctx): number | null {
    const s = style(el, c);
    if (el.matches(':modal, :popover-open, :fullscreen')) return Infinity;
    const z = parseInt(s.zIndex, 10);
    if (!Number.isNaN(z)) {
      if (s.position !== 'static') return z;
      const parent = drawnParent(el);
      if (parent && /flex|grid/.test(style(parent, c).display)) return z;
    }
    if (s.position === 'fixed' || s.position === 'sticky') return 0;
    const own = parseFloat(s.opacity) < 1 || s.transform !== 'none' || s.filter !== 'none' || s.perspective !== 'none' || s.clipPath !== 'none'
      || s.isolation === 'isolate' || s.mixBlendMode !== 'normal' || /paint|layout|strict|content/.test(s.contain)
      || /transform|opacity|filter|perspective/.test(s.willChange) || (s.getPropertyValue('backdrop-filter') || 'none') !== 'none'
      || (s.getPropertyValue('mask-image') || 'none') !== 'none' || !/^(normal|)$/.test(s.getPropertyValue('container-type'));
    return own ? 0 : null;
  }

  /** How late the elements on a path are painted among their neighbours: [group, number]. */
  function rank(path: Element[], c: Ctx): [number, number] {
    let positioned = false;
    for (const el of path) {
      const z = layerZ(el, c);
      if (z !== null) return z < 0 ? [0, z] : z > 0 ? [3, z] : [2, 0];
      if (style(el, c).position !== 'static') positioned = true;
    }
    return positioned ? [2, 0] : [1, 0];
  }

  const chain = (el: Element): Element[] => {
    const out: Element[] = [];
    for (let e: Element | null = el; e; e = drawnParent(e)) out.push(e);
    return out.reverse();
  };

  /**
   * Is `a` painted after `b`, so that it shows on top where the two overlap? This follows the
   * order browsers paint in: layers with negative numbers, then ordinary content, then positioned
   * content and layers without a number, then numbered layers; equals in the order of the page.
   */
  function paintsOver(a: Element, b: Element, c: Ctx): boolean {
    const pa = chain(a), pb = chain(b);
    let k = 0;
    while (k < pa.length && k < pb.length && pa[k] === pb[k]) k++;
    if (k === pa.length) return false; // b is inside a, so it is drawn on it
    if (k === pb.length) return true;
    const ra = rank(pa.slice(k), c), rb = rank(pb.slice(k), c);
    if (ra[0] !== rb[0]) return ra[0] > rb[0];
    if (ra[1] !== rb[1]) return ra[1] > rb[1];
    const later = !!(pb[k].compareDocumentPosition(pa[k]) & Node.DOCUMENT_POSITION_FOLLOWING);
    // Among ordinary content the backgrounds of boxes are painted before any text, whatever their order.
    if (ra[0] === 1) return later && (REPLACED.has(a.localName) || style(a, c).display.startsWith('inline'));
    return later;
  }

  /**
   * Is the content of `owner` at this point really on top, or is something solid drawn over it?
   * `owner` is the element whose box holds the text. `within` also accepts whatever is inside it
   * (a picture inside a link is the link).
   */
  function onTop(owner: Element, x: number, y: number, c: Ctx, clickThrough: boolean, within = false): boolean {
    const root = owner.getRootNode() as Document | ShadowRoot;
    const hit = root.elementFromPoint(x, y);
    if (!hit) return false;
    const own = (el: Element) => el === owner || (within && holdsNode(owner, el));
    // The usual case: the browser finds the element itself.
    let seen = own(hit);
    if (!seen) {
      // Something else is in front, or the text lets clicks through and the browser found what
      // lies behind it. A see-through layer, such as one that makes a whole card clickable, hides
      // nothing; anything solid does when it is painted later than the text.
      seen = clickThrough;
      for (const el of root.elementsFromPoint(x, y)) {
        if (own(el) || (clickThrough && holdsNode(el, owner))) { seen = true; break; }
        if (paints(el, x, y, c)) { seen = clickThrough && !paintsOver(el, owner, c); break; }
      }
    }
    if (!seen) return false;
    // Inside a frame, the frame itself must also be showing at that spot.
    if (c.up && c.frame) return onTop(c.frame, x + c.ox - c.up.ox, y + c.oy - c.up.oy, c.up, false);
    return true;
  }

  /** Clicks pass through text the page made inert, as they do with "pointer-events: none". */
  function inert(p: Element, s: CSSStyleDeclaration, c: Ctx): boolean {
    if (s.getPropertyValue('interactivity') === 'inert' || p.closest('[inert]')) return true;
    // While a dialog that blocks the page is open, everything outside it is inert.
    c.modals ??= [...c.doc.querySelectorAll(':modal')];
    return c.modals.length > 0 && !c.modals.some((m) => holdsNode(m, p));
  }

  function ownerOf(p: Element, c: Ctx): Owner | null {
    const known = c.owners.get(p);
    if (known !== undefined) return known;
    let found: Owner | null = null;
    let box: Element | null = p;
    let reach = true;
    const s = style(p, c);
    if (!p.checkVisibility(VISIBLE)) {
      // No box of its own: either not shown at all, or "display: contents", where the text is
      // drawn as if it sat in the nearest ancestor that does have a box.
      while (box && style(box, c).display === 'contents') box = drawnParent(box);
      if (box === p || !box || !box.checkVisibility(VISIBLE)) box = null;
    } else if ((p.localName === 'details' && !(p as HTMLDetailsElement).open) || s.getPropertyValue('content-visibility') === 'hidden') {
      // The element shows but what is in it does not. The browser would still work out where
      // the words would go if asked, so do not ask.
      box = null;
    } else {
      // Skip, cheaply, text whose element is nowhere near the window. Content that overflows its
      // box can only reach the window from above or from the left.
      const r = p.getBoundingClientRect();
      const v = c.view;
      if (r.top >= v.y + v.h || r.left >= v.x + v.w) reach = false;
      else if (r.bottom <= v.y && r.top + Math.max(r.height, p.scrollHeight) <= v.y) reach = false;
      else if (r.right <= v.x && r.left + Math.max(r.width, p.scrollWidth) <= v.x) reach = false;
    }
    if (box && reach) {
      const ink = Math.max(alpha(s.color), alpha(s.getPropertyValue('-webkit-text-fill-color') || s.color));
      const masked = (s.getPropertyValue('-webkit-text-security') || 'none') !== 'none';
      const painted = ink > 0.05 || /text/.test(s.getPropertyValue('background-clip') + s.getPropertyValue('-webkit-background-clip'));
      const clip = clipInside(box, c);
      if (clip && painted && !masked) found = { el: box, clip, transform: s.textTransform, clickThrough: s.pointerEvents === 'none' || inert(p, s, c) };
    }
    c.owners.set(p, found);
    return found;
  }

  function shownAs(text: string, transform: string): string {
    if (transform === 'uppercase') return text.toUpperCase();
    if (transform === 'lowercase') return text.toLowerCase();
    if (transform === 'capitalize') return text.replace(/(^|[\s\-(\[{"'])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
    return text;
  }

  type Box = { left: number; top: number; width: number; height: number };
  /** The word kept last, to tell whether the next one carries straight on from it. */
  let last: { node: Node; end: number; r: Box; c: Ctx } | null = null;

  /** True once white space has been passed since the last word that was kept. */
  let spaced = false;

  /** Two pieces on one line with no room for a space between them. */
  const touching = (a: Box, b: Box) => Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) >= 0.5 * Math.min(a.height, b.height)
    && Math.min(Math.abs(b.left - (a.left + a.width)), Math.abs(a.left - (b.left + b.width))) <= 0.15 * Math.max(a.height, b.height);

  function keep(r: Box, text: string, node: Node, offset: number, o: Owner, c: Ctx): void {
    if (r.width < 0.5 || r.height < 2) return;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (!holds(c.view, cx, cy) || !holds(o.clip, cx, cy)) return;
    if (!onTop(o.el, cx, cy, c, o.clickThrough)) return;
    if (out.words.length >= MAX_WORDS) { out.partial = true; throw new OutOfTime(); }
    const word: Word = [r.left + c.ox, r.top + c.oy, r.width, r.height, shownAs(text, o.transform)];
    // "H" + "2" + "O", or a word and the comma after it, are often separate pieces of markup with
    // nothing between them. So is one long word broken over two lines.
    if (last && last.c === c && node.nodeType === 3 && last.node.nodeType === 3) {
      const joined = node === last.node
        ? offset === last.end
        : !spaced && offset === 0 && last.end === (last.node as Text).data.length && touching(last.r, r);
      if (joined) word.push(1);
    }
    spaced = false;
    last = { node, end: offset + text.length, r: { left: r.left, top: r.top, width: r.width, height: r.height }, c };
    out.words.push(word);
    out.nodes.push(node);
    out.offsets.push(offset);
  }

  function readText(node: Text, c: Ctx): void {
    const data = node.data;
    if (!/\S/.test(data)) { if (data) spaced = true; return; }
    const parent = node.parentNode;
    const p = parent && parent.nodeType === 11 ? (parent as ShadowRoot).host : (parent as Element | null);
    if (!p) return;
    const o = ownerOf(p, c);
    if (!o) return;
    const range = c.doc.createRange();
    const v = c.view;
    const near = (a: number, b: number) => {
      range.setStart(node, a); range.setEnd(node, b);
      const r = range.getBoundingClientRect();
      return r.bottom > v.y && r.top < v.y + v.h && r.right > v.x && r.left < v.x + v.w;
    };
    const lineOf = (k: number): { top: number; h: number } | null => {
      range.setStart(node, k); range.setEnd(node, Math.min(data.length, k + 1));
      const r = range.getClientRects()[0];
      return r ? { top: r.top, h: r.height } : null;
    };
    /** A word broken over several lines is noted line by line. */
    const byLine = (from: number, to: number): void => {
      let start = from;
      while (start < to) {
        const first = lineOf(start);
        const same = (k: number) => { const l = lineOf(k); return !first || !l || Math.abs(l.top - first.top) < Math.max(2, first.h * 0.5); };
        let end = to;
        if (!same(to - 1)) {
          let lo = start + 1, hi = to - 1; // lo: still on the line, hi: known to be on a later one
          while (lo < hi) { const mid = (lo + hi) >> 1; if (same(mid)) lo = mid + 1; else hi = mid; }
          end = lo;
          const code = data.charCodeAt(end - 1);
          if (code >= 0xd800 && code <= 0xdbff && end < to) end++;
        }
        range.setStart(node, start); range.setEnd(node, end);
        keep(range.getBoundingClientRect(), data.slice(start, end), node, start, o, c);
        start = end;
      }
    };
    const readWords = (from: number, to: number): void => {
      const re = /\S+/g;
      re.lastIndex = from;
      for (let m = re.exec(data); m && m.index < to; m = re.exec(data)) {
        tick();
        const a = m.index, b = Math.min(to, a + m[0].length);
        range.setStart(node, a); range.setEnd(node, b);
        const rects = range.getClientRects();
        if (!rects.length) continue;
        if (rects.length === 1) { keep(rects[0], data.slice(a, b), node, a, o, c); continue; }
        let top = Infinity, bottom = -Infinity;
        for (const r of rects) { top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom); }
        if (bottom - top < rects[0].height * 1.5) keep(range.getBoundingClientRect(), data.slice(a, b), node, a, o, c);
        else byLine(a, b);
      }
    };
    // Long text (a big paragraph, a code listing) is looked at in pieces, so that only the part
    // near the window is measured word by word.
    const PIECE = 600;
    if (data.length <= PIECE) { if (data.length < 40 || near(0, data.length)) readWords(0, data.length); return; }
    for (let a = 0; a < data.length;) {
      let b = Math.min(data.length, a + PIECE);
      if (b < data.length) { const ws = data.slice(b, b + 400).search(/\s/); b = ws < 0 ? Math.min(data.length, b + 400) : b + ws; }
      tick();
      if (near(a, b)) readWords(a, b);
      a = b;
    }
  }

  /** The value showing in a text box, a drop-down or a button made with <input>. */
  function readControl(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, c: Ctx): void {
    let text = '';
    if (el instanceof HTMLSelectElement) { if (el.multiple || el.size > 1) return; text = el.selectedOptions[0]?.text ?? ''; }
    else if (el instanceof HTMLTextAreaElement) text = el.value || el.placeholder;
    else { if (!TEXT_INPUTS.has(el.type)) return; text = el.value || el.placeholder; }
    if (!/\S/.test(text) || !el.checkVisibility(VISIBLE)) return;
    const s = style(el, c);
    if ((s.getPropertyValue('-webkit-text-security') || 'none') !== 'none') return;
    const outer = clipInside(drawnParent(el), c);
    const pad = { l: parseFloat(s.paddingLeft) || 0, r: parseFloat(s.paddingRight) || 0, t: parseFloat(s.paddingTop) || 0, b: parseFloat(s.paddingBottom) || 0 };
    const pb = paddingBox(el);
    const inner = { x: pb.x + pad.l, y: pb.y + pad.t, w: pb.w - pad.l - pad.r, h: pb.h - pad.t - pad.b };
    const clip = outer && intersect(outer, inner);
    if (!clip || inner.w < 4) return;
    const o: Owner = { el, clip, transform: s.textTransform, clickThrough: s.pointerEvents === 'none' };
    const size = parseFloat(s.fontSize) || 13;
    const lineH = parseFloat(s.lineHeight) || size * 1.2;
    measure.font = s.font || `${size}px sans-serif`;
    const widthOf = (t: string) => measure.measureText(t).width;
    const multi = el instanceof HTMLTextAreaElement;
    const lines = multi ? text.split('\n') : [text];
    let row = 0;
    let at = 0;
    for (const line of lines) {
      const full = widthOf(line);
      const align = multi || full >= inner.w ? 'left' : /center/.test(s.textAlign) ? 'center' : /right|end/.test(s.textAlign) ? 'right' : 'left';
      const x0 = inner.x + (align === 'center' ? (inner.w - full) / 2 : align === 'right' ? inner.w - full : 0) - (multi ? 0 : (el as HTMLInputElement).scrollLeft || 0);
      let shift = 0; // width of the text already moved onto earlier rows of a wrapping text area
      const re = /\S+/g;
      for (let m = re.exec(line); m; m = re.exec(line)) {
        tick();
        let x = widthOf(line.slice(0, m.index)) - shift;
        const w = widthOf(m[0]);
        if (multi && x > 0 && x + w > inner.w) { shift += x; x = 0; row++; }
        const top = multi ? inner.y + row * lineH - el.scrollTop + (lineH - size * 1.2) / 2 : inner.y + (inner.h - size * 1.2) / 2;
        keep({ left: x0 + x, top, width: w, height: size * 1.2 }, m[0], el, at + m.index, o, c);
      }
      row++;
      at += line.length + 1;
    }
  }

  function readLink(a: HTMLAnchorElement | SVGAElement, c: Ctx): void {
    let url = '';
    if (typeof a.href === 'string') url = a.href;
    else { try { url = new URL(a.href.baseVal, c.doc.baseURI).href; } catch { return; } }
    if (!SAFE_LINK.test(url) || out.links.length >= MAX_LINKS || !a.checkVisibility(VISIBLE)) return;
    // A link the page has switched off stays switched off.
    if (style(a, c).pointerEvents === 'none') return;
    const clip = clipInside(a, c);
    if (!clip) return;
    const big = (r: DOMRect) => r.width >= 2 && r.height >= 2;
    let rects = [...a.getClientRects()].filter(big);
    // A picture in a link is often taller than the line the link sits on, and all of it can be clicked.
    for (const k of a.querySelectorAll('img, svg, picture, video, canvas')) { const r = k.getBoundingClientRect(); if (big(r)) rects.push(r); }
    // A link wrapped around a whole card may have no size of its own: use what is in it.
    if (!rects.length) rects = [...a.children].map((k) => k.getBoundingClientRect()).filter(big);
    // Keep the outermost boxes only.
    rects = rects.filter((r, i) => !rects.some((o, j) => j !== i && o.left <= r.left && o.top <= r.top && o.right >= r.right && o.bottom >= r.bottom && (j < i || o.width * o.height > r.width * r.height)));
    for (const r of rects) {
      const box = intersect(clip, { x: r.left, y: r.top, w: r.width, h: r.height });
      const part = box && intersect(box, c.view);
      if (!box || !part) continue;
      // Tested where it shows in the window; kept whole, since the rest belongs to neighbouring frames.
      if (!onTop(a, part.x + part.w / 2, part.y + part.h / 2, c, false, true)) continue;
      out.links.push([box.x + c.ox, box.y + c.oy, box.w, box.h, url]);
    }
  }

  /** Reads a document inside a frame, when the page is allowed to see into it. */
  function readFrame(el: HTMLIFrameElement | HTMLFrameElement, c: Ctx): void {
    let doc: Document | null = null;
    try { doc = el.contentDocument; } catch { /* another site's frame: its text stays unread */ }
    const start = doc?.body ?? doc?.documentElement;
    if (!doc || !start || !el.checkVisibility(VISIBLE)) return;
    const s = style(el, c);
    const pb = paddingBox(el);
    const inner = { x: pb.x + (parseFloat(s.paddingLeft) || 0), y: pb.y + (parseFloat(s.paddingTop) || 0), w: pb.w - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0), h: pb.h - (parseFloat(s.paddingTop) || 0) - (parseFloat(s.paddingBottom) || 0) };
    const outer = clipInside(drawnParent(el), c);
    const showing = outer && intersect(outer, inner);
    if (!showing) return;
    scan(start, { doc, ox: c.ox + inner.x, oy: c.oy + inner.y, view: { x: showing.x - inner.x, y: showing.y - inner.y, w: showing.w, h: showing.h }, frame: el, up: c, styles: new Map(), clips: new Map(), owners: new Map() });
  }

  function scan(root: Node, c: Ctx): void {
    const walker = c.doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) => {
      if (n.nodeType !== 1) return NodeFilter.FILTER_ACCEPT;
      const el = n as Element;
      if (el.hasAttribute(ownAttr)) return NodeFilter.FILTER_REJECT;
      if (NEVER.has(el.localName)) {
        if (el.localName === 'textarea' || el.localName === 'select') readControl(el as HTMLTextAreaElement | HTMLSelectElement, c);
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === 3) { readText(n as Text, c); continue; }
      tick();
      const el = n as Element;
      const name = el.localName;
      if (name === 'a') readLink(el as HTMLAnchorElement | SVGAElement, c);
      else if (name === 'input') readControl(el as HTMLInputElement, c);
      else if (name === 'iframe' || name === 'frame') readFrame(el as HTMLIFrameElement, c);
      const shadow = shadowOf(el);
      if (shadow) scan(shadow, c);
    }
  }

  const canvas = document.createElement('canvas');
  const measure = canvas.getContext('2d')!;
  try {
    scan(document.body ?? document.documentElement, { doc: document, ox: 0, oy: 0, view: { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }, frame: null, up: null, styles: new Map(), clips: new Map(), owners: new Map() });
  } catch (e) {
    if (!(e instanceof OutOfTime)) throw e;
    out.partial = true;
  }
  return out;
}

/**
 * A number for each node that grows in reading order (the order of the document, through shadow
 * trees and frames), for the nodes asked about. Nodes that have since left the page get none.
 */
export function readingOrder(wanted: Set<Node>, ownAttr: string): Map<Node, number> {
  const order = new Map<Node, number>();
  let n = 0;
  const scan = (root: Node, doc: Document): void => {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => (node.nodeType === 1 && ((node as Element).hasAttribute(ownAttr) || (NEVER.has((node as Element).localName) && (node as Element).localName !== 'textarea' && (node as Element).localName !== 'select')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      n++;
      if (wanted.has(node)) order.set(node, n);
      if (node.nodeType !== 1) continue;
      const el = node as Element;
      if (el.localName === 'iframe' || el.localName === 'frame') {
        try { const d = (el as HTMLIFrameElement).contentDocument; const start = d?.body ?? d?.documentElement; if (d && start) scan(start, d); } catch { /* another site's frame */ }
      }
      const shadow = shadowOf(el);
      if (shadow) scan(shadow, doc);
    }
  };
  scan(document.body ?? document.documentElement, document);
  return order;
}
