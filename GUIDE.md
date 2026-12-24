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
for itself, so those cannot be the defaults.) The popup also has Pick scroll area, Follow my
scrolling, Endless page, All tabs in this window, Capture a list of pages, Open an image, and a
delay of 3, 5 or 10 seconds. Alt+click a mode for a quick 3 second delay. The capture modes are on
the right-click menu too.

Press Esc during a capture to cancel it; the page is put back exactly as it was.

After a capture the editor opens: annotate, crop, resize, then download as PNG, JPEG or WebP, copy,
save as PDF, print, or drag the image into a chat, another app or a folder. Settings and History are linked from the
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

### Follow my scrolling

Some pages cannot be scrolled from outside. A spreadsheet in Excel or Google Sheets on the web
draws only the cells that are on screen and moves them itself. A PDF sits in the browser's own
viewer. A page may be shown inside another page. Full page gets only what is on screen there, and
its note says why. **Follow my scrolling** is for these: you scroll, PelaShot takes a picture about
twice a second and joins the pictures by what they show.

1. Choose **Follow my scrolling** in the menu and press **Start**.
2. Scroll the page at an easy pace, about half a screen a second. Up and down, or sideways: one
   of the two in one capture.
3. Press **Done** in the small panel that stays open under the PelaShot button. A click on the
   page closes that panel. The PelaShot button has turned into a red stop square for that case:
   one click on it finishes too.

- The number on the button is the count of pictures joined so far.
- What stays in place while the rest moves, such as the column letters, a header row or a toolbar,
  is kept once.
- If the page moved too far between two pictures, the button shows "!" and the panel says so.
  Scroll back to where you were and it carries on. If you go on instead, the picture gets a gap
  there and the number turns amber. Scrolling back to before the gap closes it, also later on.
- It ends by itself when you switch to another tab, after 15 minutes or after 300 pictures, and
  keeps what it has.
- Nothing on the page is touched and nothing is asked of it, so this also works in the PDF viewer
  and on the browser's own pages.
- At a zoom level where a row does not come to a whole number of screen pixels, a row can be one
  pixel taller or shorter where two pictures meet.
- For a sharper sheet, zoom the page in with Ctrl and + before you press Start, and back with
  Ctrl and 0 afterwards. There is more to scroll then, and every cell has more pixels.
- A capture made this way has no page text. The editor can read the words off the picture
  instead: see "Reading text off a picture" below.
- A sheet with nothing on it but its row numbers gives little to go by: a long jump there can be
  taken for no movement. A few filled cells are enough to tell the two apart.

Scrolling such a page for you in one click would need the browser's debugger permission, which
shows a strong warning at install. PelaShot does not ask for it.

### Pages the browser protects

On some pages the browser lets extensions look but not touch: its own pages (Settings, Extensions,
the New Tab page), the extension store, pages of other extensions, error pages, and its PDF
viewer. Nothing can be scrolled or pointed at there, so only what is on screen can be captured.

- The menu says so when it is opened on such a page, and switches off Full page, Element, Pick
  scroll area and Endless page.
- Visible area works as usual. So does Region: on a PDF you drag the frame over the page, and on
  the other pages PelaShot captures what is visible and opens the editor with Crop already
  chosen, so you can cut out the part you wanted.
- Follow my scrolling works there too. It is the way to get more than one screen of a PDF or of
  one of the browser's pages.
- A capture started with a shortcut does the same, and its note says why.
- A blank tab and a "view source" page cannot be captured at all. The menu says so and offers
  nothing for the page. The browser does not tell an extension which pages these are, so when the
  menu opens on a page that takes no script it asks for one small picture of the tab to find
  out, and throws it away at once.
- The same goes for a file on your computer while PelaShot may not open files, which is how an
  extension from the store starts out. The menu then says how to change that: the name of the
  switch, **Allow access to file URLs**, is a link to PelaShot's page in the browser's list of
  extensions, where the switch is. After that a file is a page like any other.

### Open an image

The editor also works on a picture you already have. Choose **Open an image** in the popup or on
the History page, then pick a file, press Ctrl+V to paste one from the clipboard, or drop files on
the page. Pasting and dropping work on the History page and in an open editor as well, where the
picture opens in a new tab. PNG, JPEG, WebP, GIF, BMP and AVIF files can be opened.

- A picture dragged straight from a web page often arrives as its address only. PelaShot does not go
  online to get it, and says so: right-click the picture, choose **Copy image**, and paste it instead.
- A photo is turned the right way up. Only its pixels are kept: details stored inside the file,
  such as where and when a photo was taken, are not copied.
- See-through areas are shown and saved as white, and the editor says so.
- An opened picture has no page text. The editor can read the words off the picture for a PDF
  that can be searched: see "Reading text off a picture" below.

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
unseen. You can search it, select and copy text, and click the links, in any PDF reader. The words
are taken from the page itself while it is captured, not guessed from the picture, so they are
exact, in any language.

- Only text that could be seen is kept. Hidden text, text behind other things, text scrolled out
  of a box and password fields are left out.
- Text you blur, pixelate or black out in the editor is left out of the PDF, and so is the address
  of a link under it. The same goes for anything you crop away, and for a word the crop cuts through.
- The PDF can be one long page or cut into A4, A3, Letter, Legal or a custom size, upright or on
  its side, with an optional header and footer.
- Switch it off for one PDF in the editor ("Searchable text and links"), or for good in Settings.
  Settings also has "Keep the page's words and links with each capture" if you never want them kept.

Captures taken before version 0.7, and captures of pages PelaShot cannot read (the browser's own
pages, other extensions' pages), have no words of their own. Their PDFs are a picture only, unless
you have the words read off the picture.

### Reading text off a picture

Some captures come without page text: a spreadsheet or document that an app draws itself, anything
captured with Follow my scrolling, a PDF in the browser's viewer, one of the browser's own pages,
a picture you opened. "Searchable text and links" is greyed out for these, and under it the save
panel of the editor has **Read the text from the picture**. PelaShot then reads the words off the
picture, on your computer, and keeps them with the capture like page text. PDFs you save from it
can be searched and their text copied.

- A screen or two takes a few seconds, a long capture longer. A bar shows how far it is, and
  **Stop** ends it and keeps nothing.
- It reads English. Most words come out right, not all of them: what goes wrong is mostly
  look-alikes such as O and 0 or l and 1 in a code, an accented letter, a sign such as §, or a
  number run together with its unit ("30cm"). So search for a word and not for a long exact
  phrase, and check a number before you rely on it.
- Small print reads better from a sharper picture: see "Sharper captures" below.
- A picture has no links, so none are added.
- On a capture that has page text, the quiet link **Read the picture too** adds what the page
  only drew: the words inside pictures, charts and drawn areas. The page's own words stay exactly
  as they are, and a word read where the page already has one is dropped.
- Text you blur, pixelate, black out or crop away is left out of the PDF, as with page text.
- The reader is part of the extension: the open source Tesseract engine with its English data.
  Nothing is downloaded and nothing is sent anywhere.

### Sharper captures

A capture has as many pixels as your screen shows. Text that is crisp at its normal size turns
blocky when you zoom far into the picture, and into its PDF too: the words in a PDF lie over the
picture unseen, for searching, and what you look at is the picture. **Sharper full page captures**
in Settings gives every letter more pixels. PelaShot zooms the page in while it captures it, up to
twice, and puts it back afterwards.

- At twice the zoom a letter has four times the pixels. The picture is as wide as before and two
  to four times as long, and the file grows with it.
- The page is laid out as in a narrower window meanwhile, so text runs to more lines and parts of
  the page may be arranged a little differently. PelaShot never zooms in so far that the page
  would be narrower than 1,024 px, where many sites change to their layout for tablets. A window
  2,048 px wide or more gets twice the detail, one of 1,280 px a quarter more, a narrower one none.
- A capture takes two to four times as long. A page too long to finish within "Longest time one
  capture may take" is zoomed in less, or not at all.
- It is used for Full page, also when All tabs or a list of pages captures full pages. Visible
  area, Region, Element, Pick scroll area and Endless page are captured as before, and so is a
  page that an app draws itself, which would show less when zoomed in.
- With a delay, the page is zoomed in before the countdown, so what you open during the countdown
  is still open in the picture.
- Only the tab is zoomed. The zoom the browser remembers for the site stays as it is, and other
  tabs are not touched. A capture that is cancelled or interrupted gives the tab its zoom back.
- You can do the same by hand for any way to capture: zoom the page in with Ctrl and + first.
- For text that stays sharp at any zoom, the browser's own Print, "Save as PDF" is the tool. It
  sets the page as text, laid out for paper, which is not how the page looks on screen.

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
- `src/shared/follow.ts` joins pictures taken while someone scrolls, by what they show (no
  browser in it, so it is tested on made-up pictures); `followwords.ts` has what it says
- `src/ocr/worker.ts` reads words off a strip of a picture with the Tesseract engine, in a worker;
  `src/pages/reader.ts` cuts a capture into strips and runs up to four such workers;
  `src/shared/flatten.ts` redraws a strip as dark ink on white paper first, which the engine reads
  best; `src/shared/readtext.ts` plans the strips and turns what was read into words in place
- `src/shared/sharper.ts` says how far a tab may be zoomed in for a sharper capture
- `licenses/` the licence texts of what the reader is built from, added to `licenses.txt`
- `src/shared/` pure geometry (`plan.ts`), stitching, storage, filenames, settings, the PDF
  writer (`pdf.ts`, with `textlayer.ts`, `pdftext.ts` and the tiny font in `textfont.ts` for the
  text), turning a picture file into a capture (`import.ts`) and reading a pasted list of
  addresses (`urls.ts`)
- `test-pages/` local pages that reproduce the awkward cases; `sheet.html` is built like a
  spreadsheet on the web (cells drawn on a canvas, in a frame from another site), `readable.html`
  has known words as page text and drawn on a canvas, `sharper.html` changes its layout by width
