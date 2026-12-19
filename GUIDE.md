# PelaShot

A free, private Chrome extension for page screenshots: full page, region, element and more, with
a built-in editor. Nothing leaves the browser: no server, no account, no telemetry, no licence
checks.

## Install (from the zip)

1. Unzip `pelashot.zip` to a folder you will keep (Chrome loads the extension from that folder).
2. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
3. Switch on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder (the one that contains `manifest.json`).
5. Pin PelaShot from the puzzle-piece menu so the icon stays on the toolbar.

A welcome page opens after a new install. It shows where the button is, what each way to capture
does and which keys start one. It does not open again after an update. To see it later, choose
**How it works** at the bottom of the menu, or in Settings.

To update, unzip the new version over the old folder and click the reload arrow on the PelaShot
card in `chrome://extensions`. Tabs that were already open keep working without a refresh.

If the card shows an **Errors** button after an update, open it and press **Clear all** once. The
browser keeps the entries of the version before, and shows them against the new files, so the
line it highlights has nothing to do with the message. Anything listed after that is new.

## Use

Click the icon and pick a mode, or use a shortcut:

| Mode | Default shortcut |
| --- | --- |
| Full page | Alt+Shift+F |
| Visible area | Alt+Shift+V |
| Region (drag past the bottom edge to scroll) | Alt+Shift+S |
| Element (arrow keys step to the parent or child) | Alt+Shift+E |

Change shortcuts at `chrome://extensions/shortcuts`. (Chrome 158 keeps Alt+Shift+P and Alt+Shift+R
for itself, so those cannot be the defaults.) The popup also has Pick scroll area, Endless page, All
tabs in this window, Capture a list of pages, Open an image, and a delay of 3, 5 or 10 seconds.
Alt+click a mode for a quick 3 second delay. The capture modes are on the right-click menu too.

Press Esc during a capture to cancel it; the page is put back exactly as it was.

After a capture the editor opens: annotate, crop, resize, then download as PNG, JPEG or WebP, copy,
save as PDF, print, or drag the image into another app. Settings and History are linked from the
popup and the editor header.

### Awkward pages

A full page capture scrolls the page and joins what it sees. Pages do things while they are
scrolled, and PelaShot allows for them:

- A header or bar pinned to the window is shown once, where it belongs. That includes one that
  only becomes pinned after the page has scrolled, and one built inside a web component. Headings
  that stick while their section passes are shown once, in their place.
- A background pinned to the window stays behind every part of the page.
- Pictures that load only when they come into view are loaded first, and waited for.
- Parts that fade or slide in as they are scrolled to are captured once they have appeared. Each
  frame overlaps the one before, and the lower frame supplies the shared strip.
- If the page gets longer or shorter while it is captured, because something above loaded or
  folded away, PelaShot follows what it was looking at, so nothing is doubled and nothing is lost.
- A page that keeps loading more as it is scrolled is followed for a few screens and then the
  capture stops, with a note saying where. **Endless page** in the menu is for those pages.
- A picture too tall for one file is saved in parts (`_part1`, `_part2` and so on). PNG and JPEG
  parts can be about 32,000 px tall, WebP parts 16,383 px, which is the most a WebP file can hold.

When a page still comes out wrong, raising "Pause after each scroll step" in Settings gives it
more time to settle between frames.

### Pages the browser protects

On some pages the browser lets extensions look but not touch: its own pages (Settings, Extensions,
the New Tab page), the extension store, pages of other extensions, error pages, and its PDF
viewer. Nothing can be scrolled or pointed at there, so only what is on screen can be captured.

- The menu says so when it is opened on such a page, and switches off Full page, Element, Pick
  scroll area and Endless page.
- Visible area works as usual. So does Region: on a PDF you drag the frame over the page, and on
  the other pages PelaShot captures what is visible and opens the editor with Crop already
  chosen, so you can cut out the part you wanted.
- A capture started with a shortcut does the same, and its note says why.
- A blank tab and a "view source" page cannot be captured at all. The menu says that too.

### Open an image

The editor also works on a picture you already have. Choose **Open an image** in the popup or on
the History page, then pick a file, press Ctrl+V to paste one from the clipboard, or drop files on
the page. Pasting and dropping work on the History page and in an open editor as well, where the
picture opens in a new tab. PNG, JPEG, WebP, GIF, BMP and AVIF files can be opened.

- A photo is turned the right way up. Only its pixels are kept: details stored inside the file,
  such as where and when a photo was taken, are not copied.
- See-through areas are shown and saved as white, and the editor says so.
- An opened picture has no page text, so its PDF is a picture only.

### Capture a list of pages

Choose **Capture a list of pages** in the popup and paste web addresses, one on each line.
PelaShot opens each page in a tab next to the list, captures it, closes it, and goes on to the
next. Then it saves the captures as separate files, as one PDF, or keeps them in History only, and
the list page says how each address went, with a link to each capture.

- The first time, the browser asks whether PelaShot may read and change your data on all
  websites. It needs that to open and capture pages you are not looking at, and uses it for
  nothing else. Without it the list cannot run; everything else works as before.
- Leave the window alone while it works. Coming back to the list tab, switching to another tab or
  pressing Esc stops the list after the captures made so far.
- A page that cannot be loaded is noted and skipped. A page that is still loading after 45
  seconds is captured as it is, with a note. Pages behind a sign-in are captured as your
  signed-in browser shows them.
- Settings, under "Several pages at once", has what to capture of each page, how to save, and
  how long to give each page after it loads. A list can have up to 200 pages.

### Searchable PDFs

A PDF from PelaShot is the picture of the page with the page's own words and links laid over it,
unseen. You can search it, select and copy text, and click the links, in any PDF reader. This is
not OCR: the words are read from the page while it is captured, so they are exact, in any language.

- Only text that could be seen is kept. Hidden text, text behind other things, text scrolled out
  of a box and password fields are left out.
- Text you blur, pixelate or black out in the editor is left out of the PDF, and so is the address
  of a link under it. The same goes for anything you crop away, and for a word the crop cuts through.
- The PDF can be one long page or cut into A4, A3, Letter, Legal or a custom size, upright or on
  its side, with an optional header and footer.
- Switch it off for one PDF in the editor ("Searchable text and links"), or for good in Settings.
  Settings also has "Keep the page's words and links with each capture" if you never want them kept.

Captures taken before version 0.7, and captures of pages PelaShot cannot read (the browser's own
pages, other extensions' pages), have no words, so their PDFs are a picture only.

## Build from source

    npm install
    npm run build        # writes dist/, which is what you load unpacked
    npm test             # unit tests
    npm run e2e          # browser tests against the pages in test-pages/ (needs Chrome for Testing)
    npm run zip          # dist/ as pelashot.zip

Set `CHROME_PATH` if Chrome for Testing is not at `/usr/bin/google-chrome`.

## Layout

- `src/background.ts` service worker: entry points and the scroll-and-capture loop
- `src/content.ts` injected on demand: measures, scrolls, hides and restores, pickers, progress
- `src/pagetext.ts` reads the words and links that can be seen on the page, for searchable PDFs
- `src/pages/` offscreen stitcher, popup, editor, history, settings, the URL list page
  (`list.ts`), the welcome page (`welcome.ts`), and opening pictures by file, paste or drop
  (`open-image.ts`)
- `src/shared/modes.ts` the ways to capture, with the words the menu and the welcome page use
- `src/shared/protected.ts` the wording for pages the browser does not let extensions touch
- `src/shared/` pure geometry (`plan.ts`), stitching, storage, filenames, settings, the PDF
  writer (`pdf.ts`, with `textlayer.ts`, `pdftext.ts` and the tiny font in `textfont.ts` for the
  text), turning a picture file into a capture (`import.ts`) and reading a pasted list of
  addresses (`urls.ts`)
- `test-pages/` local pages that reproduce the awkward cases
