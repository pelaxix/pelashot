# PelaShot

Free, private screenshots of any web page. Full page, visible area, region or a single element, with a built-in editor. No account, no subscription, no watermark, and nothing ever leaves your browser.

[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/pelashot/dniffbgkgngadpdgneknedihlkahaijj) · [Privacy policy](PRIVACY.md) · [Report a bug](https://github.com/pelaxix/pelashot/issues)

## Why

The popular screenshot extensions put basic features like full page capture to PDF, annotation or saving to a folder behind a subscription. PelaShot does all of that for free, and it does it without uploading your screenshots anywhere.

## Features

- **Full page** capture that scrolls and stitches long pages, including sticky headers and lazy loaded content
- **Visible area**, **region** (drag past the bottom edge to keep scrolling) and **element** capture
- Inner **scroll areas**, **endless** pages and **all tabs** in a window
- **Follow my scrolling** for pages that cannot be scrolled from outside, such as Excel or Google Sheets on the web and PDFs: you scroll, PelaShot joins the pictures into one
- **Capture a list of pages**: paste addresses, get one file per page or one combined PDF
- **Open an image** from a file, the clipboard (Ctrl+V) or drag and drop, and edit it like a capture
- **Delayed capture** (3, 5 or 10 seconds) for menus and hover states
- **Editor**: arrows, lines, boxes, circles, pen, highlighter, text, numbered steps, emoji stamps, blur, pixelate, black-out, crop and resize
- **Save** as PNG, JPEG, WebP or **searchable PDF** (A4, A3, Letter, Legal, landscape, custom or one long page; text is selectable and links work), copy, print, drag and drop, or save straight into a folder you pick
- **Read the text from the picture** for captures that come without page text, such as a spreadsheet on the web: the words are read on your computer and make the PDF searchable (English)
- **Sharper full page captures**, a switch in Settings: the page is zoomed in while it is captured, for up to four times the pixels in every letter
- A short **welcome page** after install, also under "How it works" in the menu
- **History** of recent captures, kept on your computer until you delete them
- Right click menu and keyboard shortcuts

The full user guide, including tips for awkward pages, is in [GUIDE.md](GUIDE.md).

| Mode | Shortcut |
| --- | --- |
| Full page | Alt+Shift+F |
| Visible area | Alt+Shift+V |
| Region | Alt+Shift+S |
| Element | Alt+Shift+E |

Change shortcuts at `chrome://extensions/shortcuts`. Press Esc during a capture to cancel; the page is put back exactly as it was.

## Privacy

PelaShot has no server, no account, no analytics and no ads, and makes no network requests. Captures are stored in your browser until you delete them. See [PRIVACY.md](PRIVACY.md).

## Install

**From the Chrome Web Store:** https://chromewebstore.google.com/detail/pelashot/dniffbgkgngadpdgneknedihlkahaijj

**From a release zip (works in Chrome, Edge and Brave):**

1. Download the latest zip from [Releases](https://github.com/pelaxix/pelashot/releases) and unzip it to a folder you will keep.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Click **Load unpacked** and pick the folder that contains `manifest.json`.

## Build from source

Needs a current LTS version of Node.js.

    npm install
    npm run build        # writes dist/, which is what you load unpacked
    npm test             # unit tests
    npm run e2e          # browser tests (needs Chrome for Testing, set CHROME_PATH if needed)
    npm run zip          # packs dist/ into a zip for the Web Store

### Project layout

- `src/background.ts` service worker: entry points and the scroll and capture loop
- `src/content.ts` injected on demand: measures, scrolls, hides and restores, pickers, progress
- `src/pages/` offscreen stitcher, popup, editor, history, settings
- `src/shared/` geometry, stitching, storage, file names, settings, PDF
- `src/ocr/` the worker that reads words off a picture with the bundled Tesseract engine
- `test-pages/` local pages that reproduce the tricky cases
- `tests/` unit and end to end tests

## Contributing

Bug reports and pull requests are welcome. For a capture bug, please include the page address (if it is public), your Chrome version, and which mode you used. Keep the privacy promise in mind: changes that send data off the device will not be accepted.

## License

[MIT](LICENSE). Bundled open source libraries are listed with their licenses in `licenses.txt`, among them the Tesseract engine and its English data (Apache-2.0), and the Nunito font is under the SIL Open Font License (`fonts/OFL.txt`).
