import { describe, expect, it } from 'vitest';
import { inflateSync } from 'node:zlib';
import { PDFArray, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { Codes, PdfText, linkRects, textContent, wordsIn, type Place } from '../../src/shared/pdftext';
import type { LinkBox, Word } from '../../src/shared/textlayer';
import { readPdf, wordsOf } from '../pdfread';

/** A picture slice of rows 100 to 500 placed 10 points in from the left, its top 500 points up, at half a point per pixel. */
const place: Place = { x: 10, top: 500, ptPerPx: 0.5, sliceTop: 100, sliceH: 400 };
const lines = (words: Word[], p = place, codes = new Codes()) => textContent(words, p, 'F', codes).split('\n');

describe('the codes that stand for characters', () => {
  it('writes ordinary characters as themselves, two bytes each', () => {
    expect(new Codes().encode('Aé日')).toEqual({ hex: '004100E965E5', count: 3 });
  });

  it('gives each character beyond the first 65,536 a code of its own, and the same one each time', () => {
    const codes = new Codes();
    expect(codes.encode('a😀b😀🚀')).toEqual({ hex: '0061D8000062D800D801', count: 5 });
    expect(codes.encode('🚀')).toEqual({ hex: 'D801', count: 1 });
    // The table says which characters those codes are: U+1F600 and U+1F680, as the pairs UTF-16 uses.
    const table = codes.table();
    expect(table).toContain('<D800> <D83DDE00>');
    expect(table).toContain('<D801> <D83DDE80>');
  });

  it('never writes half of a pair, and falls back when the spare codes run out', () => {
    const codes = new Codes();
    expect(codes.encode('\ud83d')).toEqual({ hex: 'FFFD', count: 1 });
    let all = '';
    for (let i = 0; i < 0x800; i++) all += String.fromCodePoint(0x20000 + i);
    expect(codes.encode(all).hex.slice(-4)).toBe('DFFF');
    expect(codes.encode(String.fromCodePoint(0x2f000))).toEqual({ hex: 'FFFD', count: 1 });
    expect(codes.encode(String.fromCodePoint(0x20005))).toEqual({ hex: 'D805', count: 1 });
  });

  it('lists every code in a table that keeps to the rules of the format', () => {
    const codes = new Codes();
    codes.encode('😀');
    const table = codes.table().split('\n');
    expect(table).toContain('<4100> <41FF> <4100>');
    expect(table).toContain('<0000> <00FF> <0000>');
    expect(table).toContain('<FF00> <FFFF> <FF00>');
    // The block the spare codes come from is not also listed as ordinary characters.
    expect(table.filter((l) => /^<D[89A-F]00> <D[89A-F]FF>/.test(l))).toEqual([]);
    // No more than 100 rows in a block, and each block says how many rows it has.
    for (let i = 0; i < table.length; i++) {
      const m = /^(\d+) begin(bfrange|bfchar)$/.exec(table[i]);
      if (!m) continue;
      const n = Number(m[1]);
      expect(n).toBeLessThanOrEqual(100);
      expect(table[i + n + 1]).toBe(`end${m[2]}`);
      expect(table.slice(i + 1, i + n + 1).every((row) => row.startsWith('<'))).toBe(true);
    }
    // 248 rows of ordinary characters in blocks of at most 100, and one block for the spare code.
    expect(table.filter((l) => /^\d+ beginbf/.test(l))).toEqual(['100 beginbfrange', '100 beginbfrange', '48 beginbfrange', '1 beginbfchar']);
  });
});

describe('placing words on a page', () => {
  it('gives a word to the page that holds its middle, and to no other', () => {
    const words: Word[] = [[0, 80, 50, 10, 'above'], [0, 95, 50, 10, 'boundary'], [0, 94, 50, 10, 'justabove'], [0, 480, 50, 30, 'low'], [0, 490, 50, 30, 'next']];
    expect(wordsIn(words, 100, 400).map((w) => w[4])).toEqual(['boundary', 'low']);
    expect(wordsIn(words, 0, 100).map((w) => w[4])).toEqual(['above', 'justabove']);
    expect(wordsIn(words, 500, 400).map((w) => w[4])).toEqual(['next']);
  });

  it('stretches each word over exactly its own pixels, with a space after it', () => {
    // 60 px wide and 20 px high at half a point per pixel: 30 pt of five letters, each half of the 10 pt font size wide, so 120%.
    expect(lines([[20, 120, 60, 20, 'Hello'], [90, 120, 40, 20, 'you']])).toEqual([
      'q BT 3 Tr',
      '/F 10 Tf',
      '120 Tz 1 0 0 1 20 480 Tm <00480065006C006C006F0020> Tj',
      '133.333 Tz 1 0 0 1 55 480 Tm <0079006F00750020> Tj',
      'ET Q',
      '',
    ]);
  });

  it('names the font again only when the size changes', () => {
    const out = lines([[0, 100, 40, 20, 'a'], [50, 100, 40, 20, 'b'], [0, 140, 40, 30, 'c'], [50, 140, 40, 30, 'd'], [0, 200, 40, 20, 'e']]);
    expect(out.filter((l) => l.endsWith(' Tf'))).toEqual(['/F 10 Tf', '/F 15 Tf', '/F 10 Tf']);
  });

  it('writes pieces that carry straight on from each other as one word, over the box around them all', () => {
    // "H" "2" "O," where the 2 sits lower and is smaller, then a separate word.
    const out = lines([[100, 200, 12, 18, 'H'], [112, 206, 8, 16, '2', 1], [120, 200, 18, 18, 'O,', 1], [144, 200, 30, 18, 'is']]);
    expect(out.slice(1, -2)).toEqual([
      // Left 100, right 138, top 200, bottom 222 in pixels: 19 pt wide, 11 pt high, four letters.
      '/F 11 Tf',
      '86.364 Tz 1 0 0 1 60 439 Tm <00480032004F002C0020> Tj',
      '/F 9 Tf',
      '166.667 Tz 1 0 0 1 82 441 Tm <006900730020> Tj',
    ]);
  });

  it('does not join pieces that have room between them in the picture, whatever their mark says', () => {
    const out = lines([[100, 200, 40, 20, 'left'], [200, 200, 40, 20, 'right', 1]]);
    expect(out.filter((l) => l.endsWith(' Tj')).map((l) => l.split(' Tm ')[1])).toEqual(['<006C0065006600740020> Tj', '<007200690067006800740020> Tj']);
  });

  it('leaves out the space where a word goes on at the start of the next line', () => {
    const out = lines([[300, 200, 80, 20, 'unbreak'], [10, 224, 40, 20, 'able', 1], [60, 224, 30, 20, 'end']]);
    expect(out.filter((l) => l.endsWith(' Tj')).map((l) => l.split(' Tm ')[1])).toEqual([
      '<0075006E0062007200650061006B> Tj',
      '<00610062006C00650020> Tj',
      '<0065006E00640020> Tj',
    ]);
  });

  it('writes right-to-left lines from their left end, each such word last letter first', () => {
    // As read: "שלום" on the right, then "עולם" to its left, then a comma that touches it, then "ok".
    const out = lines([[300, 200, 60, 20, 'שלום'], [230, 200, 60, 20, 'עולם'], [222, 200, 8, 20, ',', 1], [150, 200, 30, 20, 'ok']]);
    const hex = (s: string) => [...s].map((c) => c.codePointAt(0)!.toString(16).padStart(4, '0').toUpperCase()).join('');
    expect(out.filter((l) => l.endsWith(' Tj')).map((l) => l.split(' Tm ')[1])).toEqual([
      `<${hex('ok ')}> Tj`,
      `<${hex(',םלוע ')}> Tj`,
      `<${hex('םולש ')}> Tj`,
    ]);
    // The comma and its word are one piece, from the comma's left edge to the word's right edge: 34 pt of five letters.
    expect(out.find((l) => l.includes(hex(',םלוע')))).toMatch(/^136 Tz 1 0 0 1 121 440 Tm /);
  });

  it('drops characters that take no room, and words too small to matter', () => {
    const out = lines([[0, 200, 40, 20, 'so\u00adft'], [50, 200, 40, 20, '\u200b'], [100, 200, 40, 20, 'a\u0007b'], [150, 200, 40, 0.3, 'flat'], [200, 200, 0.3, 20, 'thin']]);
    expect(out.filter((l) => l.endsWith(' Tj')).map((l) => l.split(' Tm ')[1])).toEqual(['<0073006F006600740020> Tj', '<006100620020> Tj']);
    expect(textContent([], place, 'F', new Codes())).toBe('');
    expect(textContent([[0, 200, 40, 20, '\u200b']], place, 'F', new Codes())).toBe('');
  });
});

describe('placing links on a page', () => {
  const links: LinkBox[] = [
    [20, 90, 100, 30, 'https://example.com/a'],
    [20, 300, 100, 30, 'mailto:someone@example.com'],
    [20, 480, 100, 40, 'tel:+15551234'],
    [20, 600, 100, 30, 'https://example.com/below'],
    [20, 350, 100, 30, 'javascript:alert(1)'],
    [20, 400, 100, 30, 'file:///etc/passwd'],
    [20, 420, 100, 30, 'data:text/html,hello'],
  ];

  it('cuts each link to the part on the page and keeps only addresses that are safe to open', () => {
    expect(linkRects(links, place)).toEqual([
      { rect: [20, 490, 70, 500], url: 'https://example.com/a' },
      { rect: [20, 385, 70, 400], url: 'mailto:someone@example.com' },
      { rect: [20, 300, 70, 310], url: 'tel:+15551234' },
    ]);
  });
});

describe('a PDF with the words in it, read back by another program', () => {
  const words: Word[] = [
    [40, 40, 100, 20, 'Hello'], [150, 40, 110, 20, 'world,'], [270, 40, 60, 20, 'naïve'], [340, 40, 120, 20, 'Ελληνικά'], [470, 40, 160, 20, '日本語のテキスト'],
    [40, 100, 90, 20, 'emoji😀x'], [140, 100, 40, 20, 'foo'], [180, 100, 10, 20, '(', 1], [190, 100, 40, 20, 'bar', 1], [230, 100, 10, 20, ')', 1],
    [250, 100, 14, 20, 'H'], [264, 106, 10, 18, '2', 1], [274, 100, 14, 20, 'O', 1], [300, 100, 10, 20, 'a'], [320, 100, 10, 20, 'I'],
    [500, 160, 80, 20, 'שלום'], [410, 160, 80, 20, 'עולם'],
    // The first page ends at row 800. This word lies across the cut with its middle above it, so the first page has it.
    [40, 788, 100, 20, 'cut'], [40, 830, 120, 20, 'second'], [170, 830, 60, 20, 'page'],
  ];
  const links: LinkBox[] = [[40, 40, 100, 20, 'https://example.com/hello?q=1&x=y'], [150, 780, 200, 40, 'https://example.com/ü?q=日本'], [40, 830, 120, 20, 'javascript:alert(1)']];

  async function build() {
    const doc = await PDFDocument.create();
    const text = await PdfText.start(doc);
    // Two pages of 600 by 600 points, each showing 800 rows of the picture at three quarters of a point per pixel.
    for (let i = 0; i < 2; i++) await text.addPage(doc.addPage([600, 600]), words, links, { x: 0, top: 600, ptPerPx: 0.75, sliceTop: i * 800, sliceH: 800 });
    await text.finish();
    return doc.save();
  }

  it('gives back the same words, in reading order, on the right pages', async () => {
    const pages = await readPdf(await build());
    expect(pages.length).toBe(2);
    expect(pages[0].lines).toEqual(['Hello world, naïve Ελληνικά 日本語のテキスト', 'emoji😀x foo(bar) H2O a I', 'שלום עולם', 'cut']);
    expect(pages[1].lines).toEqual(['second page']);
    expect(wordsOf(pages)).toEqual(['Hello', 'world,', 'naïve', 'Ελληνικά', '日本語のテキスト', 'emoji😀x', 'foo(bar)', 'H2O', 'a', 'I', 'שלום', 'עולם', 'cut', 'second', 'page']);
  });

  it('puts each word where its pixels are', async () => {
    const [first, second] = await readPdf(await build());
    const at = (page: typeof first, str: string) => page.items.find((it) => it.str === str)!;
    // "Hello world, naïve Ελληνικά 日本語のテキスト" is one run of same-sized words for this reader: from x 40 to 630 px.
    const line = at(first, 'Hello world, naïve Ελληνικά 日本語のテキスト');
    expect(line.x).toBeCloseTo(30, 2);
    expect(line.y).toBeCloseTo(600 - 60 * 0.75, 2);
    expect(line.w).toBeCloseTo(590 * 0.75, 1);
    expect(line.h).toBeCloseTo(15, 2);
    const cut = at(first, 'cut');
    // Only its upper 12 rows are on this page, so that is the part that can be selected here.
    expect([cut.x, cut.y, cut.w, cut.h].map((v) => Math.round(v * 100) / 100)).toEqual([30, 0, 75, 9]);
    const next = at(second, 'second page');
    expect([next.x, next.y].map((v) => Math.round(v * 100) / 100)).toEqual([30, 600 - 50 * 0.75]);
    expect(next.w).toBeCloseTo(190 * 0.75, 1);
  });

  it('carries the links, cut at the page edge, with addresses any reader can open', async () => {
    const [first, second] = await readPdf(await build());
    expect(first.links).toEqual([
      { rect: [30, 555, 105, 570], url: 'https://example.com/hello?q=1&x=y' },
      { rect: [112.5, 0, 262.5, 15], url: 'https://example.com/%C3%BC?q=%E6%97%A5%E6%9C%AC' },
    ]);
    expect(second.links).toEqual([{ rect: [112.5, 585, 262.5, 600], url: 'https://example.com/%C3%BC?q=%E6%97%A5%E6%9C%AC' }]);
  });

  it('draws nothing: the text is written in the mode that is never painted', async () => {
    const doc = await PDFDocument.load(await build());
    const page = doc.getPage(0);
    const contents = page.node.get(PDFName.of('Contents'));
    const refs = contents instanceof PDFArray ? contents.asArray() : [contents!];
    const stream = refs.map((r) => inflateSync(Buffer.from((doc.context.lookup(r) as PDFRawStream).contents)).toString('latin1')).join('\n');
    expect(stream.startsWith('q BT 3 Tr\n')).toBe(true);
    expect(stream.trimEnd().endsWith('ET Q')).toBe(true);
    // Nothing but text placement between the two: no painting, no other text mode.
    for (const l of stream.trim().split('\n').slice(1, -1)) expect(l).toMatch(/^(\/\S+ [\d.]+ Tf|[\d.]+ Tz 1 0 0 1 -?[\d.]+ -?[\d.]+ Tm <[0-9A-F]+> Tj)$/);
  });
});
