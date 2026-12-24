// Export options beyond image download: PDF, save to a chosen folder, print and drag-out.
import { kvGet, kvSet, updateCapture } from '../shared/db';
import { outputSize, renderPieces, type TileStore } from '../shared/export';
import { chooseFolder, forgetFolder, getFolder, writableFolder, writeToFolder } from '../shared/folder';
import { buildPdf, type Paper, type PdfOptions } from '../shared/pdf';
import { withReads } from '../shared/readtext';
import type { Edits } from '../shared/render';
import { downloadUrls, fileNames, nextCounter } from '../shared/save';
import { getSettings, onSettingsChanged, setSettings } from '../shared/settings';
import { textKey, type TextLayer } from '../shared/textlayer';
import type { CaptureRecord } from '../shared/types';
import { h, toast } from '../shared/ui';
import { readPicture, type Reading } from './reader';

export interface EditorApi {
  panel(): HTMLElement;
  record(): CaptureRecord;
  edits(): Edits;
  store(): TileStore;
  render(format?: 'png' | 'jpeg' | 'webp'): Promise<Blob[]>;
  flush(): void;
}

export function setupExtras(api: EditorApi) {
  const paper = h('select', { id: 'pdfPaper', title: 'PDF page size' },
    h('option', { value: 'long' }, 'One long page'), h('option', { value: 'a4' }, 'A4 pages'), h('option', { value: 'a3' }, 'A3 pages'),
    h('option', { value: 'letter' }, 'Letter pages'), h('option', { value: 'legal' }, 'Legal pages'), h('option', { value: 'custom' }, 'Custom size')) as HTMLSelectElement;
  const tick = (id: string, label: string, title = '') => {
    const box = h('input', { type: 'checkbox', id }) as HTMLInputElement;
    return { box, row: h('label', { class: 'hint', style: 'display:flex;gap:6px;align-items:center', title }, box, label) };
  };
  const millimetres = (id: string, title: string) => h('input', { type: 'number', id, min: 30, max: 5080, title, style: 'flex:1;min-width:0;width:0' }) as HTMLInputElement;
  const customW = millimetres('pdfCustomW', 'Page width in millimetres'), customH = millimetres('pdfCustomH', 'Page height in millimetres');
  const customRow = h('div', { class: 'row' }, h('span', {}, 'Size'), customW, h('span', { style: 'width:auto' }, '×'), customH, h('span', { style: 'width:auto' }, 'mm'));
  const landscape = tick('pdfLandscape', 'Landscape (pages on their side)');
  const margin = h('input', { type: 'number', id: 'pdfMargin', min: 0, max: 50, title: 'Page margin in millimetres' }) as HTMLInputElement;
  const marginRow = h('div', { class: 'row' }, h('span', {}, 'Margin'), margin, h('span', { style: 'width:auto' }, 'mm'));
  const header = tick('pdfHeader', 'Header and footer (title, URL, date)');
  const text = tick('pdfText', 'Searchable text and links', 'Puts the words and links of the page into the PDF, so you can search it, select and copy text, and click links. The picture stays the same.');
  const textNote = h('div', { class: 'hint', id: 'pdfTextNote', hidden: true });
  // Reading the words off the picture: a button where the capture has no words, a quieter one
  // where it has the page's own, and a bar with a way to stop while it is being done.
  const readButton = h('button', { id: 'readText', hidden: true, onclick: () => void readText() });
  const readBar = h('progress', { id: 'readBar', max: 1, value: 0 }) as HTMLProgressElement;
  const readRow = h('div', { class: 'row', id: 'readRow', hidden: true }, readBar, h('button', { id: 'readStop', title: 'Stop reading. Nothing is kept.', onclick: () => reading?.stop() }, 'Stop'));
  let reading: Reading | null = null;
  const where = h('div', { class: 'hint', id: 'saveWhere' });
  const useDownloads = h('button', { onclick: () => void setFolder(false) }, 'Use Downloads instead');
  const chip = h('div', { id: 'dragchip', title: 'Drag this into a chat or another app, or into a folder' });
  // The whole picture lies unseen over the chip, so that what is dragged is a picture and not a part
  // of the page. The browser hands the picture itself only for that: a File that a script adds to a
  // drag never leaves the browser, and a DownloadURL is only fetched by a folder or the desktop.
  const dragPicture = h('img', { id: 'dragpicture', alt: '', hidden: true });
  const chipLabel = h('span', {}, 'Drag the image from here into another app');
  let drag: { url: string; name: string } | null = null;
  let preparing: Promise<void> | null = null;
  /** True from the moment the picture is picked up from the chip until it is let go. */
  let draggingOut = false;

  /**
   * Saves files to the chosen folder, or to Downloads when there is none (or it stopped being
   * writable). The folder permission is checked first, while the click still counts as a user action.
   */
  async function deliver(make: () => Promise<Blob[]>, ext: string, note = ''): Promise<void> {
    toast('Preparing…', 120000);
    try {
      const s = await getSettings();
      const dir = s.useFolder ? await writableFolder(true) : null;
      const blobs = await make();
      const rec = api.record();
      const names = fileNames(rec, s, await nextCounter(), blobs.length, ext);
      let place = '';
      if (dir) {
        try { await writeToFolder(dir, blobs, names); place = `the folder "${dir.name}"`; } catch { /* fall through to Downloads */ }
      }
      if (!place) {
        const urls = blobs.map((b) => URL.createObjectURL(b));
        await downloadUrls(urls, names, s);
        setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 120000);
        place = `Downloads${s.subfolder ? `/${s.subfolder}` : ''}`;
        if (s.useFolder) place += ' (the chosen folder was not available)';
      }
      const said = blobs.length > 1 ? `Saved to ${place} in ${blobs.length} parts, because the picture is too tall for one file.` : `Saved to ${place}`;
      toast(note ? `${said}${blobs.length > 1 ? '' : '.'} ${note}` : said, blobs.length > 1 || note ? 7000 : 3500);
    } catch (e) {
      toast(`Could not save: ${String((e as Error).message ?? e)}`, 6000);
    }
  }

  /** What the panel says about the words of this capture, and whether reading the picture is on offer. */
  function showText(): void {
    const about = api.record().text;
    text.box.disabled = !about;
    if (!about) text.box.checked = false;
    let note = '';
    if (reading) note = 'Reading the words off the picture, here on this computer.';
    else if (!about) note = api.record().mode === 'image' ? 'An opened picture has no page text, so its PDF is a picture only.' : 'No page text was kept with this capture, so its PDF is a picture only.';
    else if (about.read === 'only') note = 'The words were read off the picture, so a letter may be wrong here and there, and there are no links.';
    else if (about.read) note = 'Words read off the picture were added to the page\'s own. A letter may be wrong in those.';
    else if (about.partial) note = 'Only part of this page\'s text could be read, so some of it will not be searchable.';
    textNote.textContent = note;
    textNote.hidden = !note;
    readRow.hidden = !reading;
    readButton.hidden = !!reading || !!about?.read;
    readButton.className = about ? 'link' : 'soft';
    readButton.textContent = about ? 'Read the picture too' : 'Read the text from the picture';
    readButton.title = about
      ? 'For words the page did not give as text: the cells of a sheet, a document an app draws itself, writing inside an image. They are read off the picture and added to the page\'s own words. Nothing leaves your browser.'
      : 'Finds the words in the picture itself, so that the PDF can be searched and its text copied. A long page takes a few seconds. Nothing leaves your browser.';
  }

  /** Has the words read off the picture and keeps them with the capture, beside any the page gave. */
  async function readText(): Promise<void> {
    if (reading) return;
    const rec = api.record();
    readBar.value = 0;
    const mine = reading = readPicture(rec, (part) => { readBar.value = part; });
    showText();
    try {
      const read = await mine.words;
      if (!read) return;
      const own = rec.text ? await kvGet<TextLayer>(textKey(rec.id)) : undefined;
      const words = withReads(own?.words ?? [], read);
      const added = words.length - (own?.words.length ?? 0);
      if (!added) { toast(own ? 'No more words were found in the picture.' : 'No words were found in the picture.', 4500); return; }
      const layer: TextLayer = { v: 1, words, links: own?.links ?? [] };
      if (own?.partial) layer.partial = true;
      await kvSet(textKey(rec.id), layer);
      const about: NonNullable<CaptureRecord['text']> = { words: words.length, links: layer.links.length, read: own ? 'too' : 'only' };
      if (layer.partial) about.partial = true;
      await updateCapture(rec.id, (c) => { c.text = about; });
      rec.text = about;
      // Asked for just now, so they go into the next PDF whatever the setting says.
      text.box.checked = true;
      toast(`${added.toLocaleString('en')} ${added === 1 ? 'word was' : 'words were'} read off the picture. ${added === 1 ? 'It goes' : 'They go'} into the PDF.`, 4500);
    } catch (e) {
      toast(`Could not read the text: ${String((e as Error).message ?? e)}`, 6000);
    } finally {
      reading = null;
      showText();
    }
  }

  const pdfChoice = (): PdfOptions => ({
    paper: paper.value as Paper, marginMm: Number(margin.value) || 0, header: header.box.checked, landscape: landscape.box.checked,
    customMm: { w: Number(customW.value) || 210, h: Number(customH.value) || 297 }, text: text.box.checked,
  });

  async function savePdf(): Promise<void> {
    api.flush();
    await deliver(async () => [await buildPdf([{ rec: api.record(), edits: api.edits() }], pdfChoice())], 'pdf');
  }

  /** Prints through the browser's own dialog, one page-shaped slice of the capture per sheet. */
  async function print(): Promise<void> {
    api.flush();
    toast('Preparing to print…', 120000);
    const area = h('div', { id: 'printArea' });
    const urls: string[] = [];
    try {
      const rec = api.record(), edits = api.edits();
      const out = outputSize(rec, edits);
      for await (const piece of renderPieces(rec, edits, api.store(), { background: '#ffffff', maxPieceHeight: Math.round(out.w * 1.28) })) {
        const url = URL.createObjectURL(await piece.canvas.convertToBlob({ type: 'image/png' }));
        urls.push(url);
        const img = new Image();
        img.src = url;
        await img.decode();
        area.append(img);
      }
      document.body.append(area);
      document.querySelector('.toast')?.remove();
      const cleanup = () => { area.remove(); urls.forEach((u) => URL.revokeObjectURL(u)); window.removeEventListener('afterprint', cleanup); };
      window.addEventListener('afterprint', cleanup);
      window.print();
    } catch (e) {
      area.remove();
      toast(`Could not print: ${String((e as Error).message ?? e)}`, 6000);
    }
  }

  async function showWhere(): Promise<void> {
    const s = await getSettings();
    const dir = s.useFolder ? await getFolder() : undefined;
    where.textContent = dir ? `Files are saved to the folder "${dir.name}".` : `Files are saved to Downloads${s.subfolder ? `/${s.subfolder}` : ''}.`;
    useDownloads.hidden = !dir;
  }

  async function setFolder(pick: boolean): Promise<void> {
    try {
      if (pick) {
        const name = await chooseFolder();
        if (!name) return;
        await setSettings({ useFolder: true });
        toast(`Files will be saved to "${name}"`);
      } else {
        await setSettings({ useFolder: false });
        await forgetFolder();
      }
    } catch (e) { toast(String((e as Error).message ?? e), 5000); }
    await showWhere();
  }

  /** Gets the image ready for dragging out. Starts when the pointer reaches the chip. */
  function prepareDrag(): Promise<void> {
    if (drag) return Promise.resolve();
    preparing ??= (async () => {
      chipLabel.textContent = 'Getting the image ready…';
      try {
        const [blob] = await api.render('png');
        const s = await getSettings();
        const rec = api.record();
        const [name] = fileNames(rec, s, 0, 1, 'png').map((n) => n.replace(/[:]/g, '_'));
        const url = URL.createObjectURL(blob);
        dragPicture.src = url;
        await new Promise<void>((resolve, reject) => { dragPicture.onload = () => resolve(); dragPicture.onerror = () => reject(new Error('The picture did not load')); });
        dragPicture.hidden = false;
        drag = { url, name };
        chipLabel.textContent = 'Ready: drag this into a chat, an app or a folder';
      } catch {
        chipLabel.textContent = 'Could not prepare the image';
      } finally { preparing = null; }
    })();
    return preparing;
  }

  return {
    build(): void {
      const panel = api.panel();
      const rec = api.record();
      if (rec.thumb) chip.append(h('img', { src: URL.createObjectURL(rec.thumb), alt: '', draggable: false }));
      chip.append(chipLabel, dragPicture);
      chip.addEventListener('pointerenter', () => void prepareDrag());
      // Until then there is nothing to pick up, so a press gets a word instead.
      chip.addEventListener('pointerdown', () => { if (!drag) { void prepareDrag(); toast('Still getting the image ready. Try again in a moment.'); } });
      chip.addEventListener('dragstart', (e) => {
        if (!drag || !e.dataTransfer) { e.preventDefault(); return; }
        e.dataTransfer.effectAllowed = 'copy';
        // The browser has put the picture in already, along with its address, which means nothing outside this page.
        for (const type of ['text/uri-list', 'text/html', 'text/plain']) e.dataTransfer.clearData(type);
        const box = chip.getBoundingClientRect();
        e.dataTransfer.setDragImage(chip, e.clientX - box.left, e.clientY - box.top);
        // For a folder or the desktop, which save it under its own name.
        e.dataTransfer.setData('DownloadURL', `image/png:${drag.name}:${drag.url}`);
        draggingOut = true;
      });
      chip.addEventListener('dragend', () => { draggingOut = false; });
      panel.append(
        h('hr'),
        h('div', { class: 'row' }, h('span', {}, 'PDF'), paper),
        customRow,
        landscape.row,
        marginRow,
        header.row,
        text.row,
        textNote,
        readButton,
        readRow,
        h('button', { id: 'savePdf', class: 'soft', title: 'Save as a PDF file', onclick: () => void savePdf() }, 'Save as PDF'),
        h('button', { id: 'print', class: 'soft', title: 'Print (Ctrl+P)', onclick: () => void print() }, 'Print'),
        h('hr'),
        where,
        h('button', { id: 'chooseFolder', title: 'Pick any folder, including a cloud-synced one', onclick: () => void setFolder(true) }, 'Choose a save folder…'),
        useDownloads,
        h('hr'),
        chip,
      );
      const sync = () => {
        marginRow.hidden = paper.value === 'long';
        landscape.row.hidden = paper.value === 'long' || paper.value === 'custom';
        customRow.hidden = paper.value !== 'custom';
      };
      // A capture has the page's words only if they were kept when it was taken.
      showText();
      void getSettings().then((s) => {
        paper.value = s.pdfPaper; margin.value = String(s.pdfMargin); header.box.checked = s.pdfHeader; landscape.box.checked = s.pdfLandscape;
        customW.value = String(s.pdfCustomW); customH.value = String(s.pdfCustomH); text.box.checked = s.pdfText && !!rec.text;
        sync();
      });
      const size = (el: HTMLInputElement, fallback: number) => { const v = Math.min(5080, Math.max(30, Number(el.value) || fallback)); el.value = String(v); return v; };
      paper.addEventListener('change', () => { sync(); void setSettings({ pdfPaper: paper.value as Paper }); });
      margin.addEventListener('change', () => void setSettings({ pdfMargin: Number(margin.value) || 0 }));
      customW.addEventListener('change', () => void setSettings({ pdfCustomW: size(customW, 210) }));
      customH.addEventListener('change', () => void setSettings({ pdfCustomH: size(customH, 297) }));
      landscape.box.addEventListener('change', () => void setSettings({ pdfLandscape: landscape.box.checked }));
      header.box.addEventListener('change', () => void setSettings({ pdfHeader: header.box.checked }));
      text.box.addEventListener('change', () => void setSettings({ pdfText: text.box.checked }));
      void showWhere();
      onSettingsChanged((changed) => { if (changed.includes('useFolder') || changed.includes('subfolder')) void showWhere(); });
    },
    /** The picture changed, so anything prepared from it is stale. */
    changed(): void {
      if (drag) URL.revokeObjectURL(drag.url);
      drag = null;
      dragPicture.hidden = true;
      dragPicture.removeAttribute('src');
      chipLabel.textContent = 'Drag the image from here into another app';
    },
    deliver,
    print,
    /** True while the picture is being dragged out of the page from the chip. */
    draggingOut: () => draggingOut,
  };
}
