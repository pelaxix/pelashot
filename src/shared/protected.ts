// Some pages may be looked at by an extension but not touched: the browser's own pages, the
// extension store, other extensions' pages, error pages, and the built-in PDF viewer. Nothing can
// be scrolled or pointed at there, so only what is on screen can be captured. A few may not even
// be looked at. This file holds the words that say so, for the menu and for the note that goes
// with such a capture.

/**
 * What the browser lets PelaShot do with a page:
 * 'open' everything; 'pdf' the built-in PDF viewer, where a script runs but finds nothing to
 * scroll or point at; 'closed' no script at all, but pictures of it; 'none' not even a picture
 * (a blank tab, a "view source" page, a file on the computer while PelaShot may not open files).
 */
export type Reach = 'open' | 'pdf' | 'closed' | 'none';

type Kind = 'browser' | 'extension' | 'store' | 'pdf' | 'error' | 'other';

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
  if (/^chrome-extension:/i.test(address) || /chrome-extension:\/\//i.test(refusal)) return 'extension';
  if (/^(chrome|edge|brave|about|devtools|view-source|chrome-search|chrome-untrusted):/i.test(address) || /\b(chrome|edge|brave|devtools|chrome-search|chrome-untrusted):\/\//i.test(refusal)) return 'browser';
  if (/\.pdf($|[?#])/i.test(address)) return 'pdf';
  return 'other';
}

// Kept short: the menu shows these in a narrow note above its entries, and a menu can only be so tall.
const WHAT: Record<Kind, string> = {
  browser: 'The browser does not let extensions scroll its own pages or mark things on them',
  extension: 'The browser does not let extensions scroll an extension\'s pages or mark things on them',
  store: 'The browser does not let extensions scroll the extension store or mark things on it',
  pdf: 'The browser does not let extensions scroll its PDF viewer or mark things in it',
  error: 'The browser does not let extensions scroll its error pages or mark things on them',
  other: 'The browser does not let extensions scroll this page or mark things on it',
};

/**
 * Modes that still do something useful on such a page: the visible area, a region cut out of it,
 * and following the page while its reader scrolls it, which needs nothing but pictures of it.
 */
export function worksOn(reach: Reach, mode: string): boolean {
  return reach === 'open' || (reach !== 'none' && (mode === 'visible' || mode === 'region' || mode === 'follow'));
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

/**
 * The same, said before anything is captured: shown in the menu when it opens on such a page.
 * `files` is whether PelaShot may open files on the computer, which matters where nothing can be captured.
 */
export function menuNote(url: string | undefined, reach: Reach, refusal?: string, files = true): string {
  if (reach === 'none') return noCapture(url, files);
  return `${WHAT[kind(url, reach, refusal)]}. Visible area, Region and Follow my scrolling still work here.`;
}

/** Said when not even the visible area may be captured (a blank tab, a "view source" page). */
export const NO_CAPTURE = 'The browser does not let extensions capture this page at all.';

/**
 * A file on the computer is the one page of this kind that can be opened up, by a switch its
 * owner has to flip. The browser hides the address of such a page, so mostly it is said as a guess.
 */
const fileLead = (url: string | undefined): string =>
  `${/^file:/i.test(url ?? '') ? 'This is a file on your computer. To capture it,' : 'The browser does not let extensions capture this page. If it is a file on your computer,'} switch on `;

/** The switch by the name the browser gives it. */
const FILE_SWITCH = 'Allow access to file URLs';

/**
 * Why nothing could be captured. While PelaShot may not open files (`files` false), it says how
 * to change that.
 */
export function noCapture(url: string | undefined, files = true): string {
  return files ? NO_CAPTURE : `${fileLead(url)}"${FILE_SWITCH}" for PelaShot (Extensions page, Details) and try again.`;
}

/**
 * The same for the menu, which can lead to the switch: the words before the link, the link's own
 * words (the name of the switch), and those after it.
 */
export function fileHint(url: string | undefined): [string, string, string] {
  return [fileLead(url), FILE_SWITCH, ' for PelaShot and try again.'];
}

/** The address of PelaShot's own page among the browser's extensions, where that switch is. */
export const detailsPage = (id: string): string => `chrome://extensions/?id=${id}`;

/** Whether a failure is the browser refusing access to the page, as opposed to something going wrong in PelaShot. */
export function isRefusal(message: string): boolean {
  return /cannot access|cannot be scripted|must request permission|activeTab|showing error page|ExtensionsSettings policy/i.test(message);
}
