// Gets a screenshot ready for the text reader. The engine was made for scanned paper: dark
// letters on a white sheet. A screen is not like that. A header row is white on purple, a status
// is white on a green pill, a cell is tinted, and a table is a grid of lines. The engine takes a
// filled box for one big blot and loses the words in it, and it drops words that sit in a box of
// lines.
//
// So the picture is redrawn as paper and ink. Every area of one colour that has things lying on
// it (a page, a cell, a bar, a button) is paper and turns white, whatever its colour. Everything
// else turns as dark as it differs from the paper beside it, so letters come out dark whether
// they were dark on light or light on dark, and faint letters come out darker than they were. The
// lines between two papers are taken out. What was black on white to begin with comes out as it
// went in.
//
// Nothing here knows about letters: it is arithmetic on pixels, and it never leaves the worker it
// runs in.

/** Neighbouring pixels this close in brightness belong to the same area. */
const SAME = 6;
/** What differs from its paper by no more than this is paper too: the grain of a compressed picture. */
const KNEE = 8;
/**
 * A faint thing is made darker, but no more than if its strongest pixel had differed from the
 * paper by this much. Without it a smudge would come out as black as a letter.
 */
const FLOOR = 96;

/** What a pixel is: something on a paper, paper, a line between two papers, or part of a picture that is left as it is. */
const INK = 0, PAPER = 1, BORDER = 2, KEPT = 3;
/** While the crossings of borders are looked for: part of one, and beside a border along its row. */
const JOIN = 4, BESIDE = 5;

/**
 * The picture as paper (255) and ink (towards 0), one byte for each pixel. `rgba` holds the
 * pixels as a canvas gives them, `scale` is how many of them make one CSS pixel of the page.
 */
export function flatten(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, scale: number): Uint8Array {
  return flattenGrey(greyOf(rgba, w * h), w, h, scale);
}

/** The brightness of each pixel, as the eye weighs red, green and blue. */
export function greyOf(rgba: Uint8ClampedArray | Uint8Array, n: number): Uint8Array {
  const lum = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) lum[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return lum;
}

/**
 * A grey picture made `up` times as large. The brightness between two pixels is worked out from
 * the four around the spot. The engine reads letters best when they are about 30 pixels tall,
 * and on a screen at 100% they are 10 to 15.
 */
export function enlarged(grey: Uint8Array, w: number, h: number, up: number): { data: Uint8Array; w: number; h: number } {
  if (up === 1 || w < 2 || h < 2) return { data: grey, w, h };
  const W = Math.round(w * up), H = Math.round(h * up);
  const data = new Uint8Array(W * H);
  const left = new Int32Array(W), part = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const sx = Math.min(w - 1, Math.max(0, (x + 0.5) / up - 0.5));
    left[x] = Math.min(w - 2, Math.floor(sx));
    part[x] = sx - left[x];
  }
  for (let y = 0, o = 0; y < H; y++) {
    const sy = Math.min(h - 1, Math.max(0, (y + 0.5) / up - 0.5));
    const row = Math.min(h - 2, Math.floor(sy)), fy = sy - row;
    const r0 = row * w, r1 = r0 + w;
    for (let x = 0; x < W; x++, o++) {
      const i = left[x], fx = part[x];
      const top = grey[r0 + i] + (grey[r0 + i + 1] - grey[r0 + i]) * fx;
      const bottom = grey[r1 + i] + (grey[r1 + i + 1] - grey[r1 + i]) * fx;
      data[o] = top + (bottom - top) * fy + 0.5;
    }
  }
  return { data, w: W, h: H };
}

/** The same for a picture that is already brightness only. The array is changed and returned. */
export function flattenGrey(lum: Uint8Array, w: number, h: number, scale: number): Uint8Array {
  const n = w * h, s = Math.max(1, scale);
  if (w < 8 || h < 8) return lum;
  const found = areasOf(lum, w, h);
  // A photo or a picture full of noise has no areas to speak of. It is read as it is.
  if (!found) return lum;
  const { id } = found;
  const { paper, large } = papersOf(lum, id, found.count, w, h, s);
  const what = new Uint8Array(n);
  let any = false;
  for (let i = 0; i < n; i++) if (paper[id[i]]) { what[i] = PAPER; any = true; }
  if (!any) return lum;
  borders(what, id, w, h, Math.round(4 * s));
  const { near, own } = nearestPaper(lum, what, id, large, w, h, found.spare, Math.round(6 * s));
  ink(lum, what, near, own, id, large, found.count, w, h, Math.round(16 * s));
  return lum;
}

/**
 * 1. Areas: pixels joined to the one on their left or above when nearly as bright. A soft
 * shadow or a gradient is one area, because it changes a little at a time. Each pixel gets the
 * number of its area. `spare` is working memory of the same size, handed back for the next step.
 */
function areasOf(lum: Uint8Array, w: number, h: number): { id: Int32Array; count: number; spare: Int32Array } | null {
  const n = w * h;
  const parent = new Int32Array(n);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r];
    while (parent[i] !== r) { const next = parent[i]; parent[i] = r; i = next; }
    return r;
  };
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      parent[i] = i;
      const v = lum[i];
      if (x && Math.abs(v - lum[i - 1]) <= SAME) parent[i] = find(i - 1);
      if (y && Math.abs(v - lum[i - w]) <= SAME) {
        const a = find(i - w), b = parent[i];
        if (a < b) parent[b] = a; else if (b < a) parent[a] = b;
        if (parent[i] > a) parent[i] = a;
      }
    }
  }
  let count = 0;
  for (let i = 0; i < n; i++) if (find(i) === i) count++;
  if (count > n / 3) return null;
  // An area is known by its first pixel, which comes before all its others.
  const id = new Int32Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) id[i] = parent[i] === i ? k++ : id[parent[i]];
  return { id, count, spare: parent };
}

/**
 * 2. Which areas are paper. A very large one with room in it is. A smaller one is paper when it
 * is shaped like a box and thin things lie on it: a cell with a word in it, a button, a badge.
 * A box with nothing in it is paper when it is too wide and too tall to be the stem of a letter,
 * or when it stands beside paper of its own brightness, like an empty cell among filled ones.
 * Whatever is left may be a fat letter, and a fat letter taken for paper is lost, so in doubt an
 * area is not paper.
 *
 * Also returns, for every area of some size, its place in the list of such areas, or -1.
 */
function papersOf(lum: Uint8Array, id: Int32Array, count: number, w: number, h: number, s: number): { paper: Uint8Array; large: Int32Array } {
  const n = w * h;
  const paper = new Uint8Array(count);
  const size = new Int32Array(count);
  for (let i = 0; i < n; i++) size[id[i]]++;
  // Only areas of some size are looked at more closely. They are few.
  const least = 100 * s * s;
  const large = new Int32Array(count).fill(-1);
  let m = 0;
  for (let r = 0; r < count; r++) if (size[r] >= least) large[r] = m++;
  if (!m) return { paper, large };
  const thick = new Int32Array(m), roomy = new Int32Array(m), first = new Int32Array(m).fill(-1);
  const x0 = new Uint16Array(m).fill(65535), x1 = new Uint16Array(m), y0 = new Uint16Array(m).fill(65535), y1 = new Uint16Array(m);
  const d = Math.max(1, Math.round(s)), far = Math.round(6 * s);
  // The area reaches this far from the pixel to all sides. Where two thin lines cross it does not.
  const around = (i: number, r: number, by: number): boolean => {
    const up = i - by * w, down = i + by * w;
    return id[i - by] === r && id[i + by] === r && id[up] === r && id[down] === r && id[up - by] === r && id[up + by] === r && id[down - by] === r && id[down + by] === r;
  };
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const r = id[i], c = large[r];
      if (c < 0) continue;
      if (first[c] < 0) first[c] = i;
      if (x < x0[c]) x0[c] = x;
      if (x > x1[c]) x1[c] = x;
      if (y < y0[c]) y0[c] = y;
      if (y > y1[c]) y1[c] = y;
      if (x < d || x >= w - d || y < d || y >= h - d || !around(i, r, d)) continue;
      thick[c]++;
      if (x >= far && x < w - far && y >= far && y < h - far && around(i, r, far)) roomy[c]++;
    }
  }
  // In a small picture, a quarter of it is very large already.
  const giant = Math.min(40000 * s * s, n / 4), side = 8 * s, stem = 28 * s, blob = Math.round(2 * s);
  // Looking at what an area holds takes time for a large one. This much of it is spent at most.
  let left = 8 * n;
  const empty: number[] = [];
  for (let r = 0; r < count; r++) {
    const c = large[r];
    if (c < 0 || thick[c] < 12 * s * s) continue;
    if (size[r] >= giant && roomy[c] >= 100 * s * s) { paper[r] = 1; continue; }
    const bw = x1[c] - x0[c] + 1, bh = y1[c] - y0[c] + 1;
    if (bw * bh > left) continue;
    left -= bw * bh;
    const held = holds(id, w, r, x0[c], y0[c], bw, bh, blob, y0[c] === 0, y1[c] === h - 1);
    if (!held.pieces) {
      if (size[r] < 0.95 * bw * bh) continue;
      if (bw >= stem && bh >= stem) paper[r] = 1; else if (bw >= side && bh >= side) empty.push(r);
      continue;
    }
    // How much of the box around the area is the area or lies on it. A cell fills its box and
    // runs along the top and the bottom of it; a letter, or letters that touch, do not. And what
    // lies on a cell is thin, like writing, where the holes of a fat letter are blobs.
    const fill = (size[r] + held.area) / (bw * bh);
    if (fill >= 0.75 && held.top >= 0.66 && held.bottom >= 0.66 && held.deep <= 0.25 * held.area && (held.pieces >= 3 || (bw >= 1.5 * bh && fill >= 0.85))) paper[r] = 1;
  }
  // Empty boxes: paper when enough of one side looks at paper of the same brightness close by.
  // One empty cell makes the next one paper, so this goes round until nothing changes.
  const reach = Math.round(4 * s) + 2;
  const alike = (j: number, v: number): number => (paper[id[j]] ? (Math.abs(lum[j] - v) <= 8 ? 1 : 0) : -1);
  const beside = (r: number): boolean => {
    const c = large[r], v = lum[first[c]];
    const ax = x0[c], bx = x1[c], ay = y0[c], by = y1[c];
    let above = 0, below = 0, before = 0, after = 0;
    for (let x = ax; x <= bx; x++) {
      for (let k = 1; k <= reach && ay - k >= 0; k++) { const a = alike((ay - k) * w + x, v); if (a >= 0) { above += a; break; } }
      for (let k = 1; k <= reach && by + k < h; k++) { const a = alike((by + k) * w + x, v); if (a >= 0) { below += a; break; } }
    }
    for (let y = ay; y <= by; y++) {
      for (let k = 1; k <= reach && ax - k >= 0; k++) { const a = alike(y * w + ax - k, v); if (a >= 0) { before += a; break; } }
      for (let k = 1; k <= reach && bx + k < w; k++) { const a = alike(y * w + bx + k, v); if (a >= 0) { after += a; break; } }
    }
    const across = bx - ax + 1, tall = by - ay + 1;
    return above >= across / 2 || below >= across / 2 || before >= tall / 2 || after >= tall / 2;
  };
  for (let round = 0, changed = true; changed && round < 60; round++) {
    changed = false;
    for (let k = 0; k < empty.length; k++) {
      const r = empty[round % 2 ? empty.length - 1 - k : k];
      if (!paper[r] && beside(r)) { paper[r] = 1; changed = true; }
    }
  }
  return { paper, large };
}

/**
 * What lies on an area: the pixels that are not its own but have the area on their left and
 * right in their row and above and below in their column. That leaves out a bay that is open to
 * one side, like the mouth of "C". Returns how many separate pieces they make, how many pixels
 * they are, and how many of those are deep inside a piece (`blob` pixels from its edge to every
 * side). Also how much of the top and of the bottom of the box the area runs along: all of it
 * where the box ends at the edge of the picture, since nothing can be known about the rest.
 */
function holds(id: Int32Array, w: number, r: number, bx: number, by: number, bw: number, bh: number, blob: number, atTop: boolean, atBottom: boolean): { pieces: number; area: number; deep: number; top: number; bottom: number } {
  const rowMin = new Int32Array(bh).fill(bw), rowMax = new Int32Array(bh).fill(-1), colMin = new Int32Array(bw).fill(bh), colMax = new Int32Array(bw).fill(-1);
  for (let y = 0; y < bh; y++) {
    for (let x = 0, i = (by + y) * w + bx; x < bw; x++, i++) {
      if (id[i] !== r) continue;
      if (x < rowMin[y]) rowMin[y] = x;
      if (x > rowMax[y]) rowMax[y] = x;
      if (y < colMin[x]) colMin[x] = y;
      if (y > colMax[x]) colMax[x] = y;
    }
  }
  const edge = Math.max(1, Math.round(0.06 * bh));
  let top = 0, bottom = 0;
  for (let x = 0; x < bw; x++) {
    if (colMin[x] <= edge) top++;
    if (colMax[x] >= bh - 1 - edge) bottom++;
  }
  const inside = new Uint8Array(bw * bh);
  let area = 0;
  for (let y = 0; y < bh; y++) {
    for (let x = rowMin[y] + 1, i = (by + y) * w + bx + x; x < rowMax[y]; x++, i++) {
      if (id[i] !== r && y > colMin[x] && y < colMax[x]) { inside[y * bw + x] = 1; area++; }
    }
  }
  let deep = 0;
  for (let y = blob; y < bh - blob; y++) {
    for (let x = blob, p = y * bw + blob; x < bw - blob; x++, p++) {
      if (!inside[p]) continue;
      const up = p - blob * bw, down = p + blob * bw;
      if (inside[p - blob] && inside[p + blob] && inside[up] && inside[down] && inside[up - blob] && inside[up + blob] && inside[down - blob] && inside[down + blob]) deep++;
    }
  }
  let pieces = 0;
  const stack: number[] = [];
  for (let start = 0; start < inside.length; start++) {
    if (inside[start] !== 1) continue;
    pieces++;
    inside[start] = 2;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop()!;
      const px = p % bw, py = (p - px) / bw;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const qx = px + dx, qy = py + dy;
          if (qx < 0 || qy < 0 || qx >= bw || qy >= bh) continue;
          const q = qy * bw + qx;
          if (inside[q] === 1) { inside[q] = 2; stack.push(q); }
        }
      }
    }
  }
  return { pieces, area, deep, top: atTop ? 1 : top / bw, bottom: atBottom ? 1 : bottom / bw };
}

/**
 * 3. The lines between papers. A thin run of pixels with one paper on its one side and another
 * paper on its other side is the border between the two: the line between two cells, the outline
 * of a button, the edge where two colours meet. A stroke of a letter has the same paper on both
 * sides. A thin run between a paper and the edge of the picture is a border as well. Where such
 * lines cross or meet in a corner, the crossing is taken out with them.
 */
function borders(what: Uint8Array, id: Int32Array, w: number, h: number, most: number): void {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w;) {
      if (what[row + x] === PAPER) { x++; continue; }
      let end = x;
      while (end < w && what[row + end] !== PAPER) end++;
      if (end - x <= most && (x === 0 || end === w || id[row + x - 1] !== id[row + end])) what.fill(BORDER, row + x, row + end);
      x = end;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h;) {
      if (what[y * w + x] === PAPER) { y++; continue; }
      let end = y;
      while (end < h && what[end * w + x] !== PAPER) end++;
      if (end - y <= most && (y === 0 || end === h || id[(y - 1) * w + x] !== id[end * w + x])) for (let yy = y; yy < end; yy++) what[yy * w + x] = BORDER;
      y = end;
    }
  }
  // Crossings and corners: what is left between two pieces of border along a row or a column,
  // or beside a piece of border both along its row and along its column.
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w;) {
      if (what[row + x] !== INK) { x++; continue; }
      let end = x;
      while (end < w && what[row + end] === INK) end++;
      const sides = (x > 0 && what[row + x - 1] === BORDER ? 1 : 0) + (end < w && what[row + end] === BORDER ? 1 : 0);
      if (sides && end - x <= most) what.fill(sides === 2 ? JOIN : BESIDE, row + x, row + end);
      x = end;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h;) {
      const first = what[y * w + x];
      if (first !== INK && first !== BESIDE) { y++; continue; }
      let end = y;
      for (; end < h; end++) { const k = what[end * w + x]; if (k !== INK && k !== BESIDE) break; }
      const sides = (y > 0 && what[(y - 1) * w + x] === BORDER ? 1 : 0) + (end < h && what[end * w + x] === BORDER ? 1 : 0);
      if (sides && end - y <= most) for (let yy = y; yy < end; yy++) if (sides === 2 || what[yy * w + x] === BESIDE) what[yy * w + x] = JOIN;
      y = end;
    }
  }
  for (let i = 0; i < what.length; i++) if (what[i] === JOIN) what[i] = BORDER; else if (what[i] === BESIDE) what[i] = INK;
}

/**
 * 4. For every pixel that is not paper, the nearest paper pixel to its left, right, above or
 * below, or -1. That is the paper a thin stroke lies on. A large area that is not paper (a fat
 * letter, the hole in one, an empty cell) is measured as a whole instead, against one paper:
 * the one beside it that is most like it, or failing that the one most like it anywhere in line
 * with it. So an empty white cell under a dark header stays white, and the hole of a fat "O"
 * comes out as the paper around the letter. `own` holds that paper for each large area, or -1.
 */
function nearestPaper(lum: Uint8Array, what: Uint8Array, id: Int32Array, large: Int32Array, w: number, h: number, near: Int32Array, close: number): { near: Int32Array; own: Int32Array } {
  near.fill(-1);
  let m = 0;
  for (let r = 0; r < large.length; r++) if (large[r] >= m) m = large[r] + 1;
  const beside = new Int32Array(m).fill(-1), anywhere = new Int32Array(m).fill(-1);
  const besideBy = new Int16Array(m).fill(256), anywhereBy = new Int16Array(m).fill(256);
  const column = new Int32Array(w);
  const nearer = (i: number, x: number, y: number, p: number) => {
    if (p < 0) return;
    const px = p % w, far = Math.abs(px - x) + Math.abs((p - px) / w - y);
    const q = near[i];
    if (q < 0) near[i] = p;
    else { const qx = q % w; if (far < Math.abs(qx - x) + Math.abs((q - qx) / w - y)) near[i] = p; }
    const c = large[id[i]];
    if (c < 0) return;
    const by = Math.abs(lum[i] - lum[p]);
    if (by < anywhereBy[c]) { anywhereBy[c] = by; anywhere[c] = p; }
    if (far <= close && by < besideBy[c]) { besideBy[c] = by; beside[c] = p; }
  };
  column.fill(-1);
  for (let y = 0; y < h; y++) {
    let last = -1;
    for (let x = 0, i = y * w; x < w; x++, i++) {
      if (what[i] === PAPER) { last = i; column[x] = i; } else { nearer(i, x, y, last); nearer(i, x, y, column[x]); }
    }
    last = -1;
    for (let x = w - 1, i = y * w + w - 1; x >= 0; x--, i--) {
      if (what[i] === PAPER) last = i; else nearer(i, x, y, last);
    }
  }
  column.fill(-1);
  for (let y = h - 1; y >= 0; y--) {
    for (let x = 0, i = y * w; x < w; x++, i++) {
      if (what[i] === PAPER) column[x] = i; else nearer(i, x, y, column[x]);
    }
  }
  for (let c = 0; c < m; c++) if (beside[c] < 0) beside[c] = anywhere[c];
  return { near, own: beside };
}

/**
 * 5. Paper and borders turn white. The rest turns as dark as it differs from its paper, and is
 * then made darker by as much as it takes for the strongest thing on that paper to be black. So
 * black on white stays as it was, and grey on a tinted cell, white on a blue button and dark red
 * on pink all end up looking like it. One measure is used for everything on a paper, so that the
 * letters of a word keep their weight beside each other. Small things far from any paper are the
 * inside of a picture and stay as they are. `areas` is how many areas there are.
 */
function ink(lum: Uint8Array, what: Uint8Array, near: Int32Array, own: Int32Array, id: Int32Array, large: Int32Array, areas: number, w: number, h: number, deep: number): void {
  // The most that anything on each paper differs from it.
  const most = new Uint8Array(areas);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (what[i] !== INK) continue;
      const c = large[id[i]];
      let p = near[i];
      if (c >= 0) {
        p = own[c];
        near[i] = p;
      } else if (p >= 0) {
        // Far from any paper: the inside of a picture, unless it is the soft edge of something
        // large, like the rim of the hole in a fat letter.
        const px = p % w;
        if (Math.abs(px - x) + Math.abs((p - px) / w - y) > deep && !(x > 1 && large[id[i - 2]] >= 0) && !(x < w - 2 && large[id[i + 2]] >= 0) && !(y > 1 && large[id[i - 2 * w]] >= 0) && !(y < h - 2 && large[id[i + 2 * w]] >= 0)) p = -1;
      }
      if (p < 0) { what[i] = KEPT; continue; }
      const differs = Math.abs(lum[i] - lum[p]) - KNEE;
      if (differs <= 0) { lum[i] = 0; continue; }
      lum[i] = differs;
      if (differs > most[id[p]]) most[id[p]] = differs;
    }
  }
  for (let i = 0; i < lum.length; i++) {
    const kind = what[i];
    if (kind === KEPT) continue;
    if (kind !== INK || !lum[i]) { lum[i] = 255; continue; }
    const strongest = most[id[near[i]]];
    const dark = Math.round((lum[i] * 255) / (strongest > FLOOR ? strongest : FLOOR));
    lum[i] = dark >= 255 ? 0 : 255 - dark;
  }
}
