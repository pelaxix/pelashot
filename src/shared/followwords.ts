// The words PelaShot uses about "Follow my scrolling": in the menu before it starts and while it
// runs, on the toolbar button, and in the note kept with the finished capture.

/** What the menu says before following starts. Short, because it is read once and then done. */
export const FOLLOW_INTRO = 'For pages PelaShot cannot scroll for you: Excel or Google Sheets on the web, a PDF, a page shown inside another page.';
export const FOLLOW_STEPS: string[] = [
  'Press Start. This panel stays open and counts the pictures PelaShot joins.',
  'Scroll the page yourself with the mouse wheel, about half a screen a second.',
  'Press Done when you have reached the end.',
];
/** Under the steps, and under the count while it runs: what becomes of the panel, and how to end without it. */
export const FOLLOW_PANEL_NOTE = 'A click on the page closes this panel. PelaShot keeps following then: its button in the toolbar has turned into a red square, and a click on it finishes.';

/** The panel while PelaShot is following. */
export const FOLLOW_LIVE_TITLE = 'Following your scrolling';
export const FOLLOW_STARTING = 'Starting…';
export const FOLLOW_ENDING = 'Putting the picture together…';
export const FOLLOW_DONE_HINT = 'Press Done when you have reached the end.';
/**
 * How it is going, from the number of pictures kept, whether the last one joined on, and how many
 * gaps the picture has as it stands. A gap closes when the page is scrolled back to before it.
 */
export function followStatus(kept: number, tracking: boolean, gaps = 0): string {
  if (!tracking) return 'That was too fast to follow. Scroll back to where you were, or go on from here and the picture gets a gap.';
  if (kept <= 1) return 'Scroll the page now, about half a screen a second.';
  if (gaps === 1) return `${kept} pictures so far, with a gap where the page moved too fast. Scroll back to before the gap to close it.`;
  if (gaps > 1) return `${kept} pictures so far, with ${gaps} gaps where the page moved too fast. Scrolling back to before a gap closes it.`;
  return `${kept} pictures joined so far.`;
}

/** Shown when the mouse rests on the toolbar button while PelaShot is following. */
export const FOLLOW_TITLE = 'PelaShot is following your scrolling. Click here when you are done.';
export const FOLLOW_LOST_TITLE = 'That was too fast for PelaShot to follow. Scroll back to where you were, or go on and the picture gets a gap. Click here when you are done.';
export const FOLLOW_GAP_TITLE = 'PelaShot is following your scrolling. The picture has a gap where the page moved too fast: scroll back to before it to close it. Click here when you are done.';
/** Said when following could not begin and the browser gave no reason. */
export const FOLLOW_NO_START = 'PelaShot could not start following on this page.';

/** Why following ended, when it was not the person who ended it. */
export type FollowEnd = 'switched' | 'time' | 'many' | 'wide' | 'refused';

export interface FollowOutcome {
  /** Pictures kept, and the runs of joined pictures they form. */
  kept: number; parts: number;
  /** Joins that are a best guess, and pictures left out because the window changed size. */
  unsure: number; resized: number;
  end?: FollowEnd;
  /** The limits that `end` speaks of. */
  maxKept: number; maxMinutes: number;
}

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** The note kept with a followed capture, or nothing when it went as it should. */
export function followNotice(o: FollowOutcome): string | undefined {
  const said: string[] = [];
  if (o.end === 'switched') said.push('Following ended when you switched to another tab.');
  if (o.end === 'time') said.push(`Following ended at the ${o.maxMinutes} minute limit.`);
  if (o.end === 'many') said.push(`Following ended after ${o.maxKept} pictures, the most PelaShot joins into one capture.`);
  if (o.end === 'wide') said.push('Following ended because the picture reached the widest size the browser can make.');
  if (o.end === 'refused') said.push('Following ended because the browser stopped letting PelaShot take pictures of this tab.');
  if (o.kept <= 1 && o.parts <= 1) said.push('Nothing on the page moved while PelaShot was following, so this is the visible area. Scroll the page after you press Start, and press Done when you have reached the end.');
  if (o.parts > 1) {
    const n = o.parts - 1;
    said.push(`The page moved too far between two pictures ${times(n)}, so the picture has ${n === 1 ? 'a gap' : `${n} gaps`} there. Scrolling a little slower avoids that, and scrolling back to before a gap while PelaShot is following closes it.`);
  }
  if (o.unsure > 0) said.push(`In ${o.unsure === 1 ? 'one place' : `${o.unsure} places`} the page looks the same over and over, so how far it had moved there is a best guess.`);
  if (o.resized > 0) said.push('The window changed size on the way. Pictures taken after that were left out.');
  return said.length ? said.join(' ') : undefined;
}

/** Added to the note of a Full page capture that could only take the visible area. */
export const FOLLOW_HINT = 'To get more than what is on the screen, choose Follow my scrolling in the menu and scroll the page yourself.';

/**
 * The note for a Full page capture of a page that does its own scrolling: what shows is drawn by
 * an app inside the page, which leaves the page itself with nothing to scroll.
 */
export function ownScrollNotice(kind: 'frame' | 'canvas'): string {
  const what = kind === 'frame'
    ? 'Most of this page is shown inside a frame that does its own scrolling'
    : 'This page is drawn by an app that does its own scrolling';
  return `${what}, so Full page could only take what is on the screen. ${FOLLOW_HINT}`;
}
