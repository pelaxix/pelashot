// The ways to capture, with the picture and the words each one has in the menu and on the
// welcome page. Kept in one place so the two can never tell different stories.

export const MODE_ICONS: Record<string, string> = {
  full: '<rect x="4" y="2" width="12" height="16" rx="1.5"/><path d="M7 6h6M7 9h6M7 12h6M7 15h3"/>',
  visible: '<rect x="2" y="4" width="16" height="12" rx="1.5"/><path d="M2 7h16"/>',
  region: '<path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4"/>',
  element: '<rect x="3" y="3" width="14" height="14" rx="1.5" stroke-dasharray="3 2"/><rect x="6.5" y="6.5" width="7" height="7"/>',
  scrollarea: '<rect x="3" y="3" width="14" height="14" rx="1.5"/><path d="M10 6v8M7.5 8.5 10 6l2.5 2.5M7.5 11.5 10 14l2.5-2.5"/>',
  follow: '<rect x="6" y="1.8" width="8" height="12" rx="4"/><path d="M10 4.6v2.6M6.8 16 10 18.6l3.2-2.6"/>',
  infinite: '<path d="M10 3v12M5.5 10.5 10 15l4.5-4.5M4 18h12"/>',
  alltabs: '<rect x="2" y="6" width="12" height="11" rx="1.5"/><path d="M6 6V3h12v11h-4"/>',
};

export interface ModeItem {
  mode: string;
  label: string;
  opts?: Record<string, unknown>;
  /** What it does, in a sentence or two, for someone who has never used it. */
  about: string;
}

/** What the menu offers for the page in front, in the order it is shown. */
export const MODE_ITEMS: ModeItem[] = [
  { mode: 'full', label: 'Full page', about: 'The whole page from top to bottom, however long it is. PelaShot scrolls it for you and joins the pieces into one picture.' },
  { mode: 'visible', label: 'Visible area', about: 'Just what is on the screen right now.' },
  { mode: 'region', label: 'Region', about: 'Drag a box around the part you want. Drag past the bottom edge and the page scrolls with you.' },
  { mode: 'element', label: 'Element', about: 'Point at one part of the page, such as a table, a picture or a comment, and click. The up and down arrow keys pick a larger or a smaller part.' },
  { mode: 'scrollarea', label: 'Pick scroll area', about: 'For pages where only a panel scrolls, such as a mail list or a chat. Click the panel and everything in it is captured, not just the part that shows.' },
  { mode: 'follow', label: 'Follow my scrolling', about: 'For pages PelaShot cannot scroll for you: Excel or Google Sheets on the web, a PDF, a page shown inside another page. You scroll, PelaShot takes pictures as you go and joins them into one. Press Done when you have reached the end.' },
  { mode: 'full', label: 'Endless page', opts: { infinite: true }, about: 'For feeds that load more as you scroll. PelaShot keeps loading until it reaches the height or the time set in Settings, then captures it all.' },
  { mode: 'alltabs', label: 'All tabs in this window', about: 'Every tab in the window, one after another, saved as separate files or as one PDF.' },
];

/** The name a way to capture goes by in the build's list of modes and in the icons above. */
export const modeKey = (item: ModeItem): string => (item.opts?.infinite ? 'infinite' : item.mode);

export interface MoreItem { label: string; page: string; title: string; icon: string; about: string }

/** Things the menu offers besides capturing the page in front: each opens a page of the extension. */
export const MORE_ITEMS: MoreItem[] = [
  {
    label: 'Capture a list of pages', page: 'list.html', title: 'Paste web addresses and have each page captured',
    icon: '<path d="M7.5 5h10M7.5 10h10M7.5 15h10"/><path d="M3 5h.01M3 10h.01M3 15h.01" stroke-width="2.6"/>',
    about: 'Paste web addresses, one on each line. Each page is opened, captured and closed again.',
  },
  {
    label: 'Open an image', page: 'editor.html', title: 'Open a picture from your computer or the clipboard in the editor',
    icon: '<rect x="2.5" y="4" width="15" height="12" rx="2"/><circle cx="7" cy="8.6" r="1.4"/><path d="M2.5 13.5l4-3.5 3.5 3 2.5-2 5 4.2"/>',
    about: 'Open a picture from your computer, or paste one, and mark it up in the editor.',
  },
];
