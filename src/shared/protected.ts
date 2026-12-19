// Some pages may be looked at by an extension but not touched: the browser's own pages, the
// extension store, other extensions' pages, error pages, and the built-in PDF viewer. Nothing can
// be scrolled or pointed at there, so only what is on screen can be captured. This file holds the
// words that say so, for the menu and for the note that goes with such a capture.

/**
 * What the browser lets PelaShot do with a page:
 * 'open' everything; 'pdf' the built-in PDF viewer, where a script runs but finds nothing to
 * scroll or point at; 'closed' no script at all.
 */
export type Reach = 'open' | 'pdf' | 'closed';

type Kind = 'browser' | 'extension' | 'store' | 'pdf' | 'error' | 'file' | 'other';

/**
 * Which kind of protected page this is. The browser hides the address of its own pages from
 * extensions, so its words when it refused the script (`refusal`) are read as well: they name
 * what it is protecting.
 */
function kind(url: string | undefined, reach: Reach, refusal = ''): Kind {
  if (reach === 'pdf') return 'pdf';
  const address = url ?? '';
  if (/showing error page/i.test(refusal)) return 'error';
  if (/extensions gallery/i.test(refusal) || /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons)/i.test(address)) return 'store';
  if (/^file:/i.test(address)) return 'file';
  if (/^chrome-extension:/i.test(address) || /chrome-extension:\/\//i.test(refusal)) return 'extension';
  if (/^(chrome|edge|brave|about|devtools|view-source|chrome-search|chrome-untrusted):/i.test(address) || /\b(chrome|edge|brave|devtools|chrome-search|chrome-untrusted):\/\//i.test(refusal)) return 'browser';
  if (/\.pdf($|[?#])/i.test(address)) return 'pdf';
  return 'other';
}

const WHAT: Record<Kind, string> = {
  browser: 'This is one of the browser\'s own pages. Extensions are not allowed to scroll those or mark things on them',
  extension: 'This page belongs to an extension. Extensions are not allowed to scroll such pages or mark things on them',
  store: 'This is the extension store. Extensions are not allowed to scroll it or mark things on it',
  pdf: 'This is the browser\'s PDF viewer. Extensions cannot scroll it or mark things in it',
  error: 'The browser is showing an error here instead of a page, and extensions cannot scroll that or mark things on it',
  file: 'This is a file on your computer. PelaShot can only scroll it once "Allow access to file URLs" is switched on for PelaShot (Extensions page, Details)',
  other: 'The browser does not let extensions scroll this page or mark things on it',
};

/** Modes that still do something useful on such a page: the visible area, and a region cut out of it. */
export function worksOn(reach: Reach, mode: string): boolean {
  return reach === 'open' || mode === 'visible' || mode === 'region';
}

/** The note kept with a capture that could only take the visible area. */
export function visibleOnlyNotice(url: string | undefined, reach: Reach, refusal?: string): string {
  return `${WHAT[kind(url, reach, refusal)]}, so PelaShot captured the visible area.`;
}

/**
 * Added to that note when the editor opens ready to crop, because a part of the page was asked
 * for where nothing could be picked.
 */
export const CROP_HINT = 'Drag on the picture to mark the part you want, then choose Apply crop.';

/** The same, said before anything is captured: shown in the menu when it opens on such a page. */
export function menuNote(url: string | undefined, reach: Reach, refusal?: string): string {
  return `${WHAT[kind(url, reach, refusal)]}. Visible area and Region still work here.`;
}

/** Said when not even the visible area may be captured (a blank tab, a "view source" page). */
export const NO_CAPTURE = 'The browser does not let extensions capture this page at all.';

/** Whether a failure is the browser refusing access to the page, as opposed to something going wrong in PelaShot. */
export function isRefusal(message: string): boolean {
  return /cannot access|cannot be scripted|must request permission|activeTab|showing error page|ExtensionsSettings policy/i.test(message);
}
