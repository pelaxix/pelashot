// Has the words of a capture read off its picture, for the page that asks. The work is done by
// readers (src/ocr/worker.ts), each a worker of this page with its own copy of the engine. This
// file starts them, cuts the picture into strips, hands each reader a strip whenever it is free,
// and puts what they find together. Everything comes from the extension's own files and stays
// on this computer.
import { TileStore } from '../shared/export';
import { joinStrips, readPlan, readsOfStrip, toWords, type FromReader, type Read, type Strip, type ToReader } from '../shared/readtext';
import { drawBase } from '../shared/render';
import type { Word } from '../shared/textlayer';
import type { CaptureRecord } from '../shared/types';

/**
 * The engine comes in two builds: one for processors that can work on several numbers at once,
 * which is nearly all of them, and a slower one that runs anywhere. The browser refuses to
 * compile the first where it cannot run, and then the second is taken.
 */
const ENGINES = ['tesseract-core-relaxedsimd-lstm', 'tesseract-core-lstm'];
/** More readers than this bring little: they share the processor with everything else. */
const MOST_READERS = 4;

const file = (name: string) => chrome.runtime.getURL(`ocr/${name}`);

async function engine(): Promise<{ core: string; module: WebAssembly.Module }> {
  let failure: unknown;
  for (const name of ENGINES) {
    try { return { core: file(`${name}.js`), module: await WebAssembly.compileStreaming(fetch(file(`${name}.wasm`))) }; } catch (e) { failure = e; }
  }
  throw failure;
}

/** What the engine knows about English. The file is packed with gzip, as its makers ship it. */
async function language(): Promise<ArrayBuffer> {
  const packed = await (await fetch(file('eng.traineddata.gz'))).arrayBuffer();
  const start = new Uint8Array(packed, 0, 2);
  // Already unpacked on the way here, should the browser ever decide to do that for a .gz file.
  if (start[0] !== 0x1f || start[1] !== 0x8b) return packed;
  return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

export interface Reading {
  /** The words that were found, or null when the reading was stopped. */
  words: Promise<Word[] | null>;
  stop(): void;
}

/**
 * Reads the words off the picture of a capture, as it was taken: without the edits, like the
 * words a page gives. `progress` is told how far it is, from 0 to 1.
 */
export function readPicture(rec: CaptureRecord, progress: (part: number) => void): Reading {
  let stop = (): void => {};
  const words = new Promise<Word[] | null>((resolve, reject) => {
    const readers: Worker[] = [];
    const store = new TileStore(rec.id, rec, 2);
    let over = false;
    const end = (then: () => void): void => {
      if (over) return;
      over = true;
      for (const r of readers) r.terminate();
      store.close();
      then();
    };
    const fail = (e: unknown): void => end(() => reject(e instanceof Error ? e : new Error(String(e))));
    stop = () => end(() => resolve(null));

    const run = async (): Promise<void> => {
      const wanted = Math.max(1, Math.min(MOST_READERS, (navigator.hardwareConcurrency || 2) - 1));
      const plan = readPlan(rec.width, rec.height, rec.scale, rec.mode === 'image', wanted);
      const [{ core, module }, data] = await Promise.all([engine(), language()]);
      if (over) return;

      // The pixels of a strip, one strip at a time: they all come off the same canvas.
      const canvas = new OffscreenCanvas(rec.width, Math.max(...plan.strips.map((s) => s.h)));
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      let line: Promise<unknown> = Promise.resolve();
      const pixels = (strip: Strip): Promise<ArrayBuffer> => {
        const made = line.then(async () => {
          await store.loadRange(strip.y, strip.h);
          // White underneath, so that the see-through parts of an opened picture are paper.
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, rec.width, strip.h);
          drawBase(ctx, store, 0, strip.y, rec.width, strip.h, 0, 0, rec.width, strip.h);
          return ctx.getImageData(0, 0, rec.width, strip.h).data.buffer as ArrayBuffer;
        });
        line = made.catch(() => {});
        return made;
      };

      const found: Read[][] = [];
      const far = new Array<number>(plan.strips.length).fill(0);
      const report = (): void => progress(far.reduce((a, b) => a + b, 0) / far.length);
      let next = 0, left = plan.strips.length;
      const give = (reader: Worker): void => {
        const id = next++;
        if (id >= plan.strips.length) return;
        const strip = plan.strips[id];
        pixels(strip).then((rgba) => {
          if (over) return;
          const message: ToReader = { type: 'read', id, rgba, w: rec.width, h: strip.h, scale: plan.scale, up: plan.up, dpi: plan.dpi };
          reader.postMessage(message, [rgba]);
        }, fail);
      };
      for (let i = 0; i < Math.min(wanted, plan.strips.length); i++) {
        const reader = new Worker(file('worker.js'));
        readers.push(reader);
        reader.onerror = (e) => fail(new Error(e.message || 'The text reader could not start'));
        reader.onmessage = (e: MessageEvent<FromReader>) => {
          const m = e.data;
          if (over) return;
          if (m.type === 'failed') { fail(new Error(m.why)); return; }
          // A strip is not shown as finished before its words are in.
          if (m.type === 'progress') { far[m.id] = Math.max(far[m.id], 0.95 * m.part); report(); return; }
          if (m.type === 'done') {
            found[m.id] = readsOfStrip(m.tsv, plan.strips[m.id], plan.up, { w: rec.width, h: rec.height });
            far[m.id] = 1;
            report();
            if (--left === 0) { end(() => resolve(toWords(joinStrips(found)))); return; }
          }
          give(reader);
        };
        const start: ToReader = { type: 'start', core, module, data };
        reader.postMessage(start);
      }
    };
    run().catch(fail);
  });
  return { words, stop: () => stop() };
}
