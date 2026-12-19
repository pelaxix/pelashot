import { describe, expect, it } from 'vitest';
import type { Edits, Item } from '../../src/shared/render';
import { editedText, hides, mapFrames, type FrameText, type TextLayer } from '../../src/shared/textlayer';
import type { DrawOp } from '../../src/shared/types';

// Two frames of a 100 px high window over a 160 px page: the second was taken 60 px further down
// and gives only its lower 60 px, so the two meet at y = 100 in the picture.
const ops: DrawOp[] = [
  { frame: 0, sx: 0, sy: 0, sw: 200, sh: 100, dx: 0, dy: 0 },
  { frame: 1, sx: 0, sy: 40, sw: 200, sh: 60, dx: 0, dy: 100 },
];
const size = { w: 200, h: 160 };
/** A word 40 x 10 at a place on the page, as each frame saw it. */
function frames(words: { x?: number; y: number; text: string; key: number; joined?: 1 }[], links: [number, number, number, number, string][] = []): Map<number, FrameText> {
  const out = new Map<number, FrameText>();
  [0, 60].forEach((scroll, f) => {
    const seen = words.filter((w) => w.y - scroll > -10 && w.y - scroll < 100);
    out.set(f, {
      words: seen.map((w) => (w.joined ? [w.x ?? 10, w.y - scroll, 40, 10, w.text, 1] : [w.x ?? 10, w.y - scroll, 40, 10, w.text])),
      keys: seen.map((w) => w.key),
      links: links.filter((l) => l[1] - scroll > -l[3] && l[1] - scroll < 100).map((l) => [l[0], l[1] - scroll, l[2], l[3], l[4]]),
    });
  });
  return out;
}

describe('mapFrames', () => {
  it('places each word where its pixels went, once, even where two frames meet', () => {
    const layer = mapFrames(frames([
      { y: 20, text: 'top', key: 1 }, { y: 70, text: 'both', key: 2 }, { y: 94.9, text: 'above-seam', key: 3 }, { y: 95, text: 'on-seam', key: 4 }, { y: 140, text: 'bottom', key: 5 },
    ]), ops, 1, size);
    expect(layer.words).toEqual([[10, 20, 40, 10, 'top'], [10, 70, 40, 10, 'both'], [10, 94.9, 40, 10, 'above-seam'], [10, 95, 40, 10, 'on-seam'], [10, 140, 40, 10, 'bottom']]);
  });

  it('puts words in reading order whatever frame they came from, and keeps the mark of a joined word', () => {
    const layer = mapFrames(frames([{ y: 140, text: 'last', key: 9 }, { y: 20, text: 'H', key: 1 }, { x: 50, y: 20, text: '2', key: 2, joined: 1 }, { y: 110, text: 'middle', key: 5 }]), ops, 1, size);
    expect(layer.words.map((w) => w[4])).toEqual(['H', '2', 'middle', 'last']);
    expect(layer.words.map((w) => w[5])).toEqual([undefined, 1, undefined, undefined]);
  });

  it('scales to image pixels, and leaves out a word that the edge of the picture cuts through', () => {
    // The picture is 400 by 320 image pixels. "cut" and "lower" stick out of it by more than a
    // sliver, so their hidden letters are not given away. "sliver" and "low" stick out by less than
    // a letter and are trimmed to the picture.
    const layer = mapFrames(frames([{ x: 170, y: 20, text: 'cut', key: 1 }, { x: 161, y: 40, text: 'sliver', key: 2 }, { x: 10, y: 152, text: 'low', key: 3 },
      { x: 60, y: 153, text: 'lower', key: 4 }, { x: 190, y: 50, text: 'gone', key: 5 }]), ops, 2, size);
    expect(layer.words).toEqual([[322, 80, 78, 20, 'sliver'], [20, 304, 80, 16, 'low']]);
  });

  it('drops a word that two frames both claim at the same spot', () => {
    const twice = new Map<number, FrameText>([
      [0, { words: [[10, 95, 40, 9.9, 'seam']], keys: [7], links: [] }],
      [1, { words: [[10, 35.1, 40, 10, 'seam']], keys: [7], links: [] }],
    ]);
    expect(mapFrames(twice, ops, 1, size).words).toEqual([[10, 95, 40, 9.9, 'seam']]);
  });

  it('keeps a word that really shows twice, as a pinned header does when it is left in every frame', () => {
    const header = new Map<number, FrameText>([
      [0, { words: [[10, 5, 40, 10, 'Menu']], keys: [1], links: [] }],
      [1, { words: [[10, 45, 40, 10, 'Menu']], keys: [1], links: [] }],
    ]);
    expect(mapFrames(header, ops, 1, size).words).toEqual([[10, 5, 40, 10, 'Menu'], [10, 105, 40, 10, 'Menu']]);
  });

  it('makes one box of a link that two frames each show a part of', () => {
    const layer = mapFrames(frames([], [[10, 90, 60, 20, 'https://example.com/a'], [10, 30, 30, 10, 'https://example.com/b']]), ops, 1, size);
    expect(layer.links).toEqual([[10, 30, 30, 10, 'https://example.com/b'], [10, 90, 60, 20, 'https://example.com/a']]);
  });

  it('keeps separate boxes for a link that wraps over two lines', () => {
    const layer = mapFrames(frames([], [[100, 20, 80, 10, 'https://example.com/a'], [10, 32, 50, 10, 'https://example.com/a']]), ops, 1, size);
    expect(layer.links).toEqual([[100, 20, 80, 10, 'https://example.com/a'], [10, 32, 50, 10, 'https://example.com/a']]);
  });
});

const item = (type: Item['type'], more: Partial<Item>): Item => ({ id: 1, type, color: '#ff0000', width: 4, size: 20, opacity: 100, x: 0, y: 0, w: 0, h: 0, ...more });
const word = { x: 100, y: 100, w: 60, h: 20 }; // its middle is at 130, 110

describe('hides', () => {
  it('treats blur, pixelate and black-out as hiding everything they touch', () => {
    for (const type of ['blur', 'pixelate', 'blackout'] as const) {
      expect(hides(item(type, { x: 150, y: 90, w: 100, h: 15 }), word, 1)).toBe(true); // only a corner
      expect(hides(item(type, { x: 250, y: 105, w: -100, h: -50 }), word, 1)).toBe(true); // drawn right to left
      expect(hides(item(type, { x: 161, y: 100, w: 50, h: 20 }), word, 1)).toBe(false);
      expect(hides(item(type, { x: 150, y: 90, w: 100, h: 15, opacity: 10 }), word, 1)).toBe(true);
    }
  });

  it('lets the text show through a highlighter, an outline and a thin line', () => {
    expect(hides(item('highlighter', { points: [90, 110, 190, 110], width: 24, color: '#ffe14d' }), word, 1)).toBe(false);
    expect(hides(item('rect', { x: 90, y: 90, w: 100, h: 40 }), word, 1)).toBe(false);
    expect(hides(item('ellipse', { x: 90, y: 90, w: 100, h: 40 }), word, 1)).toBe(false);
    expect(hides(item('line', { x: 90, y: 110, w: 100, h: 0, width: 4 }), word, 1)).toBe(false);
    expect(hides(item('arrow', { x: 90, y: 110, w: 100, h: 0, width: 4 }), word, 1)).toBe(false);
  });

  it('counts a stroke as thick as the letters as scribbling the word out', () => {
    expect(hides(item('line', { x: 90, y: 110, w: 100, h: 0, width: 12 }), word, 1)).toBe(true);
    expect(hides(item('line', { x: 90, y: 110, w: 100, h: 0, width: 6 }), word, 2)).toBe(true); // 6 px at 2x is 12 image pixels
    expect(hides(item('line', { x: 90, y: 135, w: 100, h: 0, width: 12 }), word, 1)).toBe(false); // passes below it
    expect(hides(item('pen', { points: [90, 108, 120, 112, 170, 109], width: 14 }), word, 1)).toBe(true);
    expect(hides(item('pen', { points: [90, 108, 120, 112, 170, 109], width: 14, opacity: 40 }), word, 1)).toBe(false);
  });

  it('counts the thick border of a box or a ring when it runs over the middle of the word', () => {
    // The top edge of the box, and the top of the ring, pass through the word.
    expect(hides(item('rect', { x: 60, y: 110, w: 200, h: 100, width: 14 }), word, 1)).toBe(true);
    expect(hides(item('rect', { x: 260, y: 210, w: -200, h: -100, width: 14 }), word, 1)).toBe(true); // drawn from the far corner
    expect(hides(item('ellipse', { x: 30, y: 108, w: 200, h: 100, width: 14 }), word, 1)).toBe(true);
    // The same shapes drawn around the word leave it alone, and so does a thin border through it.
    expect(hides(item('rect', { x: 80, y: 80, w: 100, h: 60, width: 14 }), word, 1)).toBe(false);
    expect(hides(item('ellipse', { x: 60, y: 60, w: 140, h: 100, width: 14 }), word, 1)).toBe(false);
    expect(hides(item('rect', { x: 60, y: 110, w: 200, h: 100, width: 4 }), word, 1)).toBe(false);
  });

  it('counts a highlighter in a dark, strong colour as a marker pen', () => {
    const stroke = { points: [90, 110, 170, 110], width: 10 };
    expect(hides(item('highlighter', { ...stroke, color: '#000000' }), word, 1)).toBe(true);
    expect(hides(item('highlighter', { ...stroke, color: '#123' }), word, 1)).toBe(true);
    expect(hides(item('highlighter', { ...stroke, color: '#800000' }), word, 1)).toBe(true);
    expect(hides(item('highlighter', { ...stroke, color: '#000000', opacity: 80 }), word, 1)).toBe(true);
    // Yellow or pure red at full strength, and black at a third, all leave the words readable.
    expect(hides(item('highlighter', { ...stroke, color: '#ffe14d' }), word, 1)).toBe(false);
    expect(hides(item('highlighter', { ...stroke, color: '#ff0000' }), word, 1)).toBe(false);
    expect(hides(item('highlighter', { ...stroke, color: '#000000', opacity: 30 }), word, 1)).toBe(false);
    // A black stroke that passes beside the word does not hide it, nor does a hairline through it.
    expect(hides(item('highlighter', { points: [90, 160, 170, 160], width: 10, color: '#000000' }), word, 1)).toBe(false);
    expect(hides(item('highlighter', { points: [90, 110, 170, 110], width: 2, color: '#000000' }), word, 1)).toBe(false);
    // A colour that cannot be read is taken for dark, to be safe.
    expect(hides(item('highlighter', { ...stroke, color: 'rebeccapurple' }), word, 1)).toBe(true);
  });

  it('counts a label with a background, a step and a stamp when they cover the middle of the word', () => {
    expect(hides(item('text', { x: 110, y: 95, w: 80, h: 30, box: true, text: 'note' }), word, 1)).toBe(true);
    expect(hides(item('text', { x: 110, y: 95, w: 80, h: 30, box: false, text: 'note' }), word, 1)).toBe(false);
    expect(hides(item('text', { x: 140, y: 95, w: 80, h: 30, box: true, text: 'note' }), word, 1)).toBe(false);
    expect(hides(item('step', { x: 128, y: 112, size: 20, n: 1 }), word, 1)).toBe(true);
    expect(hides(item('step', { x: 170, y: 112, size: 20, n: 1 }), word, 1)).toBe(false);
    expect(hides(item('stamp', { x: 128, y: 112, size: 20, emoji: '✅' }), word, 1)).toBe(true);
  });
});

describe('editedText', () => {
  const layer: TextLayer = {
    v: 1,
    words: [[100, 100, 60, 20, 'keep'], [170, 100, 30, 20, 'me', 1], [100, 200, 60, 20, 'secret'], [400, 100, 60, 20, 'outside'], [100, 300, 60, 20, 'low']],
    links: [[100, 100, 100, 20, 'https://example.com/keep'], [100, 200, 60, 20, 'https://example.com/secret'], [280, 290, 100, 40, 'https://example.com/cut'], [600, 600, 50, 20, 'https://example.com/far']],
  };
  const full = { w: 800, h: 800 };
  const edits = (more: Partial<Edits>): Edits => ({ items: [], crop: null, outScale: 1, ...more });

  it('returns everything when nothing was edited', () => {
    const out = editedText(layer, edits({}), full, 1);
    expect(out.words).toEqual(layer.words);
    expect(out.links).toEqual(layer.links);
  });

  it('leaves out words and links under a redaction', () => {
    const out = editedText(layer, edits({ items: [item('blackout', { x: 90, y: 195, w: 30, h: 10 })] }), full, 1);
    expect(out.words.map((w) => w[4])).toEqual(['keep', 'me', 'outside', 'low']);
    expect(out.links.map((l) => l[4])).toEqual(['https://example.com/keep', 'https://example.com/cut', 'https://example.com/far']);
  });

  it('no longer joins a word to one that was left out', () => {
    const out = editedText(layer, edits({ items: [item('blackout', { x: 95, y: 95, w: 30, h: 30 })] }), full, 1);
    expect(out.words[0]).toEqual([170, 100, 30, 20, 'me']);
  });

  it('leaves out a word that the crop cuts through, since its text would give away the hidden letters', () => {
    // The left edge passes through "keep" and the right edge through "outside".
    const out = editedText(layer, edits({ crop: { x: 130, y: 80, w: 300, h: 300 } }), full, 1);
    expect(out.words).toEqual([[40, 20, 30, 20, 'me']]);
    // A line of text cut along its length goes too.
    expect(editedText(layer, edits({ crop: { x: 0, y: 0, w: 800, h: 110 } }), full, 1).words).toEqual([]);
    expect(editedText(layer, edits({ crop: { x: 0, y: 110, w: 800, h: 300 } }), full, 1).words.map((w) => w[4])).toEqual(['secret', 'low']);
  });

  it('keeps a word that only loses a sliver to the crop, trimmed to what is left', () => {
    const out = editedText(layer, edits({ crop: { x: 102, y: 103, w: 300, h: 100 } }), full, 1);
    expect(out.words).toEqual([[0, 0, 58, 17, 'keep'], [68, 0, 30, 17, 'me', 1]]);
  });

  it('keeps only what is inside the crop, measured from its corner, and resizes with the export', () => {
    const out = editedText(layer, edits({ crop: { x: 80, y: 80, w: 300, h: 250 }, outScale: 0.5 }), full, 1);
    expect(out.words).toEqual([[10, 10, 30, 10, 'keep'], [45, 10, 15, 10, 'me', 1], [10, 60, 30, 10, 'secret'], [10, 110, 30, 10, 'low']]);
    // The link that crosses the crop edge is cut to the part that is still in the picture.
    expect(out.links).toEqual([[10, 10, 50, 10, 'https://example.com/keep'], [10, 60, 30, 10, 'https://example.com/secret'], [100, 105, 50, 20, 'https://example.com/cut']]);
  });
});
