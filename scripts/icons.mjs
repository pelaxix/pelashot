// Draws the toolbar icon at each size, so no binary assets live in the repo.
// Colours: deep purple tile, soft yellow viewfinder, cream centre dot.
import { PNG } from 'pngjs';
import { mkdirSync, writeFileSync } from 'node:fs';

const PURPLE = [69, 37, 96];
const YELLOW = [248, 223, 141];
const CREAM = [251, 250, 230];

/** What colour is at point (u, v) on a 16-unit grid, or null outside the rounded tile. */
function sample(u, v, small) {
  const rad = 3.4;
  const cx = Math.min(Math.max(u, rad), 16 - rad), cy = Math.min(Math.max(v, rad), 16 - rad);
  if (Math.hypot(u - cx, v - cy) > rad) return null;
  // Corner brackets of a viewfinder.
  // At 16 px everything sits on whole pixels so the toolbar icon stays crisp.
  const t = small ? 2 : 1.5, len = small ? 3 : 3.5;
  const edge = (a) => (a >= 3 && a < 3 + t) || (a >= 13 - t && a < 13);
  const span = (a) => (a >= 3 && a < 3 + len) || (a >= 13 - len && a < 13);
  if ((edge(u) && span(v)) || (edge(v) && span(u))) return YELLOW;
  if (small ? Math.abs(u - 8) < 1 && Math.abs(v - 8) < 1 : Math.hypot(u - 8, v - 8) < 1.75) return CREAM;
  return PURPLE;
}

/** Draws the icon `size` px square, with `pad` px left clear on every side. */
function draw(size, pad = 0) {
  const png = new PNG({ width: size, height: size });
  const s = (size - 2 * pad) / 16;
  const N = 4; // 4x4 samples per pixel for smooth edges
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const c = sample((x - pad + (i + 0.5) / N) / s, (y - pad + (j + 0.5) / N) / s, size < 24);
      if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
    }
    const o = (y * size + x) * 4;
    if (a) { png.data[o] = Math.round(r / a); png.data[o + 1] = Math.round(g / a); png.data[o + 2] = Math.round(b / a); }
    png.data[o + 3] = Math.round((a / (N * N)) * 255);
  }
  return PNG.sync.write(png);
}

export function makeIcons(dir) {
  mkdirSync(dir, { recursive: true });
  // The 128 px icon is the one the Web Store shows. Its guidelines ask for 96 px of artwork with
  // 16 px of clear space on every side, so the icon sits like its neighbours on the store's pages.
  for (const size of [16, 32, 48, 128]) writeFileSync(`${dir}/icon${size}.png`, draw(size, size === 128 ? 16 : 0));
}
