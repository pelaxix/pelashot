// Service worker: starts captures from the popup, shortcuts and context menu, drives the
// scroll-and-capture loop, and hands frames to the offscreen document for stitching.
import { clearFrames, deleteCapture, deleteFrames, getCapture, getFrame, kvSet, listCaptures, newId, putFrame, updateCapture } from './shared/db';
import { domainOf } from './shared/filename';
import { Follower, followOps } from './shared/follow';
import { FOLLOW_GAP_TITLE, FOLLOW_HINT, FOLLOW_LOST_TITLE, FOLLOW_TITLE, followNotice, ownScrollNotice, type FollowEnd } from './shared/followwords';
import { downloadUrls, nextCounter } from './shared/save';
import { gridOps, gridPositions, innerOps, nextPos, type GridFrame } from './shared/plan';
import { applyRetention } from './shared/retention';
import { isRefusal, noCapture, visibleOnlyNotice, type Reach } from './shared/protected';
import { getSettings, onSettingsChanged, type Settings } from './shared/settings';
import type { SharperLimits } from './shared/sharper';
import { textKey, type TextLayer } from './shared/textlayer';
import type { Batch, BatchItem, CaptureAbout, CaptureRecord, DrawOp, GotoResult, Mode, PageInfo, Rect, ShotReady } from './shared/types';
import { parseUrls } from './shared/urls';

interface StartOpts { delay?: number; infinite?: boolean; crop?: Rect; picked?: boolean; quiet?: boolean }
interface Run {
  captureId: string; tabId: number; windowId: number; cancelled: boolean; reason?: string;
  /**
   * Set when PelaShot is to follow someone's scrolling: `done` once they said that is all, `away`
   * when the tab is no longer the one in front. `began` and `over` say whether pictures are being
   * taken, `kept` and `tracking` how that is going: the panel in the menu shows those.
   */
  follow?: { done: boolean; away?: boolean; began?: boolean; over?: boolean; kept: number; tracking: boolean; gaps: number };
}

const NS = 'pelashot';
/** Why a capture ended, when its tab began to load another page. */
const NAVIGATED = 'The page navigated away';
// The worker can be stopped at any time, so nothing that must outlive it is kept in variables.
// These two only describe work that is running right now inside this worker: if the worker goes,
// the capture goes with it, and recover() below tidies up from the note left in session storage.
let run: Run | null = null;
let lastShot = 0;
/** How the last capture that did not finish came to an end: stopped by someone, or failed. */
let lastEnd: { cancelled?: string; error?: string; at?: number } = {};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class Cancelled extends Error {}

// ---------- talking to the page ----------

async function toTab<T>(tabId: number, type: string, extra: Record<string, unknown> = {}): Promise<T> {
  const res = await chrome.tabs.sendMessage(tabId, { ns: NS, target: 'content', type, ...extra }, { frameId: 0 });
  if (res && typeof res === 'object' && 'error' in res) throw new Error(String((res as { error: unknown }).error));
  return res as T;
}

/**
 * Puts PelaShot's script into the tab and says how far it reaches there: 'closed' when the
 * browser allows no script on the page, 'pdf' when the page is the built-in PDF viewer, where
 * the script runs (it can show messages and a region frame) but has nothing to scroll or point at.
 */
async function inject(tabId: number): Promise<{ reach: Reach; refusal?: string }> {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    const there = await toTab<{ pdf?: boolean }>(tabId, 'ping');
    return { reach: there?.pdf ? 'pdf' : 'open' };
  } catch (e) {
    // The browser's own words say what it is protecting, which its hidden address cannot.
    return { reach: 'closed', refusal: String((e as Error)?.message ?? e) };
  }
}

// ---------- taking frames ----------

/** captureVisibleTab is limited to 2 calls a second; space calls out and back off if Chrome still objects. */
/**
 * The browser allows about two pictures of a tab per second; this waits until the next one may
 * be taken, less `lead` milliseconds for work that still has to be done before it.
 */
async function pace(r: Run, lead = 0): Promise<void> {
  const wait = lastShot + 520 - lead - Date.now();
  if (wait > 0) await sleep(wait);
  if (r.cancelled) throw new Cancelled();
}

async function shoot(r: Run, index: number): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    await pace(r);
    try {
      lastShot = Date.now();
      const dataUrl = await chrome.tabs.captureVisibleTab(r.windowId, { format: 'png' });
      const blob = await (await fetch(dataUrl)).blob();
      await putFrame({ captureId: r.captureId, index, blob });
      return;
    } catch (e) {
      const text = String((e as Error)?.message ?? e);
      if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/.test(text) && attempt < 6) { await sleep(300 * (attempt + 1)); continue; }
      throw e;
    }
  }
}

interface Snap { blob: Blob; px: Uint32Array; w: number; h: number }

/** Takes a picture of the tab and reads its pixels, for "Follow my scrolling", which looks at every picture it takes. */
async function snap(r: Run): Promise<Snap> {
  for (let attempt = 0; ; attempt++) {
    await pace(r);
    try {
      lastShot = Date.now();
      const dataUrl = await chrome.tabs.captureVisibleTab(r.windowId, { format: 'png' });
      const blob = await (await fetch(dataUrl)).blob();
      const bmp = await createImageBitmap(blob);
      const w = bmp.width, h = bmp.height;
      const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      const data = ctx.getImageData(0, 0, w, h).data;
      return { blob, px: new Uint32Array(data.buffer, data.byteOffset, w * h), w, h };
    } catch (e) {
      const text = String((e as Error)?.message ?? e);
      if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/.test(text) && attempt < 6) { await sleep(300 * (attempt + 1)); continue; }
      throw e;
    }
  }
}

async function frameSize(captureId: string): Promise<{ w: number; h: number }> {
  const rec = await getFrame(captureId, 0);
  if (!rec) throw new Error('The first frame is missing');
  const bmp = await createImageBitmap(rec.blob);
  const dims = { w: bmp.width, h: bmp.height };
  bmp.close();
  return dims;
}

async function hasOffscreen(): Promise<boolean> {
  return (await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] })).length > 0;
}

/** Only one offscreen document may exist, so two callers must never both try to create it. */
let creating: Promise<void> | null = null;
async function ensureOffscreen(): Promise<void> {
  if (creating) return creating;
  if (await hasOffscreen()) return;
  creating ??= chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: [chrome.offscreen.Reason.BLOBS, chrome.offscreen.Reason.CLIPBOARD],
    justification: 'Stitch captured frames into one image and prepare files for saving.',
  }).catch((e) => {
    // A document left over from before this worker restarted is as good as a new one.
    if (!/single offscreen/i.test(String(e))) throw e;
  }).finally(() => { creating = null; });
  return creating;
}

async function offscreen<T>(type: string, extra: Record<string, unknown> = {}): Promise<T> {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ ns: NS, target: 'offscreen', type, ...extra });
  if (res && typeof res === 'object' && 'error' in res) throw new Error(String((res as { error: unknown }).error));
  return res as T;
}

// ---------- the capture flow ----------

async function setBadge(text: string, title?: string, colour = text === '!' ? '#dc2626' : '#452560'): Promise<void> {
  await chrome.action.setBadgeBackgroundColor({ color: colour });
  await chrome.action.setBadgeText({ text });
  await chrome.action.setTitle({ title: title ?? 'PelaShot' });
}

// ---------- sharper captures ----------

/** A tab that is zoomed in for a sharper capture, and what to put back afterwards. */
interface Zoomed {
  tabId: number;
  /** The tab's zoom before and during the capture: 1 is 100%. */
  was: number; to: number;
  /** Whether the tab's zoom was the one kept for its site, as it usually is, or its own. */
  scope: 'per-origin' | 'per-tab';
  /** Where the page stood, and how many screen dots it showed to a px. */
  x: number; y: number; dpr: number;
}

/**
 * The note that a tab is zoomed in. It is kept where it outlives this worker and a reload of the
 * extension, so the tab is put back by whatever runs next (see recover).
 */
const ZOOM_NOTE = 'zoomed';

/** Waits until the page shows this many screen dots to a px, which is how it tells that its zoom has changed. */
async function zoomArrived(tabId: number, dpr: number): Promise<boolean> {
  for (let n = 0; n < 60; n++) {
    const m = await toTab<{ dpr: number }>(tabId, 'metrics').catch(() => null);
    if (m && Math.abs(m.dpr - dpr) < 0.01 * dpr) return true;
    await sleep(50);
  }
  return false;
}

/**
 * Zooms the tab in for a sharper capture and says what to put back afterwards. Null when the page
 * is to be captured as it is: its window is too narrow or the page too long (see sharperFactor),
 * or something else has the tab's zoom in hand.
 */
async function zoomIn(tabId: number, s: Settings): Promise<Zoomed | null> {
  let z: Zoomed | null = null;
  try {
    const zoom = await chrome.tabs.getZoomSettings(tabId);
    // The browser's PDF viewer and some extensions look after a tab's zoom themselves.
    if (zoom.mode !== 'automatic') return null;
    const was = await chrome.tabs.getZoom(tabId);
    const limits: SharperLimits = { zoom: was, seconds: s.maxCaptureSeconds, pause: s.settleDelay };
    const at = await toTab<{ x: number; y: number; dpr: number; factor: number }>(tabId, 'standing', { limits });
    if (!(at.factor > 1)) return null;
    z = { tabId, was, to: was * at.factor, scope: zoom.scope === 'per-tab' ? 'per-tab' : 'per-origin', x: at.x, y: at.y, dpr: at.dpr };
    await chrome.storage.local.set({ [ZOOM_NOTE]: z });
    // Only this tab is zoomed in. The zoom the browser keeps for the site is left alone.
    await chrome.tabs.setZoomSettings(tabId, { scope: 'per-tab' });
    await chrome.tabs.setZoom(tabId, z.to);
    if (!(await zoomArrived(tabId, at.dpr * at.factor))) throw new Error('The page did not take the zoom');
    // The page lays itself out again for its new width, and what it does about that by itself gets a moment too.
    await sleep(Math.max(400, 2 * s.settleDelay));
    return z;
  } catch {
    if (z) await zoomBack(z);
    return null;
  }
}

/**
 * Puts a tab back as it was before it was zoomed in: its zoom, whose zoom that is, and where the
 * page stood. `leaving` says the tab may be on its way to another page.
 *
 * The order matters. A tab that has its own zoom and is handed back to the zoom kept for its site
 * gives its zoom to the site if none is kept for it, so the tab is zoomed out first.
 */
async function zoomBack(z: Zoomed, leaving = false): Promise<void> {
  try {
    // The browser takes a tab's own zoom away when the tab arrives at another page, and shows the
    // zoom it keeps for that site. A zoom set after that would be kept for that site, so a tab
    // that is on its way is given time to arrive, or to give up going, and is then looked at.
    for (let n = 0; leaving && n < 30 && (await chrome.tabs.get(z.tabId)).status === 'loading'; n++) await sleep(100);
    if ((await chrome.tabs.getZoomSettings(z.tabId)).scope === 'per-tab') {
      await chrome.tabs.setZoom(z.tabId, z.was);
      if (z.scope === 'per-origin') await chrome.tabs.setZoomSettings(z.tabId, { scope: 'per-origin' });
      if (await zoomArrived(z.tabId, z.dpr)) await toTab(z.tabId, 'moveTo', { x: z.x, y: z.y });
    }
  } catch { /* The tab is gone, and its zoom with it. */ }
  await chrome.storage.local.remove(ZOOM_NOTE).catch(() => {});
}

export async function startCapture(tabId: number, mode: Mode, opts: StartOpts = {}): Promise<string | null> {
  await recovered;
  // While PelaShot follows someone's scrolling, whatever is asked of it means "that is all": a
  // click on the toolbar button, a shortcut, the right-click menu.
  if (run?.follow) { run.follow.done = true; return null; }
  lastEnd = {};
  if (run) {
    if (run.tabId === tabId) return null;
    cancel('Another capture was started');
    await sleep(50);
  }
  const tab = await chrome.tabs.get(tabId);
  const settings = await getSettings();
  // Region, element and scroll-area captures start with a pick on the page; the page reports back
  // with a "picked" message, which lands here again with opts.picked set. A region can be framed
  // over the PDF viewer as well; where nothing can be picked, the capture below takes what is visible.
  const picking = (mode === 'region' || mode === 'element' || mode === 'scrollarea') && !opts.picked;
  if (picking) {
    const { reach } = await inject(tabId);
    if (reach === 'open' || (reach === 'pdf' && mode === 'region')) { await toTab(tabId, 'pick', { mode, opts }); return null; }
  }
  const r: Run = { captureId: newId(), tabId, windowId: tab.windowId, cancelled: false };
  if (mode === 'follow') r.follow = { done: false, kept: 0, tracking: true, gaps: 0 };
  run = r;
  await chrome.storage.session.set({ active: { captureId: r.captureId, tabId } });
  let injected = false;
  let zoomed: Zoomed | null = null;
  let result: string | null = null;
  try {
    await setBadge('…');
    const { reach, refusal } = await inject(tabId);
    injected = reach !== 'closed';
    // Only what is on screen can be had from a page that cannot be scrolled. A region already framed on the PDF viewer is the exception.
    // Following needs nothing from the page but pictures of it, so it works on any page.
    const following = mode === 'follow';
    const visibleOnly = !following && mode !== 'visible' && (reach === 'closed' || (reach === 'pdf' && !(mode === 'region' && opts.picked)));
    // A part of the page was asked for and could not be picked on it: the editor opens ready to cut it out.
    const cropInstead = visibleOnly && picking && mode !== 'scrollarea';
    // A sharper capture zooms the page in first. That comes before any countdown, so whatever is
    // opened on the page during the countdown is still open when its picture is taken.
    if (settings.sharper && mode === 'full' && !opts.infinite && reach === 'open') zoomed = await zoomIn(tabId, settings);
    if (opts.delay && opts.delay > 0) {
      for (let n = opts.delay; n > 0; n--) {
        // Asked to end before it began: there is nothing to keep.
        if (r.cancelled || r.follow?.done) throw new Cancelled();
        if (injected) await toTab(tabId, 'countdown', { n }).catch(() => {});
        else await setBadge(String(n));
        await sleep(1000);
      }
      if (injected) await toTab(tabId, 'countdown', { n: 0 }).catch(() => {});
    }
    if (r.cancelled) throw new Cancelled();

    let notice: string | undefined;
    let job: { ops: DrawOp[]; scale: number; size: { w: number; h: number } };
    if (following) {
      const out = await captureFollowing(r, injected);
      job = out.job;
      notice = out.notice;
    } else if (mode === 'visible' || visibleOnly) {
      if (visibleOnly) notice = visibleOnlyNotice(tab.url, reach, refusal);
      // The whole page was asked for, and there is a way to get it.
      if (visibleOnly && (mode === 'full' || mode === 'scrollarea')) notice += ` ${FOLLOW_HINT}`;
      job = await captureVisible(r, injected, settings.captureText);
    } else {
      const out = await captureScrolling(r, mode, opts, settings, !!zoomed);
      job = out.job;
      notice = out.notice;
    }
    // The page tells where the words and links it showed in each frame ended up in the final image.
    let layer: TextLayer | null = null;
    if (injected && settings.captureText && !following) layer = (await toTab<{ layer: TextLayer | null }>(tabId, 'text', { ops: job.ops, scale: job.scale, size: job.size }).catch(() => null))?.layer ?? null;
    if (injected) await toTab(tabId, 'restore').catch(() => {});
    injected = false;
    if (zoomed) { const z = zoomed; zoomed = null; await zoomBack(z); }
    if (layer) await kvSet(textKey(r.captureId), layer);

    // The offscreen document stitches the frames and stores the finished capture in one step.
    const about: CaptureAbout = {
      id: r.captureId,
      url: tab.url ?? '',
      title: tab.title ?? '',
      domain: domainOf(tab.url ?? ''),
      mode: visibleOnly ? 'visible' : opts.infinite ? 'infinite' : mode,
      createdAt: Date.now(),
      scale: job.scale,
      notice,
      text: layer ? { words: layer.words.length, links: layer.links.length, partial: layer.partial } : undefined,
    };
    const record = await offscreen<CaptureRecord>('stitch', { job: { captureId: r.captureId, ...job }, about });
    await deleteFrames(r.captureId);
    void applyRetention(settings.retentionDays).catch(() => {});
    result = r.captureId;
    await setBadge('');
    if (!opts.quiet) await afterCapture(record, tab, settings, cropInstead);
  } catch (e) {
    if (injected) await toTab(tabId, 'restore').catch(() => {});
    if (zoomed) { const z = zoomed; zoomed = null; await zoomBack(z, r.reason === NAVIGATED); }
    await deleteCapture(r.captureId).catch(() => {});
    if (e instanceof Cancelled || r.cancelled) { lastEnd = { cancelled: r.reason ?? 'Cancelled', at: Date.now() }; await setBadge(''); }
    else {
      const raw = String((e as Error)?.message ?? e);
      // The browser refusing a page is not a fault in PelaShot: it is said in plain words and kept out of the error log.
      const refused = isRefusal(raw);
      // A file on the computer is refused until PelaShot is allowed to open files, so that is said while it is not.
      const why = refused ? noCapture(tab.url, await chrome.extension.isAllowedFileSchemeAccess().catch(() => true)) : raw;
      lastEnd = { error: why, at: Date.now() };
      if (!refused) console.error('Capture failed', e);
      await setBadge('!', refused ? `PelaShot: ${why}` : `PelaShot: capture failed. ${why}`);
      await say(tabId, refused ? why : `PelaShot could not capture this page. ${why}`, true);
    }
  } finally {
    if (run === r) run = null;
    await chrome.storage.session.remove('active');
  }
  return result;
}

/**
 * While PelaShot follows someone's scrolling, a click on its toolbar button ends that. So the
 * button shows the sign everyone knows for it, a white square on red, in place of its own picture.
 */
async function stopSign(on: boolean): Promise<void> {
  if (!on) { await chrome.action.setIcon({ path: chrome.runtime.getManifest().action!.default_icon as Record<string, string> }); return; }
  const imageData: Record<string, ImageData> = {};
  for (const size of [16, 32, 48]) {
    const c = new OffscreenCanvas(size, size).getContext('2d')!;
    c.fillStyle = '#dc2626';
    c.beginPath(); c.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#ffffff';
    const side = Math.round(size * 0.42);
    c.beginPath(); c.roundRect((size - side) / 2, (size - side) / 2, side, side, size * 0.07); c.fill();
    imageData[size] = c.getImageData(0, 0, size, size);
  }
  await chrome.action.setIcon({ imageData });
}

/** How long PelaShot follows at most, how many pictures it joins, and how wide a picture may get (a canvas has a longest side). */
const FOLLOW_MINUTES = 15, FOLLOW_KEPT = 300, FOLLOW_SIDE = 30000;
const GAP_COLOUR = '#b45309';

/**
 * "Follow my scrolling": the person scrolls, PelaShot takes a picture about twice a second and
 * joins them by what they show (see shared/follow.ts). Nothing on the page is touched, so this
 * also works where no script may run, and inside frames that belong to other sites. It ends when
 * something else is asked of PelaShot: startCapture sets `done` then, and one last picture is taken.
 */
async function captureFollowing(r: Run, injected: boolean) {
  const state = r.follow!;
  const metrics = injected ? await toTab<{ w: number }>(r.tabId, 'metrics').catch(() => null) : null;
  const f = new Follower();
  const started = Date.now();
  let held: Blob | null = null;
  let first: Snap | null = null;
  let end: FollowEnd | undefined;
  // The click that ends it has to reach PelaShot instead of opening the menu, and the button shows that it ends something.
  await chrome.action.setPopup({ popup: '' });
  await stopSign(true).catch(() => {});
  state.began = true;
  try {
    for (let last = false; !last; ) {
      // The picture taken now is the last one if the person has said that is all.
      last = state.done;
      if (state.away) { end = 'switched'; break; }
      let shot: Snap;
      try {
        shot = await snap(r);
      } catch (e) {
        // With nothing kept yet this is a page that may not be captured at all, which is said the usual way.
        if (e instanceof Cancelled || !f.kept) throw e;
        end = 'refused';
        break;
      }
      // A picture taken while another tab came to the front may show that tab.
      if (state.away || !(await chrome.tabs.get(r.tabId).catch(() => null))?.active) { end = 'switched'; break; }
      first ??= shot;
      const step = f.add(shot.px, shot.w, shot.h);
      for (const s of step.store) await putFrame({ captureId: r.captureId, index: s.index, blob: s.which === 'held' ? held! : shot.blob });
      held = step.hold ? shot.blob : null;
      state.kept = f.kept;
      state.tracking = step.tracking;
      state.gaps = Math.max(0, f.parts - 1);
      // The count on the button turns amber for as long as the picture has a gap, and into a red "!" while PelaShot has lost track.
      if (!step.tracking) await setBadge('!', FOLLOW_LOST_TITLE);
      else if (state.gaps) await setBadge(String(f.kept), FOLLOW_GAP_TITLE, GAP_COLOUR);
      else await setBadge(String(f.kept), FOLLOW_TITLE);
      if (Date.now() - started > FOLLOW_MINUTES * 60_000) { end = 'time'; break; }
      if (f.kept >= FOLLOW_KEPT) { end = 'many'; break; }
      if (f.direction === 'x' && f.length > FOLLOW_SIDE) { end = 'wide'; break; }
    }
  } finally {
    state.over = true;
    await applyIconAction().catch(() => {});
    await stopSign(false).catch(() => {});
  }
  if (!first) throw new Cancelled();
  await setBadge('…');
  // What was set aside when another tab came to the front may be a picture of that tab.
  if (end === 'switched') f.drop();
  const done = f.finish();
  if (done.store !== null && held) await putFrame({ captureId: r.captureId, index: done.store, blob: held });
  const scale = metrics && metrics.w > 0 ? first.w / metrics.w : 1;
  const notice = followNotice({ kept: f.kept, parts: f.parts, unsure: f.unsure, resized: f.resized, end, maxKept: FOLLOW_KEPT, maxMinutes: FOLLOW_MINUTES });
  return { job: { ...followOps(done.plan, scale), scale }, notice };
}

async function captureVisible(r: Run, injected: boolean, text: boolean) {
  let metrics: { w: number; h: number } | null = null;
  if (injected) {
    metrics = await toTab<{ w: number; h: number }>(r.tabId, 'metrics').catch(() => null);
    await pace(r);
    await toTab(r.tabId, 'beforeShot', { frame: 0, text }).catch(() => {});
  }
  await shoot(r, 0);
  const dims = await frameSize(r.captureId);
  const scale = metrics && metrics.w > 0 ? dims.w / metrics.w : 1;
  const size = { w: dims.w / scale, h: dims.h / scale };
  return { ops: [{ frame: 0, sx: 0, sy: 0, sw: size.w, sh: size.h, dx: 0, dy: 0 }], scale, size };
}

async function captureScrolling(r: Run, mode: Mode, opts: StartOpts, s: Settings, sharper = false) {
  const tabId = r.tabId;
  const started = Date.now();
  const info = await toTab<PageInfo>(tabId, 'prepare', {
    opts: {
      mode,
      hideScrollbars: s.hideScrollbars && mode !== 'region',
      hideFixed: s.hideFixed,
      footerAtBottom: s.footerAtBottom && mode === 'full',
      settle: s.settleDelay,
      infinite: !!opts.infinite,
      maxHeight: s.infiniteMaxHeight,
      maxSeconds: s.infiniteMaxSeconds,
      crop: opts.crop,
    },
  });
  if (r.cancelled) throw new Cancelled();
  let notice: string | undefined;
  let scale = 1;
  const measure = async () => {
    const dims = await frameSize(r.captureId);
    scale = dims.w / info.cap.w;
  };

  if (info.single) {
    await pace(r);
    await toTab(tabId, 'beforeShot', { frame: 0, text: s.captureText });
    await shoot(r, 0);
    await measure();
    const ops = gridOps([{ x: info.pos.x, y: info.pos.y, row: 0, col: 0 }], info.view, info.crop);
    return { job: { ops, scale, size: { w: info.crop.w, h: info.crop.h } }, notice };
  }

  // Frames overlap a little and the lower one supplies the shared band (see rowStarts in plan.ts).
  const overlap = info.overlap;
  // Whole-page captures follow the page when its length changes; cropped ones have a fixed target.
  const whole = mode === 'full' || mode === 'scrollarea';
  const heightCap = opts.infinite ? s.infiniteMaxHeight : Infinity;
  let end = whole ? Math.min(info.total.h, heightCap) : info.crop.y + info.crop.h;
  // A page that is not endless may still get longer while it is captured, because parts of it
  // only take their full height once they have been seen. That is followed. What tells such a
  // page from an endless one is that it stops: so once a frame has shown the end of the page, the
  // page may grow by three more screens, and in all to three times its length (eight screens for
  // a short page). Past that the capture stops where the page last ended, with a word about Endless page.
  const growthCap = info.total.h + Math.max(2 * info.total.h, 8 * info.view.h);
  let lastTotalH = info.total.h;
  let endSeenAt: number | undefined;
  let outgrown = false;
  const measured = (at: number, totalH: number) => {
    const known = Math.min(lastTotalH, totalH);
    if (endSeenAt === undefined && at + info.view.h >= known - 2) endSeenAt = known;
    lastTotalH = totalH;
    if (!whole) return;
    if (opts.infinite) { end = Math.min(totalH, heightCap); return; }
    if (totalH <= end) { end = totalH; outgrown = false; return; }
    if (totalH > growthCap || (endSeenAt !== undefined && totalH > endSeenAt + 3 * info.view.h)) outgrown = true;
    else end = totalH;
  };
  const xs = info.kind === 'inner' ? [info.pos.x] : gridPositions(info.total.w, info.view.w, info.crop.x, info.crop.x + info.crop.w);
  const frames: GridFrame[] = [];
  const hideFromStart = !whole;
  let y: number | null = Math.max(0, Math.min(info.crop.y, Math.max(0, info.total.h - info.view.h)));
  let row = 0;
  let rowStart = -Infinity;
  let ready = 0;
  while (y !== null) {
    // How much of this row the next one shows again: as much as any of its frames asks for, and
    // nothing if one of them has to keep its bottom edge.
    const laps: number[] = [];
    for (let col = 0; col < xs.length; col++) {
      if (r.cancelled) throw new Cancelled();
      const index = frames.length;
      const progress = Math.min(0.99, (y - info.crop.y + (col / xs.length) * info.view.h) / Math.max(1, end - info.crop.y));
      const g: GotoResult = await toTab<GotoResult>(tabId, 'goto', { x: xs[col], y, hide: hideFromStart || index > 0, progress, end });
      measured(g.y, g.total.h);
      // The page takes a last look at itself just before its picture is taken, and notes its
      // words then, so the two match even on a page that keeps changing. That look takes about as
      // long as it did for the frame before, so it starts that much ahead of the moment the next
      // picture is allowed.
      await pace(r, ready);
      const t = Date.now();
      const b = await toTab<ShotReady>(tabId, 'beforeShot', { frame: index, text: s.captureText });
      ready = Math.max(0, Date.now() - t - (b.waited ?? 0));
      // If the page moved once more in the meantime, the frame is where the page says it is now.
      const at = { x: b.x ?? g.x, y: b.y ?? g.y };
      if (b.total) measured(at.y, b.total.h);
      await shoot(r, index);
      if (index === 0) { await measure(); await toTab(tabId, 'afterShot').catch(() => {}); }
      const keepTop: number | undefined = g.footerTop !== undefined ? at.y + g.footerTop : undefined;
      frames.push({ x: at.x, y: at.y, row, col, keepTop });
      laps.push(b.lap ?? overlap);
    }
    const lap = laps.includes(0) ? 0 : Math.max(...laps);
    for (const f of frames) if (f.row === row) f.lap = lap;
    if (Date.now() - started > s.maxCaptureSeconds * 1000) {
      notice = `Stopped at the ${s.maxCaptureSeconds} second limit, so the bottom of the page is missing. You can raise the limit in Settings.`;
      if (sharper) notice += ' A sharper capture takes longer, and that can be switched off there too.';
      end = Math.min(end, frames[frames.length - 1].y + info.view.h);
      break;
    }
    const reached: number = frames[frames.length - 1].y;
    // If the page did not get any further than the row before, it has no more to show.
    if (row > 0 && reached <= rowStart + 1) break;
    rowStart = reached;
    y = nextPos(reached, info.view.h, end, Math.max(0, lastTotalH - info.view.h), lap);
    row++;
  }
  const lastY = frames[frames.length - 1].y;
  end = Math.min(end, lastY + info.view.h);
  if (opts.infinite && lastTotalH > heightCap) notice ??= `Stopped at the ${heightCap} px limit for endless pages. You can raise it in Settings.`;
  // A page that leaves its scrolling to an app inside it gave no more than what was on the screen.
  if (info.own) notice ??= ownScrollNotice(info.own);
  if (outgrown) notice ??= `This page kept getting longer while it was captured, so the picture stops at ${Math.round(end)} px. Endless page in the menu follows a page that loads more as you scroll.`;

  if (info.kind === 'inner') {
    const { ops, size } = innerOps(frames.map((f) => ({ y: f.y, lap: f.lap })), info.cap, info.view, end, overlap);
    return { job: { ops, scale, size }, notice };
  }
  const crop: Rect = whole ? { x: 0, y: 0, w: info.crop.w, h: end } : info.crop;
  return { job: { ops: gridOps(frames, info.view, crop, overlap), scale, size: { w: crop.w, h: crop.h } }, notice };
}

function cancel(reason: string): void {
  if (!run) return;
  run.cancelled = true;
  run.reason = reason;
}

// ---------- after a capture ----------

/**
 * What happens to a finished capture: the editor opens, or it is saved straight away. With `crop`
 * the editor opens whatever Settings says, ready to cut out a part, because a part was asked for
 * on a page where nothing could be picked.
 */
async function afterCapture(record: CaptureRecord, tab: chrome.tabs.Tab, s: Settings, crop = false): Promise<void> {
  if (s.afterCapture === 'editor' || crop) {
    await chrome.tabs.create({ url: chrome.runtime.getURL(`editor.html?id=${record.id}${crop ? '&crop=1' : ''}`), index: tab.index + 1, openerTabId: tab.id, windowId: tab.windowId });
    return;
  }
  const done = await saveCapture(record, s);
  if (record.notice) await setBadge('!', `PelaShot: ${record.notice}`);
  // Nothing opens in this mode, so say on the page where the file went (the browser shows its own "Save as" window).
  if (tab.id && !(s.saveAs && !done.folder)) await say(tab.id, `${savedWhere(done, s)}${record.notice ? ` ${record.notice}` : ''}`, false);
}

function savedWhere(d: Delivered, s: Settings): string {
  const what = d.files.length > 1 ? `Saved ${d.files.length} files` : 'Saved';
  return d.folder ? `${what} to the folder "${d.folder}".` : `${what} to Downloads${s.subfolder ? `/${s.subfolder}` : ''}.`;
}

/** A short message on the page itself, for captures started from the shortcut or the right-click menu. */
async function say(tabId: number, text: string, problem: boolean): Promise<void> {
  await toTab(tabId, 'toast', { text, problem }).catch(() => {});
}

interface Delivered { folder?: string; files: { url?: string; name: string }[] }

/** Files the offscreen document could not write to a chosen folder come back as URLs to download. */
async function finishDelivery(d: Delivered, s: Settings): Promise<Delivered> {
  const pending = d.files.filter((f) => f.url);
  if (!pending.length) return d;
  try {
    await downloadUrls(pending.map((f) => f.url!), pending.map((f) => f.name), s);
  } finally {
    // The browser has the data once a download has started. The offscreen document lets go of it a
    // little later on its own clock, so nothing here depends on this worker staying awake.
    await offscreen('revoke', { urls: pending.map((f) => f.url) }).catch(() => {});
  }
  return d;
}

/** Saves a capture in the default format, to the chosen folder if there is one, else to Downloads. */
export async function saveCapture(record: CaptureRecord, s: Settings): Promise<Delivered> {
  return finishDelivery(await offscreen<Delivered>('save', { id: record.id, settings: s, n: await nextCounter() }), s);
}

// ---------- entry points ----------

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function launch(mode: Mode, tab: chrome.tabs.Tab | undefined, opts: StartOpts = {}): Promise<void> {
  tab ??= await activeTab();
  if (!tab?.id) return;
  await startCapture(tab.id, mode, opts);
}

/** Runs work started by a click, shortcut or message so that a failure is reported, never left unhandled. */
function guard(what: string, work: Promise<unknown>): void {
  work.catch(async (e) => {
    console.error(`PelaShot: ${what} failed`, e);
    await setBadge('!', `PelaShot: ${what} failed. ${String((e as Error)?.message ?? e)}`).catch(() => {});
  });
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!msg || msg.ns !== NS || msg.target) return;
  if (msg.type === 'cancel') { cancel('Cancelled'); respond({ ok: true }); return; }
  if (msg.type === 'picked' && sender.tab?.id) { guard('capture', startCapture(sender.tab.id, msg.mode, { ...msg.opts, picked: true })); respond({ ok: true }); return; }
  // The rest is only ever asked for by PelaShot's own pages. The script that runs inside a web
  // page sends nothing but the two messages above, so anything else from there is not ours.
  if (!sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  if (msg.type === 'alltabs') { guard('capturing all tabs', captureAllTabs(msg.windowId)); respond({ ok: true }); return; }
  if (msg.type === 'edits') {
    // The editor is being closed with a change it may not get to write itself.
    if (typeof msg.id === 'string' && msg.edits && typeof msg.edits === 'object') guard('saving the last change', updateCapture(msg.id, (c) => { c.edits = msg.edits; }));
    respond({ ok: true });
    return;
  }
  if (msg.type === 'urls') {
    if (listBusy) { respond({ error: 'A list is already being captured.' }); return; }
    // The list page has read the addresses already. Reading them again here keeps to web pages and to the limit whoever asks.
    const { urls } = parseUrls(Array.isArray(msg.urls) ? msg.urls.filter((u: unknown) => typeof u === 'string').join('\n') : '');
    if (!urls.length) { respond({ error: 'There is no web address on the list.' }); return; }
    guard('capturing the list', captureUrls(urls, sender.tab));
    respond({ ok: true });
    return;
  }
  // The panel the menu shows while PelaShot follows someone's scrolling asks how that is going, and says when it is enough.
  if (msg.type === 'following') {
    const f = run?.follow;
    respond(f ? { state: f.over ? 'ending' : f.began ? 'on' : 'starting', kept: f.kept, tracking: f.tracking, gaps: f.gaps } : { state: 'none', error: lastEnd.error, cancelled: lastEnd.cancelled, at: lastEnd.at });
    return;
  }
  if (msg.type === 'done') { if (run?.follow) run.follow.done = true; respond({ ok: true }); return; }
  if (msg.type === 'start') {
    const tabId: number | undefined = msg.tabId ?? sender.tab?.id;
    const work = (async () => {
      const id = tabId ?? (await activeTab())?.id;
      return id ? startCapture(id, msg.mode, msg.opts ?? {}) : null;
    })();
    guard('capture', work);
    // Tests wait for the finished capture; everyone else just needs to know it was accepted.
    if (!msg.wait) { respond({ ok: true }); return; }
    work.then((id) => respond(id ? { id } : { id: null, error: lastEnd.error, cancelled: lastEnd.cancelled }), () => respond({ id: null }));
    return true;
  }
});

/** Captures every tab in a window, one after another, then saves them all. Needs the optional tabs and host access. */
async function captureAllTabs(windowId?: number): Promise<void> {
  await recovered;
  const s = await getSettings();
  const win = windowId ?? (await chrome.windows.getLastFocused()).id!;
  const tabs = await chrome.tabs.query({ windowId: win });
  const original = tabs.find((t) => t.active);
  const records: CaptureRecord[] = [];
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    if (!tab.id) continue;
    await setBadge(`${i + 1}/${tabs.length}`);
    await chrome.tabs.update(tab.id, { active: true });
    // Give a sleeping or freshly shown tab a moment to load and paint.
    for (let n = 0; n < 40; n++) {
      const t = await chrome.tabs.get(tab.id).catch(() => null);
      if (!t || t.status === 'complete') break;
      await sleep(250);
    }
    await sleep(400);
    const id = await startCapture(tab.id, s.allTabsMode, { quiet: true });
    const rec = id ? await getCapture(id) : undefined;
    if (rec) records.push(rec);
  }
  if (original?.id) await chrome.tabs.update(original.id, { active: true }).catch(() => {});
  await setBadge('');
  if (!records.length) return;
  await saveMany(records, s, 'alltabs');
  await chrome.tabs.create({ url: chrome.runtime.getURL('history.html'), windowId: win });
}

/**
 * Saves several captures the way Settings says: a file each, one PDF with a page (or pages) per
 * capture, or not at all. Returns a sentence saying where they went, empty when nothing was saved.
 */
async function saveMany(records: CaptureRecord[], s: Settings, label: string): Promise<string> {
  if (!records.length || s.allTabsOutput === 'history') return '';
  const place = (d: Delivered) => (d.folder ? `the folder "${d.folder}"` : `Downloads${s.subfolder ? `/${s.subfolder}` : ''}`);
  if (s.allTabsOutput === 'pdf') {
    const d = await finishDelivery(await offscreen<Delivered>('pdf', { ids: records.map((r) => r.id), settings: s, n: await nextCounter(), label }), s);
    return `Saved one PDF to ${place(d)}.`;
  }
  // "Ask where to save each time" would mean a question for every file, so here nothing is asked.
  const quiet = { ...s, saveAs: false };
  let files = 0;
  let where = '';
  for (const rec of records) {
    const d = await saveCapture(rec, quiet);
    files += d.files.length;
    where = place(d);
  }
  return `Saved ${files} file${files === 1 ? '' : 's'} to ${where}.`;
}

// ---------- a list of addresses ----------

let listBusy = false;

/** Settles with the work's result, or with undefined if it takes longer than `ms`. */
function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * Waits for a freshly opened tab to load, then gives the page `settle` seconds more. All the
 * while it checks that the tab is still there and still in front, since a tab cannot be
 * captured otherwise: 'gone' and 'away' say that it is not.
 */
async function waitForPage(tabId: number, settle: number): Promise<'ready' | 'slow' | 'gone' | 'away'> {
  const started = Date.now();
  let slow = false;
  for (;;) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return 'gone';
    if (!t.active) return 'away';
    if (t.status === 'complete') break;
    if (Date.now() - started > 45_000) { slow = true; break; }
    await sleep(250);
  }
  const until = Date.now() + settle * 1000;
  while (Date.now() < until) {
    await sleep(Math.min(500, until - Date.now()));
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return 'gone';
    if (!t.active) return 'away';
  }
  return slow ? 'slow' : 'ready';
}

/**
 * Whether the tab shows a page at all: 'no' when the browser is showing its own "this site
 * can't be reached" page instead, 'stuck' when the page does not answer (a message box that
 * someone has to click away, for one).
 */
async function pageThere(tabId: number): Promise<'yes' | 'no' | 'stuck'> {
  try {
    const res = await within(chrome.scripting.executeScript({ target: { tabId }, func: () => true }), 15_000);
    return res === undefined ? 'stuck' : 'yes';
  } catch (e) {
    // Pages that extensions may not touch are still pages: the capture itself says what it could not do there.
    return /error page/i.test(String((e as Error)?.message ?? e)) ? 'no' : 'yes';
  }
}

/**
 * Captures a list of addresses: each one is opened in a tab of its own next to the page that
 * asked, captured and closed again. Needs the optional access to all sites, which that page
 * asks for. Progress goes to session storage, where the page reads it.
 */
async function captureUrls(urls: string[], from?: chrome.tabs.Tab): Promise<void> {
  if (listBusy) return;
  listBusy = true;
  const batch: Batch = { items: urls.map((url): BatchItem => ({ url, state: 'waiting' })), running: true };
  const publish = () => chrome.storage.session.set({ batch });
  const records: CaptureRecord[] = [];
  let windowId: number | undefined;
  try {
    await recovered;
    await publish();
    const s = await getSettings();
    windowId = from?.windowId ?? (await chrome.windows.getLastFocused()).id;
    for (let i = 0; i < batch.items.length && !batch.stopped; i++) {
      const item = batch.items[i];
      await setBadge(`${i + 1}/${batch.items.length}`);
      item.state = 'loading';
      await publish();
      const home = from?.id ? await chrome.tabs.get(from.id).catch(() => null) : null;
      let tab: chrome.tabs.Tab;
      try {
        tab = await chrome.tabs.create({ url: item.url, active: true, windowId, index: home ? home.index + 1 : undefined });
      } catch (e) {
        item.state = 'failed';
        item.note = `This address could not be opened. ${String((e as Error)?.message ?? e)}`;
        continue;
      }
      const tabId = tab.id!;
      try {
        const loaded = await waitForPage(tabId, s.batchDelay);
        if (loaded === 'gone' || loaded === 'away') {
          item.state = 'waiting';
          batch.stopped = loaded === 'gone' ? 'The tab being captured was closed, so the list stopped there.' : 'You switched to another tab, so the list stopped there.';
          break;
        }
        const there = await pageThere(tabId);
        if (there !== 'yes') {
          item.state = 'failed';
          item.note = there === 'no' ? 'The page could not be loaded.' : 'The page did not respond.';
          continue;
        }
        item.state = 'capturing';
        await publish();
        lastEnd = {};
        const work = startCapture(tabId, s.allTabsMode, { quiet: true });
        let id = await within(work, (s.maxCaptureSeconds + 45) * 1000);
        if (id === undefined) {
          // Closing the tab ends whatever the page was stuck on, and with it the capture.
          await chrome.tabs.remove(tabId).catch(() => {});
          await work.catch(() => null);
          id = null;
          lastEnd = { error: 'The page did not respond.' };
        }
        const rec = id ? await getCapture(id) : undefined;
        if (rec) {
          records.push(rec);
          item.state = 'done';
          item.id = rec.id;
          item.note = [loaded === 'slow' ? 'The page was still loading after 45 seconds.' : '', rec.notice ?? ''].filter(Boolean).join(' ') || undefined;
        } else if (lastEnd.cancelled && lastEnd.cancelled !== 'The page navigated away') {
          item.state = 'waiting';
          batch.stopped = lastEnd.cancelled === 'Cancelled' ? 'You stopped the capture, so the list stopped there.' : `${lastEnd.cancelled}, so the list stopped there.`;
        } else {
          item.state = 'failed';
          item.note = lastEnd.cancelled ? 'The page went to another address while it was being captured.' : lastEnd.error || 'The capture did not finish.';
        }
      } finally {
        await chrome.tabs.remove(tabId).catch(() => {});
        await publish();
      }
    }
    await setBadge('');
    batch.saved = await saveMany(records, s, 'list');
  } catch (e) {
    batch.stopped = `Something went wrong, so the list stopped. ${String((e as Error)?.message ?? e)}`;
    throw e;
  } finally {
    listBusy = false;
    batch.running = false;
    await publish().catch(() => {});
    // Back to the page that asked, which shows how each address went. If it is gone, history has them.
    const home = from?.id ? await chrome.tabs.get(from.id).catch(() => null) : null;
    if (home?.id) await chrome.tabs.update(home.id, { active: true }).catch(() => {});
    else if (records.length) await chrome.tabs.create({ url: chrome.runtime.getURL('history.html'), windowId }).catch(() => {});
  }
}

const MENU: [Mode, string][] = [['full', 'Capture full page'], ['visible', 'Capture visible area'], ['region', 'Capture a region'], ['element', 'Capture an element']];
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    for (const [mode, title] of MENU) chrome.contextMenus.create({ id: `pelashot-${mode}`, title, contexts: ['page', 'frame', 'image', 'link', 'selection', 'video'] });
  });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  const mode = String(info.menuItemId).replace('pelashot-', '') as Mode;
  guard('capture', launch(mode, tab));
});

/** The toolbar button either opens the popup or starts the mode chosen in Settings. */
async function applyIconAction(): Promise<void> {
  const s = await getSettings();
  await chrome.action.setPopup({ popup: s.iconAction === 'popup' ? 'popup.html' : '' });
}
chrome.runtime.onInstalled.addListener(() => guard('setting up the toolbar button', applyIconAction()));
// A new install opens the page that shows where the button is and what each way to capture does.
// An update, or a new version of the browser, opens nothing.
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === chrome.runtime.OnInstalledReason.INSTALL) guard('opening the welcome page', chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') }));
});
chrome.runtime.onStartup.addListener(() => guard('setting up the toolbar button', applyIconAction()));
onSettingsChanged((changed) => { if (changed.includes('iconAction')) guard('setting up the toolbar button', applyIconAction()); });
chrome.action.onClicked.addListener((tab) => {
  guard('capture', (async () => {
    const s = await getSettings();
    await launch(s.iconAction === 'popup' ? 'full' : s.iconAction, tab);
  })());
});

chrome.commands.onCommand.addListener((command, tab) => {
  const mode = command.replace('capture-', '') as Mode;
  guard('capture', launch(mode, tab));
});

chrome.tabs.onActivated.addListener(({ windowId }) => {
  if (!run || run.windowId !== windowId) return;
  // What was followed so far is kept. Pictures taken from now on would show the other tab.
  if (run.follow) { run.follow.done = true; run.follow.away = true; } else cancel('You switched to another tab');
});
chrome.tabs.onRemoved.addListener((tabId) => { if (run?.tabId === tabId) cancel('The tab was closed'); });
// A page that is being followed may load things as it is scrolled. If it really goes elsewhere,
// the pictures stop joining up, or the browser stops handing them out, and following ends by itself.
chrome.tabs.onUpdated.addListener((tabId, change) => { if (run?.tabId === tabId && !run.follow && change.status === 'loading') cancel(NAVIGATED); });

/**
 * A worker that was stopped mid-capture left a note in session storage, and maybe a page that is
 * still prepared for capture: put the page back and drop the leftovers. Every capture waits for
 * this first, so the tidy-up can never remove frames that belong to a new capture.
 */
async function recover(): Promise<void> {
  try {
    const { active, batch } = (await chrome.storage.session.get(['active', 'batch'])) as { active?: { tabId: number }; batch?: Batch };
    // A list that was under way when the worker was stopped cannot be picked up again: say so on its page.
    if (batch?.running) await chrome.storage.session.set({ batch: { ...batch, running: false, stopped: 'The browser interrupted PelaShot, so the list stopped there.' } });
    if (active) {
      await chrome.storage.session.remove('active');
      // If PelaShot was following someone's scrolling, the toolbar button was set to end that. It opens the menu again.
      await applyIconAction().catch(() => {});
      await stopSign(false).catch(() => {});
      await chrome.tabs.sendMessage(active.tabId, { ns: NS, target: 'content', type: 'restore' }).catch(() => {});
      await clearFrames().catch(() => {});
      await setBadge('').catch(() => {});
    }
    // A tab that was zoomed in for a sharper capture gets its zoom back, once its page has been
    // put back. Its note outlives a reload of the extension, which the note above does not.
    const zoomed = (await chrome.storage.local.get(ZOOM_NOTE))[ZOOM_NOTE] as Zoomed | undefined;
    if (zoomed && typeof zoomed.tabId === 'number' && zoomed.was > 0) await zoomBack(zoomed, true);
    else if (zoomed) await chrome.storage.local.remove(ZOOM_NOTE);
  } catch (e) {
    console.warn('PelaShot: could not tidy up after an interrupted capture', e);
  }
}
const recovered = recover();
chrome.runtime.onStartup.addListener(() => {
  guard('clearing old captures', (async () => applyRetention((await getSettings()).retentionDays))());
});

// Handles for automated tests, which cannot click the toolbar button.
Object.assign(globalThis, { pelashot: { startCapture, cancel, listCaptures, getCapture, saveCapture, getSettings } });
