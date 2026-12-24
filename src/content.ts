// Injected on demand into the page being captured. It measures and scrolls the page, hides and
// restores pinned elements, and shows the progress overlay and the pickers. It never touches
// image data: frames are captured by the service worker and stitched in an offscreen document.
import { readingOrder, seeText, type Seen } from './pagetext';
import { sharperFactor, type SharperLimits } from './shared/sharper';
import { mapFrames, type FrameText, type TextLayer } from './shared/textlayer';
import type { DrawOp, GotoResult, PageInfo, Rect, ShotReady } from './shared/types';

interface PrepareOpts {
  mode: 'full' | 'element' | 'region' | 'scrollarea';
  hideScrollbars: boolean;
  hideFixed: boolean;
  footerAtBottom: boolean;
  settle: number;
  infinite: boolean;
  maxHeight: number;
  maxSeconds: number;
  crop?: Rect;
}

/** An element near a seam, and where it was in the document when the frame above the seam was taken. */
interface Anchor { el: Element; doc: number; sig: string }

interface State {
  opts: PrepareOpts;
  /** False when the target fits on screen as it is: one picture is taken and the page is not touched. */
  scrolling: boolean;
  scroller: HTMLElement | null; // null means the window scrolls
  offset: { x: number; y: number }; // view origin inside the scroller's client box
  view: Rect;
  /** How much of each frame the next one shows again, in px. */
  overlap: number;
  savedWindow: { x: number; y: number };
  savedScroller: { x: number; y: number } | null;
  lazy: (HTMLImageElement | HTMLIFrameElement)[];
  footers: Set<HTMLElement>;
  frames: number;
  /** Shadow trees found on the page, so that pictures inside them can be waited for too. */
  trees: ShadowRoot[];
  /** Elements already known to have no shadow tree, so that they are only asked once. */
  bare: WeakSet<Element>;
  /** Layers fixed behind the page's content over the whole window. They stay in every frame. */
  backdrops: WeakSet<Element>;
  /** Pictures that did not load in time once. They are not waited for again. */
  slow: WeakSet<HTMLImageElement>;
  /** Elements in view that are laid out but cannot be seen, as of the last look over the page. */
  faint: { el: Element; top: number }[];
  /**
   * Added to a scroll position to give the place in the finished picture. It starts at 0 and
   * changes when the page's content moves between two frames (a header that leaves the flow of
   * the page, a late advert, a banner that folds away), so that each frame still carries on
   * exactly where the one before it stopped.
   */
  shift: number;
  anchors: Anchor[];
  /** Scroll height of the page when the anchors were noted. */
  anchorHeight: number;
  /** Where the frame being taken should start, in picture coordinates. */
  want: { x: number; y: number };
  /** Whether pinned elements are being hidden in the frame being taken, and whether it is the last one. */
  hiding: boolean;
  last: boolean;
}

(() => {
  const w = window as unknown as { __pelashot?: boolean };
  if (w.__pelashot) return;
  w.__pelashot = true;

  const HIDE = 'data-pelashot-hide';
  const STICKY = 'data-pelashot-sticky';
  const SHOWN = 'data-pelashot-shown';
  const FLOWING = 'data-pelashot-flowing';
  const OWN = 'data-pelashot-ui';
  const STYLE_ID = 'pelashot-capture-style';

  // Set while a capture is running here. Esc, the watchdog or a restarted worker can end it at any
  // await, so each step checks it is still working for the same capture before it touches the page again.
  let state: State | null = null;
  const STOPPED = 'The capture was stopped';
  /** The lowest band, in CSS pixels, worth showing twice. Frames of a view too low for it do not overlap. */
  const MIN_OVERLAP = 24;
  let picked: HTMLElement | null = null;
  let overlay: { host: HTMLElement; label: HTMLElement } | null = null;
  let watchdog: number | undefined;
  // The words and links seen in each frame of the capture in progress.
  let seen = new Map<number, Seen>();
  let cleanupPicker = null as (() => void) | null;

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  // Falls back to a timer so a tab that was switched away from (no animation frames) cannot hang a capture.
  const raf = () => new Promise<void>((r) => { const t = setTimeout(r, 150); requestAnimationFrame(() => { clearTimeout(t); r(); }); });
  const send = (msg: Record<string, unknown>) => { try { void chrome.runtime.sendMessage({ ns: 'pelashot', ...msg }).catch(() => {}); } catch { /* extension reloaded */ } };
  const docEl = () => document.documentElement;
  const root = () => (document.scrollingElement as HTMLElement | null) ?? docEl();

  // ---------- measuring ----------

  function viewportSize(scrollbarsHidden: boolean): { w: number; h: number } {
    if (scrollbarsHidden) return { w: window.innerWidth, h: window.innerHeight };
    const el = document.compatMode === 'CSS1Compat' ? docEl() : document.body ?? docEl();
    return { w: Math.min(window.innerWidth, el.clientWidth || window.innerWidth), h: Math.min(window.innerHeight, el.clientHeight || window.innerHeight) };
  }

  function canScroll(el: HTMLElement): boolean {
    const cs = getComputedStyle(el);
    const y = /(auto|scroll|overlay)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 4;
    const x = /(auto|scroll|overlay)/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 4;
    return y || x;
  }

  function windowScrolls(): boolean {
    const r = root();
    if (r.scrollHeight <= window.innerHeight + 4 && r.scrollWidth <= window.innerWidth + 4) return false;
    if (window.scrollX > 0 || window.scrollY > 0) return true;
    // Height alone lies when overflow is hidden, so nudge the page and see whether it moves.
    window.scrollTo({ left: 2, top: 2, behavior: 'instant' });
    const moved = window.scrollX > 0 || window.scrollY > 0;
    window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    return moved;
  }

  function clientBox(el: HTMLElement): Rect {
    const r = el.getBoundingClientRect();
    return { x: r.left + el.clientLeft, y: r.top + el.clientTop, w: el.clientWidth, h: el.clientHeight };
  }

  function clipToViewport(r: Rect, vp: { w: number; h: number }): Rect {
    const x = Math.max(0, r.x), y = Math.max(0, r.y);
    return { x, y, w: Math.max(0, Math.min(vp.w, r.x + r.w) - x), h: Math.max(0, Math.min(vp.h, r.y + r.h) - y) };
  }

  /** The largest visible element that scrolls vertically, for app-style pages where the window does not. */
  function findInnerScroller(): HTMLElement | null {
    const vp = { w: window.innerWidth, h: window.innerHeight };
    let best: HTMLElement | null = null;
    let bestArea = 0;
    for (const el of document.querySelectorAll<HTMLElement>('body, body *')) {
      if (el.scrollHeight <= el.clientHeight + 4 || el.clientHeight < 50) continue;
      if (!/(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY)) continue;
      const v = clipToViewport(clientBox(el), vp);
      const area = v.w * v.h;
      if (area > bestArea) { best = el; bestArea = area; }
    }
    return best && bestArea >= vp.w * vp.h * 0.15 ? best : null;
  }

  /**
   * Whether most of what shows is something that does its own scrolling: a frame, which is a page
   * of its own, or the canvas an app draws on (a spreadsheet, a map). Scrolling this page, or the
   * panel `scroller` in it, cannot bring more of that into view. A frame or canvas that lies
   * inside the panel does not count, because it moves along when the panel is scrolled.
   */
  function scrollsItself(scroller: HTMLElement | null): 'frame' | 'canvas' | undefined {
    const vp = { w: window.innerWidth, h: window.innerHeight };
    const half = vp.w * vp.h * 0.5;
    let frame = 0, canvas = 0;
    for (const el of document.querySelectorAll<HTMLElement>('iframe, frame, embed, object, canvas')) {
      if (scroller?.contains(el)) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const r = el.getBoundingClientRect();
      const v = clipToViewport({ x: r.left, y: r.top, w: r.width, h: r.height }, vp);
      // An app may draw on several canvases side by side, a frame stands on its own.
      if (el.tagName === 'CANVAS') canvas += v.w * v.h; else frame = Math.max(frame, v.w * v.h);
    }
    return frame >= half ? 'frame' : canvas >= half ? 'canvas' : undefined;
  }

  function scrollableAncestor(el: HTMLElement | null): HTMLElement | null {
    for (let p = el; p && p !== document.body && p !== docEl(); p = p.parentElement) if (canScroll(p)) return p;
    return null;
  }

  function totalSize(): { w: number; h: number } {
    const s = state?.scroller;
    if (s) return { w: s.scrollWidth, h: s.scrollHeight };
    const r = root();
    return { w: Math.max(r.scrollWidth, window.innerWidth), h: Math.max(r.scrollHeight, window.innerHeight) };
  }

  function position(): { x: number; y: number } {
    const s = state?.scroller;
    if (s) return { x: s.scrollLeft + (state?.offset.x ?? 0), y: s.scrollTop + (state?.offset.y ?? 0) };
    return { x: window.scrollX, y: window.scrollY };
  }

  function scrollToPos(x: number, y: number): void {
    const s = state?.scroller;
    if (s) s.scrollTo({ left: x - (state?.offset.x ?? 0), top: y - (state?.offset.y ?? 0), behavior: 'instant' });
    else window.scrollTo({ left: x, top: y, behavior: 'instant' });
  }

  /**
   * Where the page stands and how sharp it is shown, and by how much it could be zoomed in for a
   * sharper capture. The width is asked of the browser's own rule for layouts by width, which
   * knows it to a fraction of a pixel where innerWidth gives a whole number.
   */
  function standing(limits: SharperLimits): { x: number; y: number; dpr: number; factor: number } {
    const here = { x: window.scrollX, y: window.scrollY, dpr: window.devicePixelRatio };
    const r = root();
    const vh = Math.max(1, window.innerHeight), vw = Math.max(1, window.innerWidth);
    // The same questions a full page capture asks of the page before it starts.
    const scrolls = windowScrolls();
    const inner = scrolls ? null : findInnerScroller();
    // An app that draws the page itself (a spreadsheet, a map) shows less of it when it is zoomed
    // in, and nothing here can scroll the rest into view: it is captured as it is.
    if (!scrolls && scrollsItself(inner)) return { ...here, factor: 1 };
    const down = inner ? inner.scrollHeight / Math.max(1, inner.clientHeight) : Math.max(r.scrollHeight, vh) / vh;
    const across = Math.max(1, Math.ceil((r.scrollWidth - 4) / vw));
    const factor = sharperFactor({ wideEnough: (px) => window.matchMedia(`(min-width: ${px}px)`).matches, screens: down * across }, limits);
    return { ...here, factor };
  }

  /** Waits for the pictures in view that are still loading. One that does not make it in time is not waited for again. */
  async function waitForImages(timeout: number): Promise<void> {
    const s = state;
    const vh = window.innerHeight, vw = window.innerWidth;
    const all: HTMLImageElement[] = [...document.images];
    for (const tree of s?.trees ?? []) all.push(...tree.querySelectorAll('img'));
    const pending = all.filter((img) => {
      if (img.complete || !(img.currentSrc || img.src) || s?.slow.has(img)) return false;
      const r = img.getBoundingClientRect();
      return r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw && r.width > 0;
    });
    if (!pending.length) return;
    let late = false;
    await Promise.race([
      sleep(timeout).then(() => { late = true; }),
      Promise.all(pending.map((img) => new Promise<void>((res) => {
        img.addEventListener('load', () => res(), { once: true });
        img.addEventListener('error', () => res(), { once: true });
      }))),
    ]);
    if (late) for (const img of pending) if (!img.complete) s?.slow.add(img);
    await raf();
  }

  // ---------- shadow trees ----------

  // Besides custom elements (a dash in the name), only these elements can carry a shadow tree.
  const HOSTS = new Set(['article', 'aside', 'blockquote', 'div', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'main', 'nav', 'p', 'section', 'span']);

  /** The shadow tree an element carries, if any. A closed one is kept from the page's own scripts, but the browser lets an extension look inside. */
  function treeOf(el: Element): ShadowRoot | null {
    if (el.shadowRoot) return el.shadowRoot;
    const s = state;
    if (s?.bare.has(el) || !(el.localName.includes('-') || HOSTS.has(el.localName))) return null;
    let tree: ShadowRoot | null = null;
    try { tree = chrome.dom?.openOrClosedShadowRoot(el as HTMLElement) ?? null; } catch { /* not an element that can have one */ }
    if (!tree) s?.bare.add(el);
    return tree;
  }

  /** Calls `visit` for every element of the page, inside shadow trees as well, and notes the trees it finds. */
  function eachElement(visit: (el: HTMLElement) => void): void {
    const trees: ShadowRoot[] = [];
    const walk = (root: ParentNode) => {
      for (const el of root.querySelectorAll<HTMLElement>('*')) {
        if (el.hasAttribute(OWN)) continue;
        visit(el);
        const tree = treeOf(el);
        if (tree) { trees.push(tree); walk(tree); }
      }
    };
    walk(document.body ?? docEl());
    if (state) state.trees = trees;
  }

  /** The element around `el` on screen: its parent, or the host of the shadow tree it is in. */
  function parentOf(el: Element): Element | null {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  }

  /** Whether `outer` is `inner` or lies around it, shadow trees included. */
  function holds(outer: Element, inner: Element | null): boolean {
    for (let p = inner; p; p = parentOf(p)) if (p === outer) return true;
    return false;
  }

  /** What stands for `el` in the document itself: `el`, or the outermost host when it is inside a shadow tree. */
  function inDocument(el: Element): Element {
    let e = el;
    for (let root = e.getRootNode(); root instanceof ShadowRoot; root = e.getRootNode()) e = root.host;
    return e;
  }

  // ---------- temporary page changes (all undone in restore) ----------

  // What is done to an element for the length of a capture. In the document itself an attribute
  // and one style sheet do it. That sheet does not reach inside shadow trees, so there the same
  // properties are set on the element directly and the values it had are kept, to be put back.
  type Mark = 'hide' | 'sticky' | 'shown' | 'flowing';
  const ATTR: Record<Mark, string> = { hide: HIDE, sticky: STICKY, shown: SHOWN, flowing: FLOWING };
  const RULES: Record<Mark, [string, string][]> = {
    hide: [['visibility', 'hidden'], ['opacity', '0'], ['pointer-events', 'none']],
    // A sticky element behaves like a normal one here, so it shows once, where it belongs.
    sticky: [['position', 'relative'], ['top', 'auto'], ['right', 'auto'], ['bottom', 'auto'], ['left', 'auto']],
    // Parts the browser would only lay out once they come near the window are laid out from the start, so the page keeps one length.
    shown: [['content-visibility', 'visible']],
    // A page's colour gradient that stays with the window would start over in every frame, with a hard edge at each seam.
    flowing: [['background-attachment', 'scroll']],
  };
  const forced = new Map<HTMLElement, Map<Mark, [string, string, string][]>>();
  /** The style attribute each of those elements had before a property was set here, or null when it had none. */
  const written = new WeakMap<HTMLElement, string | null>();
  let probe: HTMLElement | null = null;

  const marked = (el: HTMLElement, m: Mark) => el.hasAttribute(ATTR[m]) || !!forced.get(el)?.has(m);

  /** Returns true when this changed anything. */
  function mark(el: HTMLElement, m: Mark): boolean {
    if (marked(el, m)) return false;
    if (!(el.getRootNode() instanceof ShadowRoot)) { el.setAttribute(ATTR[m], ''); return true; }
    let mine = forced.get(el);
    if (!mine) { mine = new Map(); forced.set(el, mine); written.set(el, el.getAttribute('style')); }
    mine.set(m, RULES[m].map(([prop]) => [prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]));
    for (const [prop, value] of RULES[m]) el.style.setProperty(prop, value, 'important');
    return true;
  }

  function unmark(el: HTMLElement, m: Mark): void {
    el.removeAttribute(ATTR[m]);
    const mine = forced.get(el);
    const old = mine?.get(m);
    if (!mine || !old) return;
    for (const [prop, value, priority] of old) {
      if (value) el.style.setProperty(prop, value, priority);
      else el.style.removeProperty(prop);
    }
    mine.delete(m);
    if (mine.size) return;
    forced.delete(el);
    // Setting a property makes the browser write the whole attribute again in its own spelling.
    // When the element's style is otherwise what it was, the attribute gets its own text back.
    const was = written.get(el);
    written.delete(el);
    if (was === undefined || el.getAttribute('style') === was) return;
    if (was === null) { if (!el.getAttribute('style')) el.removeAttribute('style'); return; }
    probe ??= document.createElement('div');
    probe.setAttribute('style', was);
    if (probe.style.cssText === el.style.cssText) el.setAttribute('style', was);
  }

  function addStyle(o: PrepareOpts): void {
    document.getElementById(STYLE_ID)?.remove();
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.setAttribute(OWN, '');
    style.textContent = [
      // Jump animations and transitions to their end state so every frame shows the same thing.
      '*,*::before,*::after{transition-duration:0s!important;transition-delay:0s!important;animation-duration:.001s!important;animation-delay:0s!important;animation-iteration-count:1!important;scroll-behavior:auto!important;scroll-snap-type:none!important}',
      o.hideScrollbars ? '*{scrollbar-width:none!important}*::-webkit-scrollbar{display:none!important}' : '',
      ...(Object.keys(RULES) as Mark[]).map((m) => `[${ATTR[m]}]{${RULES[m].map(([prop, value]) => `${prop}:${value}!important`).join(';')}}`),
    ].join('\n');
    (document.head ?? docEl()).appendChild(style);
  }

  /** Whether `el`, or something around it up to `stop`, is pinned to the window. */
  function pinned(el: Element, stop: Element | null = null): boolean {
    for (let p: Element | null = el; p && p !== stop && p !== document.body && p !== docEl(); p = parentOf(p)) {
      const pos = getComputedStyle(p).position;
      if (pos === 'fixed' || pos === 'sticky') return true;
    }
    return false;
  }

  /**
   * Whether a "fixed" element in fact travels with the page. A transform, a filter and a few other
   * properties on something around it make the browser place it inside that, not in the window.
   */
  function movesWithPage(el: Element): boolean {
    for (let p = parentOf(el); p && p !== docEl(); p = parentOf(p)) {
      const cs = getComputedStyle(p);
      if (cs.transform !== 'none' || cs.perspective !== 'none' || cs.filter !== 'none' || cs.translate !== 'none' || cs.rotate !== 'none' || cs.scale !== 'none') return true;
      if ((cs.backdropFilter ?? 'none') !== 'none' || (cs.containerType ?? 'normal') !== 'normal') return true;
      if (/layout|paint|strict|content/.test(cs.contain) || /transform|perspective|filter/.test(cs.willChange)) return true;
    }
    return false;
  }

  /**
   * Says whether a fixed layer that covers the whole window lies behind the page's content (a
   * background, which belongs in every frame) or in front of it (a dialog's backdrop, which shows
   * once), by asking the browser what it paints over what at a few points.
   */
  function layerRole(el: HTMLElement, cs: CSSStyleDeclaration): 'behind' | 'front' | 'unknown' {
    const z = parseInt(cs.zIndex, 10);
    if (z < 0) return 'behind';
    // A layer that takes no clicks is not found when asking what is at a point, so its place in the stacking order has to do.
    if (cs.pointerEvents === 'none') return z > 0 ? 'front' : 'behind';
    const self = inDocument(el);
    const vw = window.innerWidth, vh = window.innerHeight;
    const content = (e: Element) => e !== document.body && e !== docEl() && !e.hasAttribute(OWN) && !self.contains(e) && !e.contains(self) && !pinned(e);
    let above = 0, below = 0;
    for (const fx of [0.2, 0.5, 0.8]) for (const fy of [0.2, 0.5, 0.8]) {
      const stack = document.elementsFromPoint(vw * fx, vh * fy);
      const at = stack.findIndex((e) => e === self || self.contains(e));
      if (at < 0) continue;
      if (stack.slice(0, at).some(content)) above++;
      else if (stack.slice(at + 1).some(content)) below++;
    }
    return above > below ? 'behind' : below > above ? 'front' : 'unknown';
  }

  /**
   * Goes over the whole page once: marks sticky elements and parts that are laid out late, and
   * returns the fixed elements that are showing. A layer over the whole window that cannot be
   * placed yet is left alone until `decide`, when it is taken for a background.
   */
  function scan(decide: boolean): HTMLElement[] {
    const s = state;
    const fixed: HTMLElement[] = [];
    if (!s) return fixed;
    const vw = window.innerWidth, vh = window.innerHeight;
    const faint: State['faint'] = [];
    eachElement((el) => {
      if (marked(el, 'hide')) return;
      const cs = getComputedStyle(el);
      if (cs.contentVisibility === 'auto') mark(el, 'shown');
      if (!s.opts.hideFixed) return;
      if ((cs.visibility === 'hidden' || Number(cs.opacity) < 0.1) && cs.display !== 'none' && cs.position !== 'fixed') {
        const r = el.getBoundingClientRect();
        if (r.width >= 8 && r.height >= 8 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw) faint.push({ el, top: r.top });
      }
      if (cs.position === 'sticky') { mark(el, 'sticky'); return; }
      if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden') return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) return;
      if (s.scroller && holds(el, s.scroller)) return;
      if (picked && s.opts.mode === 'element' && (holds(el, picked) || holds(picked, el))) return;
      if (movesWithPage(el)) return;
      if (r.width >= vw * 0.95 && r.height >= vh * 0.95) {
        if (s.backdrops.has(el)) return;
        let role = layerRole(el, cs);
        if (role === 'unknown' && decide) role = 'behind';
        if (role === 'behind') s.backdrops.add(el);
        if (role !== 'front') return;
      }
      if (s.scroller) {
        const v = s.view;
        if (r.right <= v.x || r.left >= v.x + v.w || r.bottom <= v.y || r.top >= v.y + v.h) return;
      }
      fixed.push(el);
    });
    s.faint = faint;
    return fixed;
  }

  /**
   * How much of the bottom of the view holds something that is laid out but not showing yet, the
   * way parts that fade in while scrolling are until they are far enough inside the window. The
   * next frame should show that much again, because there it will have appeared. Things that are
   * just as unseen higher up in the window are hidden for another reason, and do not count.
   */
  function waitingBand(s: State): number {
    const v = s.view;
    const bottom = v.y + v.h, zone = bottom - v.h * 0.3;
    const kind = (el: Element) => `${el.localName}.${typeof el.className === 'string' ? el.className : ''}`;
    const higher = new Set<string>();
    for (const f of s.faint) if (f.top < zone) higher.add(kind(f.el));
    let top = bottom;
    for (const f of s.faint) if (f.top >= zone && f.top < top && !higher.has(kind(f.el)) && !pinned(f.el, s.scroller)) top = f.top;
    return top < bottom ? Math.min(Math.ceil(bottom - top) + 4, Math.round(v.h * 0.3)) : 0;
  }

  const isFooter = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return r.bottom >= window.innerHeight - 2 && r.top > window.innerHeight * 0.5;
  };

  /**
   * Hides the pinned elements that should not be in the frame being taken and says what is left
   * showing. Returns `changed` when something was hidden or shown that the browser has yet to paint.
   */
  function settlePinned(s: State): { showing: HTMLElement[]; footerTop?: number; changed: boolean } {
    const fixed = scan(s.hiding);
    const showing: HTMLElement[] = [];
    let changed = false;
    let footerTop = Infinity;
    if (!s.opts.hideFixed) return { showing, changed };
    if (s.opts.footerAtBottom && !s.scroller) {
      // Bottom-pinned bars are held back until the last frame so they land at the very bottom.
      for (const el of fixed) if (isFooter(el)) s.footers.add(el);
      for (const el of s.footers) {
        if (!el.isConnected) continue;
        if (!s.last) { changed = mark(el, 'hide') || changed; continue; }
        if (marked(el, 'hide')) { unmark(el, 'hide'); changed = true; }
        const r = el.getBoundingClientRect();
        if (r.height > 0) footerTop = Math.min(footerTop, r.top);
      }
    }
    for (const el of fixed) {
      if (s.footers.has(el)) continue;
      if (s.hiding) changed = mark(el, 'hide') || changed;
      else showing.push(el);
    }
    return { showing, changed, footerTop: footerTop === Infinity ? undefined : Math.max(0, footerTop) };
  }

  function restore(): void {
    clearTimeout(watchdog);
    seen = new Map();
    cleanupPicker?.();
    document.getElementById(STYLE_ID)?.remove();
    for (const [el, mine] of [...forced]) for (const m of [...mine.keys()]) unmark(el, m);
    for (const attr of Object.values(ATTR)) for (const el of document.querySelectorAll(`[${attr}]`)) el.removeAttribute(attr);
    hideOverlay(true);
    const s = state;
    state = null;
    if (!s) return;
    for (const el of s.lazy) el.loading = 'lazy';
    if (s.scroller && s.savedScroller) s.scroller.scrollTo({ left: s.savedScroller.x, top: s.savedScroller.y, behavior: 'instant' });
    window.scrollTo({ left: s.savedWindow.x, top: s.savedWindow.y, behavior: 'instant' });
  }

  /** If the extension goes quiet mid-capture (worker stopped, extension reloaded), put the page back. */
  function armWatchdog(): void {
    clearTimeout(watchdog);
    watchdog = window.setTimeout(restore, 20000);
  }

  // ---------- progress overlay ----------

  function showOverlay(text: string): void {
    if (!overlay) {
      const host = document.createElement('div');
      host.setAttribute(OWN, '');
      host.style.cssText = 'all:initial;position:fixed;top:12px;right:12px;z-index:2147483647;';
      const shadow = host.attachShadow({ mode: 'closed' });
      const box = document.createElement('div');
      box.style.cssText = 'font:500 13px/1.3 system-ui,sans-serif;color:#fbfae6;background:rgba(69,37,96,.96);border:1px solid #f8df8d;padding:9px 14px;border-radius:999px;box-shadow:0 4px 16px rgba(0,0,0,.3);display:flex;gap:10px;align-items:center;white-space:nowrap';
      const label = document.createElement('span');
      const hint = document.createElement('span');
      hint.textContent = 'Esc to cancel';
      hint.style.cssText = 'color:#f8df8d;font-weight:400';
      box.append(label, hint);
      shadow.append(box);
      overlay = { host, label };
    }
    overlay.label.textContent = text;
    overlay.host.style.display = '';
    if (!overlay.host.isConnected) docEl().appendChild(overlay.host);
  }

  function hideOverlay(remove = false): void {
    if (!overlay) return;
    overlay.host.style.display = 'none';
    if (remove) { overlay.host.remove(); overlay = null; }
  }

  /** A short message that goes away by itself: where a file was saved, or why a capture failed. */
  let toastHost: HTMLElement | null = null;
  let toastTimer: number | undefined;
  function hideToast(): void {
    clearTimeout(toastTimer);
    toastHost?.remove();
    toastHost = null;
  }
  function showToast(text: string, problem: boolean): void {
    hideToast();
    const host = document.createElement('div');
    host.setAttribute(OWN, '');
    host.style.cssText = 'all:initial;position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:none;';
    const box = document.createElement('div');
    box.setAttribute('role', 'status');
    box.style.cssText = `font:500 13px/1.35 system-ui,sans-serif;color:#fbfae6;background:${problem ? 'rgba(127,29,29,.97)' : 'rgba(69,37,96,.96)'};border:1px solid #f8df8d;padding:9px 14px;border-radius:16px;box-shadow:0 4px 16px rgba(0,0,0,.3);max-width:min(420px,80vw);`;
    box.textContent = text;
    host.attachShadow({ mode: 'closed' }).append(box);
    docEl().appendChild(host);
    toastHost = host;
    toastTimer = window.setTimeout(hideToast, problem ? 7000 : 3500);
  }

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !(state || overlay || cleanupPicker)) return;
    e.stopPropagation();
    e.preventDefault();
    cleanupPicker?.();
    send({ type: 'cancel' });
  }, true);

  // ---------- capture steps ----------

  function newState(opts: PrepareOpts, scrolling: boolean): State {
    return {
      opts, scrolling, scroller: null, offset: { x: 0, y: 0 }, view: { x: 0, y: 0, w: 0, h: 0 }, overlap: 0,
      savedWindow: { x: window.scrollX, y: window.scrollY }, savedScroller: null, lazy: [], footers: new Set(), frames: 0,
      trees: [], bare: new WeakSet(), backdrops: new WeakSet(), slow: new WeakSet(), faint: [],
      shift: 0, anchors: [], anchorHeight: 0, want: { x: 0, y: 0 }, hiding: false, last: false,
    };
  }

  async function prepare(opts: PrepareOpts): Promise<PageInfo> {
    if (state) restore();
    hideToast();
    const target = opts.mode === 'element' || opts.mode === 'scrollarea' ? picked : null;
    const vp0 = viewportSize(false);

    // An element or region that already fits on screen is captured as is: nothing on the page changes.
    if (opts.mode === 'element' && target && !canScroll(target)) {
      let r = target.getBoundingClientRect();
      if (r.height <= vp0.h && r.width <= vp0.w) {
        const one = newState(opts, false);
        const anc = scrollableAncestor(target.parentElement);
        one.scroller = anc;
        one.savedScroller = anc ? { x: anc.scrollLeft, y: anc.scrollTop } : null;
        if (r.top < 0 || r.left < 0 || r.bottom > vp0.h || r.right > vp0.w) {
          target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
          await raf(); await raf();
          r = target.getBoundingClientRect();
        }
        one.view = clipToViewport({ x: r.left, y: r.top, w: r.width, h: r.height }, vp0);
        state = one;
        armWatchdog();
        return { kind: 'grid', cap: { w: window.innerWidth, h: window.innerHeight }, view: one.view, total: { w: one.view.w, h: one.view.h }, crop: { x: 0, y: 0, w: one.view.w, h: one.view.h }, single: true, pos: { x: 0, y: 0 }, overlap: 0 };
      }
    }
    if (opts.mode === 'region' && opts.crop) {
      const c = opts.crop;
      if (c.y >= window.scrollY && c.y + c.h <= window.scrollY + vp0.h && c.x >= window.scrollX && c.x + c.w <= window.scrollX + vp0.w) {
        const one = newState(opts, false);
        one.view = { x: 0, y: 0, ...vp0 };
        state = one;
        armWatchdog();
        return { kind: 'grid', cap: { w: window.innerWidth, h: window.innerHeight }, view: one.view, total: totalSize(), crop: c, single: true, pos: position(), overlap: 0 };
      }
    }

    const s = newState(opts, true);
    state = s;
    armWatchdog();
    addStyle(opts);
    // The first look over the page: parts that are laid out late get their full size now, and the shadow trees are found.
    scan(false);
    const lazy: (HTMLImageElement | HTMLIFrameElement)[] = [];
    for (const root of [document, ...s.trees]) lazy.push(...root.querySelectorAll<HTMLImageElement | HTMLIFrameElement>('img[loading="lazy"], iframe[loading="lazy"]'));
    for (const el of lazy) { el.loading = 'eager'; s.lazy.push(el); }
    await raf();
    if (state !== s) throw new Error(STOPPED);

    // Decide what scrolls.
    let kind: PageInfo['kind'] = 'grid';
    let scroller: HTMLElement | null = null;
    let elementCrop: HTMLElement | null = null;
    let own: PageInfo['own'];
    if (opts.mode === 'full') {
      if (!windowScrolls()) { scroller = findInnerScroller(); if (scroller) kind = 'inner'; own = scrollsItself(scroller); }
    } else if (opts.mode === 'scrollarea') {
      scroller = target && canScroll(target) ? target : scrollableAncestor(target);
      if (scroller) kind = 'inner';
    } else if (opts.mode === 'element' && target) {
      if (canScroll(target)) scroller = target;
      else { scroller = scrollableAncestor(target.parentElement); elementCrop = target; }
    }
    s.scroller = scroller;
    if (scroller) s.savedScroller = { x: scroller.scrollLeft, y: scroller.scrollTop };

    // Only a plain gradient: a photo fixed behind the page would be blown up to the page's full length.
    if (!scroller) for (const el of [docEl(), document.body]) {
      if (!el) continue;
      const cs = getComputedStyle(el);
      if (/fixed/.test(cs.backgroundAttachment) && /gradient\(/.test(cs.backgroundImage) && !/url\(|image-set\(/.test(cs.backgroundImage)) mark(el, 'flowing');
    }

    const vp = viewportSize(opts.hideScrollbars);
    if (scroller) {
      if (opts.mode === 'element') {
        scroller.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
        await raf();
        if (state !== s) throw new Error(STOPPED);
      }
      const box = clientBox(scroller);
      s.view = clipToViewport(box, vp);
      s.offset = { x: s.view.x - box.x, y: s.view.y - box.y };
    } else {
      s.view = { x: 0, y: 0, w: vp.w, h: vp.h };
    }
    // Frames overlap a little and the lower frame supplies the shared band: what has only just
    // scrolled into view may not have finished appearing. With pinned elements left in every
    // frame there is nothing to gain from that, so frames then meet edge to edge. So do the
    // frames of a low box: a band of a few pixels shows nothing new, and a low box that holds
    // a lot already needs many frames.
    const share = Math.round(Math.min(80, s.view.h * 0.08));
    s.overlap = opts.hideFixed && share >= MIN_OVERLAP ? share : 0;

    let crop: Rect | undefined = opts.crop;
    if (elementCrop) {
      const r = elementCrop.getBoundingClientRect();
      const base = scroller ? clientBox(scroller) : { x: 0, y: 0 };
      const origin = scroller ? { x: scroller.scrollLeft, y: scroller.scrollTop } : { x: window.scrollX, y: window.scrollY };
      crop = { x: r.left - base.x + origin.x, y: r.top - base.y + origin.y, w: r.width, h: r.height };
    }

    if (opts.mode === 'full' || opts.mode === 'scrollarea' || (opts.mode === 'element' && !elementCrop)) await prescroll(s);
    else scrollToPos(crop?.x ?? 0, crop?.y ?? 0);
    if (state !== s) throw new Error(STOPPED);

    const total = totalSize();
    if (!crop) crop = { x: 0, y: 0, w: total.w, h: total.h };
    const x = Math.max(0, crop.x), y = Math.max(0, crop.y);
    crop = { x, y, w: Math.min(crop.x + crop.w, total.w) - x, h: Math.min(crop.y + crop.h, total.h) - y };
    return { kind, cap: { w: window.innerWidth, h: window.innerHeight }, view: s.view, total, crop, single: false, pos: position(), overlap: s.overlap, own };
  }

  /** Runs down the page once so lazy content loads, then returns to the top. */
  async function prescroll(s: State): Promise<void> {
    const o = s.opts;
    const started = performance.now();
    const budget = o.infinite ? o.maxSeconds * 1000 : 4000;
    const limit = o.infinite ? o.maxHeight : totalSize().h;
    const step = Math.max(50, s.view.h);
    let y = 0;
    for (;;) {
      if (state !== s) return;
      if (performance.now() - started > budget) break;
      showOverlay(o.infinite ? `Loading more content… ${Math.round(totalSize().h)} px` : 'Preparing page…');
      const end = Math.min(totalSize().h, limit);
      if (y + s.view.h >= end) {
        if (!o.infinite || totalSize().h >= limit) break;
        // At the bottom of a feed: give it a moment to load the next batch.
        const before = totalSize().h;
        let grew = false;
        for (let i = 0; i < 25 && !grew && performance.now() - started < budget; i++) {
          await sleep(100);
          if (state !== s) return;
          scrollToPos(0, totalSize().h);
          grew = totalSize().h > before + 4;
        }
        if (!grew) break;
        continue;
      }
      y = Math.min(y + step, end - s.view.h);
      scrollToPos(0, y);
      // Two frames at each stop, so the page gets to see every screenful: what waits to be seen before it loads is seen.
      if (o.infinite) await sleep(80); else { await raf(); await raf(); }
      if (state !== s) return;
      armWatchdog();
    }
    scrollToPos(0, 0);
    await raf(); await raf();
    await waitForImages(2000);
  }

  // ---------- following content that moves between frames ----------

  /** Where the view is in the finished picture: its scroll position, corrected for content that has moved. */
  function place(s: State): { x: number; y: number } {
    const p = position();
    return { x: p.x, y: p.y + s.shift };
  }

  function placedTotal(s: State): { w: number; h: number } {
    const t = totalSize();
    return { w: t.w, h: t.h + s.shift };
  }

  /** Something cheap that changes when an element is given other content, as a row of a recycled list is. */
  function signature(el: Element): string {
    const r = el.getBoundingClientRect();
    const text = el.childElementCount ? '' : (el.firstChild?.nodeValue ?? '').slice(0, 40);
    return `${el.localName}|${Math.round(r.width)}x${Math.round(r.height)}|${el.childElementCount}|${text}|${(el as HTMLImageElement).currentSrc ?? ''}`;
  }

  function anchorable(el: Element, s: State): boolean {
    if (el === document.body || el === docEl() || el.hasAttribute(OWN)) return false;
    if (s.scroller && (el === s.scroller || !s.scroller.contains(el))) return false;
    return !pinned(el, s.scroller);
  }

  /**
   * Notes a few elements on the line where this frame will hand over to the next, and where they
   * are in the document. After the next scroll they tell whether the content has moved.
   */
  function noteAnchors(s: State, lap: number): void {
    const v = s.view;
    const seam = v.y + v.h - lap;
    const at = position().y;
    const found = new Map<Element, Anchor>();
    for (const dy of [-22, -12, -4, 4, 12]) {
      const y = seam + dy;
      if (y <= v.y || y >= v.y + v.h) continue;
      for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const el = document.elementsFromPoint(v.x + v.w * fx, y).find((e) => anchorable(e, s));
        if (el && !found.has(el)) found.set(el, { el, doc: el.getBoundingClientRect().top + at, sig: signature(el) });
      }
    }
    s.anchors = [...found.values()];
    s.anchorHeight = totalSize().h;
  }

  /**
   * How far the content at the last seam has moved in the document since it was noted: positive is
   * down. 0 when it has not moved, or when the anchors do not agree well enough to say.
   */
  function drift(s: State): number {
    const at = position().y;
    const moved: number[] = [];
    const live: Anchor[] = [];
    for (const a of s.anchors) {
      if (!a.el.isConnected || !anchorable(a.el, s) || signature(a.el) !== a.sig) continue;
      live.push(a);
      moved.push(a.el.getBoundingClientRect().top + at - a.doc);
    }
    let best = 0, votes = 0;
    for (const m of moved) {
      const n = moved.filter((o) => Math.abs(o - m) <= 1).length;
      if (n > votes) { votes = n; best = m; }
    }
    const height = totalSize().h;
    // Three in five must agree. A lone witness is believed only when the page's length changed by the same amount.
    if (Math.abs(best) < 1 || votes * 5 < moved.length * 3 || (votes === 1 && Math.abs(height - s.anchorHeight - best) > 2)) best = 0;
    // From here on the anchors are measured from where they are now.
    s.anchors = live;
    for (const a of live) a.doc = a.el.getBoundingClientRect().top + at;
    s.anchorHeight = height;
    return best;
  }

  /**
   * Takes in any move of the content since the last frame and brings the view back to where this
   * frame should start. Returns true if it had to scroll.
   */
  async function follow(s: State): Promise<boolean> {
    let scrolled = false;
    for (let i = 0; i < 3; i++) {
      s.shift -= drift(s);
      if (Math.abs(s.want.y - place(s).y) < 1) break;
      const before = position().y;
      scrollToPos(s.want.x, s.want.y - s.shift);
      await raf(); await raf();
      if (state !== s) throw new Error(STOPPED);
      // The page will not go there: it is at its top or its end.
      if (Math.abs(position().y - before) < 1) break;
      scrolled = true;
    }
    return scrolled;
  }

  async function goto(msg: { x: number; y: number; hide: boolean; progress: number; end: number }): Promise<GotoResult> {
    const s = state;
    if (!s) throw new Error('Capture is not active on this page');
    armWatchdog();
    showOverlay(`Capturing… ${Math.round(msg.progress * 100)}%`);
    s.want = { x: msg.x, y: msg.y };
    s.hiding = msg.hide;
    scrollToPos(msg.x, msg.y - s.shift);
    await raf(); await raf();
    if (s.opts.settle > 0) await sleep(s.opts.settle);
    await waitForImages(1500);
    if (state !== s) throw new Error(STOPPED);
    await follow(s);
    const pos = place(s);
    const total = placedTotal(s);
    s.last = pos.y + s.view.h >= Math.min(msg.end, total.h) - 1;
    const { footerTop } = settlePinned(s);
    s.frames++;
    return { x: pos.x, y: pos.y, total, footerTop };
  }

  /**
   * The last look before a frame is taken. By now the page has stood still for a moment, so
   * pictures that only then began to load are waited for, content that moved late is followed,
   * and pinned elements that turned up late are dealt with. Says where the frame ended up.
   */
  async function beforeShot(frame: number, text: boolean): Promise<ShotReady> {
    armWatchdog(); hideOverlay(); hideToast();
    await raf(); await raf();
    const s = state;
    let ready: ShotReady = { ok: true };
    if (s?.scrolling) {
      // Only the time spent waiting on the page is reported as such: the rest is work that the next frame will need as well.
      const t = performance.now();
      await waitForImages(1000);
      if (state !== s) throw new Error(STOPPED);
      const scrolled = await follow(s);
      let waited = performance.now() - t;
      const { showing, changed } = settlePinned(s);
      if (scrolled || changed) { const t2 = performance.now(); await raf(); await raf(); waited += performance.now() - t2; }
      if (state !== s) throw new Error(STOPPED);
      // How much of its bottom this frame leaves to the next: the usual band, or more when
      // something there has yet to appear. A pinned element that shows in that band is only in
      // this frame and would be cut in two, so then the frame keeps all of itself.
      let lap = s.opts.hideFixed ? Math.max(s.overlap, waitingBand(s)) : 0;
      const band = s.view.y + s.view.h - lap;
      if (lap > 0 && showing.some((el) => el.getBoundingClientRect().bottom > band)) lap = 0;
      noteAnchors(s, lap);
      const pos = place(s);
      ready = { ok: true, x: pos.x, y: pos.y, total: placedTotal(s), lap, waited: Math.round(waited) };
    }
    if (text) noteText(frame);
    return ready;
  }

  /** After the first frame is taken: hide what should only appear once. */
  function afterFrame(): void {
    const s = state;
    if (!s?.scrolling || !s.opts.hideFixed) return;
    for (const el of scan(false)) if (!s.footers.has(el)) mark(el, 'hide');
  }

  /** Notes the text showing right now, for the frame about to be taken. Never lets a capture fail. */
  function noteText(frame: number): void {
    if (frame === 0) seen = new Map();
    try { seen.set(frame, seeText(OWN)); } catch (e) { console.warn('PelaShot could not read the text of this page', e); }
  }

  /** Places what was seen in each frame where that frame's pixels went, in reading order. */
  function textLayer(ops: DrawOp[], scale: number, size: { w: number; h: number }): TextLayer | null {
    const all = new Set<Node>();
    for (const s of seen.values()) for (const n of s.nodes) all.add(n);
    const order = readingOrder(all, OWN);
    const frames = new Map<number, FrameText>();
    let last = 0;
    let partial = false;
    for (const index of [...seen.keys()].sort((a, b) => a - b)) {
      const s = seen.get(index)!;
      partial ||= s.partial;
      const keys = s.nodes.map((node, i) => {
        const at = order.get(node);
        // A node the page has since removed keeps its place right after the word before it.
        last = at === undefined ? last + 0.001 : at * 1e7 + s.offsets[i];
        return last;
      });
      frames.set(index, { words: s.words, keys, links: s.links });
    }
    seen = new Map();
    const layer = mapFrames(frames, ops, scale, size);
    if (partial) layer.partial = true;
    return layer.words.length || layer.links.length ? layer : null;
  }

  async function countdown(n: number): Promise<void> {
    if (n <= 0) { hideOverlay(true); await raf(); await raf(); return; }
    showOverlay(`Capturing in ${n}…`);
    if (overlay) overlay.host.style.pointerEvents = 'none';
    // The next tick is a second away; if none comes, the countdown is taken down like any stalled capture.
    armWatchdog();
  }

  // ---------- pickers ----------

  function pickerHost(): { host: HTMLElement; shadow: ShadowRoot } {
    const host = document.createElement('div');
    host.setAttribute(OWN, '');
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'closed' });
    docEl().appendChild(host);
    return { host, shadow };
  }
  const LABEL_CSS = 'position:fixed;font:500 12px/1.3 system-ui,sans-serif;color:#fbfae6;background:rgba(69,37,96,.96);border:1px solid #f8df8d;padding:5px 10px;border-radius:999px;white-space:nowrap;pointer-events:none;';

  /** Drag a rectangle; dragging past the top or bottom edge scrolls the page so it can be taller than the screen. */
  function pickRegion(opts: Record<string, unknown>): void {
    cleanupPicker?.();
    const { host, shadow } = pickerHost();
    host.style.cursor = 'crosshair';
    const dim = document.createElement('div');
    dim.style.cssText = 'position:fixed;inset:0;background:rgba(43,22,64,.3);';
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;display:none;border:2px solid #f8df8d;outline:1px solid #452560;box-shadow:0 0 0 100000px rgba(43,22,64,.4);';
    const label = document.createElement('div');
    label.style.cssText = LABEL_CSS + 'left:50%;top:14px;transform:translateX(-50%);';
    label.textContent = 'Drag to select an area. Drag past the bottom edge to scroll. Esc to cancel.';
    shadow.append(dim, box, label);
    let start: { x: number; y: number } | null = null;
    let last = { x: 0, y: 0 };
    let timer = 0;
    const rect = (): Rect => {
      const ex = last.x + window.scrollX, ey = last.y + window.scrollY;
      return { x: Math.min(start!.x, ex), y: Math.min(start!.y, ey), w: Math.abs(ex - start!.x), h: Math.abs(ey - start!.y) };
    };
    const update = () => {
      if (!start) return;
      const r = rect();
      dim.style.display = 'none';
      box.style.display = 'block';
      box.style.left = `${r.x - window.scrollX}px`; box.style.top = `${r.y - window.scrollY}px`;
      box.style.width = `${r.w}px`; box.style.height = `${r.h}px`;
      label.textContent = `${Math.round(r.w)} × ${Math.round(r.h)}`;
    };
    const autoScroll = () => {
      if (!start) return;
      const edge = 30;
      const dy = last.y > window.innerHeight - edge ? 24 : last.y < edge ? -24 : 0;
      const dx = last.x > window.innerWidth - edge ? 24 : last.x < edge ? -24 : 0;
      if (dx || dy) { window.scrollBy({ left: dx, top: dy, behavior: 'instant' }); update(); }
    };
    host.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      host.setPointerCapture(e.pointerId);
      start = { x: e.clientX + window.scrollX, y: e.clientY + window.scrollY };
      last = { x: e.clientX, y: e.clientY };
      timer = window.setInterval(autoScroll, 30);
      update();
    });
    host.addEventListener('pointermove', (e) => { last = { x: e.clientX, y: e.clientY }; update(); });
    host.addEventListener('pointerup', () => {
      if (!start) return;
      const r = rect();
      cleanupPicker?.();
      if (r.w < 5 || r.h < 5) { send({ type: 'cancel' }); return; }
      requestAnimationFrame(() => send({ type: 'picked', mode: 'region', opts: { ...opts, crop: r } }));
    });
    cleanupPicker = () => { clearInterval(timer); host.remove(); cleanupPicker = null; };
  }

  /** Hover to highlight an element, arrow keys to step to its parent or back, click to choose it. */
  function pickElement(mode: 'element' | 'scrollarea', opts: Record<string, unknown>): void {
    cleanupPicker?.();
    const { host, shadow } = pickerHost();
    host.style.pointerEvents = 'none';
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;display:none;outline:2px solid #452560;box-shadow:inset 0 0 0 2px #f8df8d;background:rgba(248,223,141,.22);pointer-events:none;';
    const label = document.createElement('div');
    // Until the pointer is over something, the label sits at the top and says what to do.
    label.style.cssText = LABEL_CSS + 'left:50%;top:14px;transform:translateX(-50%);';
    label.textContent = mode === 'element' ? 'Point at the part of the page you want and click. Esc to cancel.' : 'Point at the part of the page that scrolls and click. Esc to cancel.';
    shadow.append(box, label);
    let current: HTMLElement | null = null;
    const trail: HTMLElement[] = [];
    const show = () => {
      if (!current) return;
      const r = current.getBoundingClientRect();
      box.style.display = 'block';
      box.style.left = `${r.left}px`; box.style.top = `${r.top}px`; box.style.width = `${r.width}px`; box.style.height = `${r.height}px`;
      const cls = typeof current.className === 'string' && current.className.trim() ? `.${current.className.trim().split(/\s+/)[0]}` : '';
      const name = current.tagName.toLowerCase() + (current.id ? `#${current.id}` : cls);
      const full = mode === 'element' ? `${Math.round(Math.max(r.width, current.scrollWidth))} × ${Math.round(Math.max(r.height, current.scrollHeight))}` : 'scroll area';
      label.textContent = `${name}  ${full}  ·  ↑ parent  ↓ child  ·  click to ${mode === 'element' ? 'capture' : 'choose'}  ·  Esc`;
      label.style.transform = 'none';
      label.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - 420))}px`;
      label.style.top = `${r.top > 34 ? r.top - 30 : Math.min(window.innerHeight - 30, r.bottom + 6)}px`;
    };
    const set = (el: HTMLElement | null) => { if (el && el !== current && !el.hasAttribute(OWN)) { current = el; show(); } };
    let leaf: HTMLElement | null = null;
    const onMove = (e: MouseEvent) => {
      const under = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      // Small mouse movements over the same element keep a parent chosen with the arrow keys.
      if (under === leaf) return;
      leaf = under;
      trail.length = 0;
      set(under);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowUp' && current?.parentElement && current !== document.body) { trail.push(current); set(current.parentElement); }
      else if (e.key === 'ArrowDown' && trail.length) set(trail.pop()!);
      else if (e.key === 'Enter' && current) choose();
      else return;
      e.preventDefault(); e.stopPropagation();
    };
    const choose = () => {
      picked = current;
      cleanupPicker?.();
      if (!picked) { send({ type: 'cancel' }); return; }
      requestAnimationFrame(() => send({ type: 'picked', mode, opts }));
    };
    const swallow = (e: Event) => {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.type === 'click') choose();
    };
    const events = ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu'];
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', show, true);
    for (const t of events) window.addEventListener(t, swallow, true);
    cleanupPicker = () => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', show, true);
      for (const t of events) window.removeEventListener(t, swallow, true);
      host.remove();
      cleanupPicker = null;
    };
  }

  async function handle(msg: { type: string } & Record<string, unknown>): Promise<unknown> {
    switch (msg.type) {
      // The built-in PDF viewer lets this script in, but shows the document in a part of the page no extension can reach.
      case 'ping': return { ok: true, pdf: document.contentType === 'application/pdf' };
      case 'metrics': return { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio };
      case 'standing': return standing(msg.limits as SharperLimits);
      case 'moveTo': window.scrollTo({ left: Number(msg.x) || 0, top: Number(msg.y) || 0, behavior: 'instant' }); return { ok: true };
      case 'prepare': return prepare(msg.opts as PrepareOpts);
      case 'goto': return goto(msg as never);
      case 'beforeShot': return beforeShot(Number(msg.frame) || 0, !!msg.text);
      case 'text': return { layer: textLayer(msg.ops as DrawOp[], msg.scale as number, msg.size as { w: number; h: number }) };
      case 'afterShot': afterFrame(); return { ok: true };
      case 'countdown': await countdown(msg.n as number); return { ok: true };
      case 'status': showOverlay(String(msg.text)); return { ok: true };
      case 'toast': showToast(String(msg.text), !!msg.problem); return { ok: true };
      case 'pick':
        if (msg.mode === 'region') pickRegion(msg.opts as Record<string, unknown>);
        else pickElement(msg.mode as 'element' | 'scrollarea', msg.opts as Record<string, unknown>);
        return { ok: true };
      case 'restore': restore(); return { ok: true };
      default: return undefined;
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
    if (!msg || msg.ns !== 'pelashot' || msg.target !== 'content') return;
    handle(msg).then(respond, (e) => respond({ error: String(e?.message ?? e) }));
    return true;
  });
})();
