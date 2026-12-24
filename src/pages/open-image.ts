// Opening a picture that is not a capture: chosen from the computer, pasted from the clipboard or
// dropped on the page. The editor page, opened without a capture, is the "open an image" screen.
// Pasting or dropping a picture also works on a capture in the editor and on the History page.
import { CannotOpen, droppedPicture, IMAGE_KINDS, IMAGE_TYPES, importImage, importTitle, looksLikeImage } from '../shared/import';
import type { CaptureRecord } from '../shared/types';
import { h, toast } from '../shared/ui';

export interface ImportApi {
  /** Shows the pictures that were just opened: there is always at least one. */
  show(made: CaptureRecord[]): void | Promise<void>;
  /** True while something is being dragged out of this page, which is not a file to open. */
  draggingOut?(): boolean;
}

const PASTE_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘V' : 'Ctrl+V';
const ONLINE = `The browser passed on only the address of that picture, and PelaShot does not go online to get it. Right-click the picture on its page, choose Copy image, then press ${PASTE_KEY} here.`;
const NOT_A_PICTURE = `That is not a picture PelaShot can open. It opens ${IMAGE_KINDS} files.`;

export function setupImport(api: ImportApi) {
  let card: HTMLElement | null = null;
  let message: HTMLElement | null = null;
  let pick: HTMLButtonElement | null = null;
  let busy = false;

  /** Says something to the person: on the open screen when it is showing, else as a passing note. */
  function say(text: string, problem = true): void {
    if (message) { message.textContent = text; message.classList.toggle('plain', !problem); }
    else if (text) toast(text, problem ? 6000 : 2200);
  }

  async function open(files: File[], pasted: boolean): Promise<void> {
    if (busy) return;
    const pictures = files.filter(looksLikeImage);
    if (!pictures.length) { say(NOT_A_PICTURE); return; }
    busy = true;
    if (pick) pick.disabled = true;
    const made: CaptureRecord[] = [];
    let problem = '';
    try {
      for (let i = 0; i < pictures.length; i++) {
        say(pictures.length > 1 ? `Opening ${i + 1} of ${pictures.length}…` : 'Opening…', false);
        try {
          made.push(await importImage(pictures[i], importTitle(pictures[i].name, pasted)));
        } catch (e) {
          problem = e instanceof CannotOpen ? e.message : `Could not open the picture. ${String((e as Error)?.message ?? e)}`;
        }
      }
      const failed = files.length - made.length;
      if (!made.length) { say(failed > 1 ? `None of the ${failed} files could be opened. PelaShot opens ${IMAGE_KINDS} files.` : problem); return; }
      if (failed) toast(`${failed} of ${files.length} files could not be opened.`, 6000);
      else say('', false);
      await api.show(made);
    } catch (e) {
      say(`Could not open the picture. ${String((e as Error)?.message ?? e)}`);
    } finally {
      busy = false;
      if (pick) pick.disabled = false;
    }
  }

  const has = (e: DragEvent, type: string) => !!e.dataTransfer && [...e.dataTransfer.types].includes(type);
  /** True while something of this page itself is being dragged. */
  let ownDrag = false;
  window.addEventListener('dragstart', () => { ownDrag = true; }, true);
  window.addEventListener('dragend', () => { ownDrag = false; }, true);
  const inField = (e: DragEvent) => !!(e.target as HTMLElement | null)?.matches?.('input, textarea, select');
  /**
   * Whether a drag is this page's business: files, and a picture or link from another page. Left
   * alone, the browser would open the address of such a picture in a tab of its own.
   */
  const ours = (e: DragEvent) => has(e, 'Files') || (has(e, 'text/uri-list') && !ownDrag && !inField(e));
  const draggingOut = () => api.draggingOut?.() ?? false;

  /** Opens what was dropped: its files, or else the picture that its address holds. */
  async function dropped(files: File[], list: string, html: string): Promise<void> {
    if (files.length) { await open(files, false); return; }
    const what = droppedPicture(list, html);
    if (what.kind === 'inline') {
      const blob = await fetch(what.url).then((r) => r.blob()).catch(() => null);
      if (blob) await open([new File([blob], '', { type: blob.type })], false); else say(NOT_A_PICTURE);
      return;
    }
    say(what.kind === 'online' ? ONLINE : what.kind === 'link' ? NOT_A_PICTURE
      : 'The browser did not pass on a file. Save the picture to a folder first, then open it from there.');
  }

  window.addEventListener('paste', (e) => {
    // Pasting into a field (a text note, a number) is the field's business.
    if ((e.target as HTMLElement | null)?.matches?.('input, textarea, select')) return;
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) {
      // Only the open screen takes a paste to mean "open this": elsewhere it may be meant for something else.
      if (message) say(`There is no picture on the clipboard. Copy one, then press ${PASTE_KEY} here.`);
      return;
    }
    e.preventDefault();
    void open(files, true);
  });
  // Without these the browser would show the dropped file itself instead.
  window.addEventListener('dragover', (e) => {
    if (!ours(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = draggingOut() ? 'none' : 'copy';
    card?.classList.toggle('over', !draggingOut());
  });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) card?.classList.remove('over'); });
  window.addEventListener('drop', (e) => {
    if (!ours(e)) return;
    e.preventDefault();
    card?.classList.remove('over');
    if (draggingOut()) return;
    // What was dropped can only be read right now, not after a wait.
    void dropped([...e.dataTransfer!.files], e.dataTransfer!.getData('text/uri-list'), e.dataTransfer!.getData('text/html'));
  });

  return {
    /** Turns the given part of the page into the "open an image" screen. */
    screen(stage: HTMLElement): void {
      const input = h('input', { type: 'file', accept: IMAGE_TYPES.join(','), multiple: true, hidden: true, id: 'importFile' });
      input.addEventListener('change', () => {
        const files = [...(input.files ?? [])];
        input.value = '';
        if (files.length) void open(files, false);
      });
      pick = h('button', { class: 'primary', id: 'importPick', onclick: () => input.click() }, 'Choose an image');
      message = h('p', { id: 'importMsg', role: 'status' });
      const icon = h('div', {});
      icon.innerHTML = '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="6" y="9" width="36" height="30" rx="5"/><circle cx="17" cy="20" r="3.5"/><path d="M6 33l10-9 8 7 6-5 12 10"/></svg>';
      card = h('div', { id: 'import' },
        icon,
        h('h2', {}, 'Open an image'),
        h('p', {}, 'Add arrows, notes and blur to a picture you already have, then save it like any capture.'),
        pick, input,
        h('p', { class: 'muted' }, `You can also paste a picture with ${PASTE_KEY}, or drop a file here.`),
        h('p', { class: 'muted' }, `${IMAGE_KINDS}. The picture stays on this computer.`),
        message,
      );
      stage.replaceChildren(card);
    },
  };
}
