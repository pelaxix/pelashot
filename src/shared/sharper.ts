// Sharper full page captures: the tab is zoomed in while the page is captured, so every letter
// gets more pixels, and is put back afterwards. While it is zoomed in the page is laid out as in
// a narrower window, which sets the limits below. No browser APIs in here.

/**
 * The narrowest a page may become while it is zoomed in, in CSS px. Narrower than this, many
 * sites change to their layout for tablets and the picture would show a different page.
 */
export const NARROWEST = 1024;
/** How far to zoom in, the most first. */
export const STEPS = [2, 1.75, 1.5, 1.25];
/** The browser zooms in no further than this. */
const MOST_ZOOM = 5;
/** The part of the time allowed for one capture that a sharper one may plan to use. */
const PART_OF_TIME = 0.8;

export interface SharperPage {
  /** Whether the page is at least this many CSS px wide right now. */
  wideEnough(px: number): boolean;
  /** How many windows full the page is right now, counted down and across. */
  screens: number;
}

export interface SharperLimits {
  /** The tab's zoom right now: 1 is 100%. */
  zoom: number;
  /** The longest one capture may take, in seconds. */
  seconds: number;
  /** The pause after each scroll step, in milliseconds. */
  pause: number;
}

/**
 * How long one picture of a full page capture takes at the least, in seconds: the browser hands
 * out two pictures of a tab a second, and the page is given its pause after each scroll step.
 */
export const secondsPerPicture = (pause: number): number => Math.max(0.6, pause / 1000 + 0.3);

/**
 * By how much to zoom a page in for a sharper capture: the largest step that leaves the page wide
 * enough for its usual layout and can still be finished in the time one capture may take. 1 when
 * no step does, and the page is then captured as it is.
 *
 * Zoomed in by a step, a page of running text is laid out that much narrower, so it gets that
 * much longer, and each picture shows that much less of it: the pictures needed grow with the
 * square of the step. That is the most they grow, and it is what is planned for.
 */
export function sharperFactor(page: SharperPage, limits: SharperLimits): number {
  const zoom = limits.zoom > 0 ? limits.zoom : 1;
  const pictures = (limits.seconds * PART_OF_TIME) / secondsPerPicture(limits.pause);
  for (const step of STEPS) {
    if (zoom * step > MOST_ZOOM + 1e-6) continue;
    if (Math.max(1, page.screens) * step * step > pictures) continue;
    if (page.wideEnough(NARROWEST * step)) return step;
  }
  return 1;
}
