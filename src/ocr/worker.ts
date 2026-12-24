// The reader: finds the words in a picture. It runs in a worker of the page that asked, so the
// page stays usable while it works, and it runs the Tesseract engine from files that come with
// the extension. Nothing is fetched from anywhere else, and neither the picture nor the words
// leave this computer.
//
// The engine is tesseract.js-core, Tesseract compiled to WebAssembly. Its script is loaded with
// importScripts from the folder this file is in; its compiled code and the language file are
// handed over by the page, which loads each of them once for all the readers it starts.
//
// A strip of the picture arrives as plain pixels. It is redrawn as paper and ink (flatten.ts),
// enlarged, and given to the engine as a grey picture.
import { enlarged, flattenGrey, greyOf } from '../shared/flatten';
import type { FromReader, ToReader } from '../shared/readtext';

interface Engine {
  Init(path: null, language: string, mode: number, config: undefined): number;
  SetVariable(name: string, value: string): boolean;
  SetImageFile(turn: number, angle: number): number;
  Recognize(monitor: null): number;
  GetTSVText(page: number): string;
}
interface Core {
  FS: { writeFile(path: string, data: Uint8Array): void };
  TessBaseAPI: new () => Engine;
}
interface CoreOptions {
  /** Called by the engine's script in place of fetching and compiling the code itself. */
  instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void): object;
  /** Called by the engine while it reads, with a number from 0 to 100. */
  TesseractProgress(percent: number): void;
}
/** Defined by the engine's script once it is loaded. */
declare const TesseractCore: (options: CoreOptions) => Promise<Core>;

/** The engine's newer way of reading, a neural network that takes a line of text at a time. It is the only one these files hold. */
const LINE_READER = 1;
/**
 * How the engine looks for text: "sparse", every piece of text it can find, wherever it is. A
 * screenshot is not laid out like a printed page, and a sheet least of all.
 */
const LAYOUT = '11';
/**
 * How the engine tells ink from paper before it looks for lines of text: by comparing each pixel
 * with the ones around it (Sauvola's method), not with the picture as a whole. On the whole
 * picture, small grey print beside a black heading falls on the paper side and is lost. Once the
 * picture is redrawn the paper is white everywhere, so looking nearby is safe. The second number
 * is how much darker than its surroundings ink has to be; with the engine's own 0.34, light grey
 * letters were still lost.
 */
const INK_FROM_PAPER: [string, string][] = [['thresholding_method', '2'], ['thresholding_kfactor', '0.25']];

const scope = self as unknown as { postMessage(message: FromReader): void; onmessage: ((e: MessageEvent<ToReader>) => void) | null };
const say = (message: FromReader) => scope.postMessage(message);
const words = (e: unknown) => String((e as Error)?.message ?? e);

// The engine writes its remarks ("Detected 12 diacritics") where a program writes its errors, and
// in an extension the browser lists those as errors of the extension. They are kept here instead,
// the last few, so that a real failure can say what the engine made of it.
const remarks: string[] = [];
console.error = console.warn = (...parts: unknown[]) => { remarks.push(parts.join(' ')); if (remarks.length > 5) remarks.shift(); };
const why = (e: unknown) => `${words(e)}${remarks.length ? ` (${remarks[remarks.length - 1]})` : ''}`;

let core: Core | null = null;
let engine: Engine | null = null;
/** The picture being read, for reports of how far it is. */
let reading = 0;

async function start(m: Extract<ToReader, { type: 'start' }>): Promise<void> {
  importScripts(m.core);
  core = await TesseractCore({
    instantiateWasm(imports, done) {
      WebAssembly.instantiate(m.module, imports).then((instance) => done(instance, m.module), (e) => say({ type: 'failed', why: why(e) }));
      return {};
    },
    // The engine spends the first third on finding where the text is, and reports nothing meanwhile.
    TesseractProgress(percent) { say({ type: 'progress', id: reading, part: Math.min(1, Math.max(0, (percent - 30) / 70)) }); },
  });
  core.FS.writeFile('./eng.traineddata', new Uint8Array(m.data));
  engine = new core.TessBaseAPI();
  if (engine.Init(null, 'eng', LINE_READER, undefined) === -1) throw new Error('The text reader could not start');
  engine.SetVariable('tessedit_pageseg_mode', LAYOUT);
  for (const [name, value] of INK_FROM_PAPER) engine.SetVariable(name, value);
  say({ type: 'ready' });
}

function read(m: Extract<ToReader, { type: 'read' }>): void {
  if (!core || !engine) throw new Error('The text reader has not started');
  reading = m.id;
  const grey = flattenGrey(greyOf(new Uint8ClampedArray(m.rgba), m.w * m.h), m.w, m.h, m.scale);
  const big = enlarged(grey, m.w, m.h, m.up);
  // The plainest kind of picture file the engine opens: a line of text that says how large it
  // is, then one byte for each pixel.
  const head = new TextEncoder().encode(`P5\n${big.w} ${big.h}\n255\n`);
  const file = new Uint8Array(head.length + big.data.length);
  file.set(head);
  file.set(big.data, head.length);
  core.FS.writeFile('/input', file);
  engine.SetVariable('user_defined_dpi', String(m.dpi));
  if (engine.SetImageFile(1, 0) === 1) throw new Error('The text reader could not open the picture');
  engine.Recognize(null);
  say({ type: 'done', id: m.id, tsv: engine.GetTSVText(0) });
}

scope.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'start') start(m).catch((err) => say({ type: 'failed', why: why(err) }));
  else if (m.type === 'read') {
    try { read(m); } catch (err) { say({ type: 'failed', id: m.id, why: why(err) }); }
  }
};
