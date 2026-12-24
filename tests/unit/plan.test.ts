import { describe, expect, it } from 'vitest';
import { gridOps, gridPositions, innerOps, nextPos, rowStarts, tileLayout, toPixelOps, type GridFrame } from '../../src/shared/plan';

describe('gridPositions', () => {
  it('steps by the view and ends flush with the bottom', () => {
    expect(gridPositions(2500, 1000)).toEqual([0, 1000, 1500]);
    expect(gridPositions(3000, 1000)).toEqual([0, 1000, 2000]);
  });
  it('gives one position when everything fits', () => {
    expect(gridPositions(800, 1000)).toEqual([0]);
    expect(gridPositions(1000, 1000)).toEqual([0]);
  });
  it('covers only the requested range', () => {
    expect(gridPositions(10000, 1000, 2300, 4100)).toEqual([2300, 3300]);
    expect(gridPositions(10000, 1000, 9500, 10000)).toEqual([9000]);
  });
  it('stops when the page cannot scroll further, even with rounding noise', () => {
    expect(nextPos(4716.4, 1343, 6060, 4717)).toBeNull();
  });
});

describe('gridOps', () => {
  const view = { x: 0, y: 0, w: 1000, h: 800 };
  it('crops the overlapping last frame instead of doubling it', () => {
    const ops = gridOps([{ x: 0, y: 0, row: 0, col: 0 }, { x: 0, y: 800, row: 1, col: 0 }, { x: 0, y: 1200, row: 2, col: 0 }], view, { x: 0, y: 0, w: 1000, h: 2000 });
    expect(ops.map((o) => [o.dy, o.sh, o.sy])).toEqual([[0, 800, 0], [800, 800, 0], [1600, 400, 400]]);
    expect(ops.reduce((n, o) => n + o.sh, 0)).toBe(2000);
  });
  it('keeps a pinned footer that sits in the overlap', () => {
    const ops = gridOps([{ x: 0, y: 0, row: 0, col: 0 }, { x: 0, y: 200, row: 1, col: 0, keepTop: 950 }], view, { x: 0, y: 0, w: 1000, h: 1000 });
    expect(ops[1]).toMatchObject({ dy: 800, sh: 200 });
    const ops2 = gridOps([{ x: 0, y: 0, row: 0, col: 0 }, { x: 0, y: 200, row: 1, col: 0, keepTop: 700 }], view, { x: 0, y: 0, w: 1000, h: 1000 });
    expect(ops2[1]).toMatchObject({ dy: 700, sh: 300, sy: 500 });
  });
  it('handles a grid of rows and columns', () => {
    const frames = [{ x: 0, y: 0, row: 0, col: 0 }, { x: 500, y: 0, row: 0, col: 1 }, { x: 0, y: 400, row: 1, col: 0 }, { x: 500, y: 400, row: 1, col: 1 }];
    const ops = gridOps(frames, view, { x: 0, y: 0, w: 1500, h: 1200 });
    expect(ops.map((o) => o.sw * o.sh).reduce((a, b) => a + b)).toBe(1500 * 1200);
    expect(ops[3]).toMatchObject({ dx: 1000, dy: 800, sx: 500, sy: 400, sw: 500, sh: 400 });
  });
  it('cuts frames to a crop rectangle and a view offset', () => {
    const ops = gridOps([{ x: 0, y: 500, row: 0, col: 0 }, { x: 0, y: 1300, row: 1, col: 0 }], { x: 20, y: 30, w: 1000, h: 800 }, { x: 100, y: 600, w: 300, h: 1000 });
    expect(ops).toEqual([
      { frame: 0, sx: 120, sy: 130, sw: 300, sh: 700, dx: 0, dy: 0 },
      { frame: 1, sx: 120, sy: 30, sw: 300, sh: 300, dx: 0, dy: 700 },
    ]);
  });
});

describe('frames that overlap', () => {
  const view = { x: 0, y: 0, w: 1000, h: 800 };
  const column = (ys: number[], laps: (number | undefined)[] = []): GridFrame[] => ys.map((y, row) => ({ x: 0, y, row, col: 0, lap: laps[row] }));
  const strips = (frames: GridFrame[], height: number, overlap: number) => gridOps(frames, view, { x: 0, y: 0, w: 1000, h: height }, overlap).map((o) => [o.frame, o.dy, o.sh, o.sy]);

  it('steps by the view less the overlap and still ends flush with the bottom', () => {
    expect(nextPos(0, 800, 2200, 1400, 100)).toBe(700);
    expect(nextPos(700, 800, 2200, 1400, 100)).toBe(1400);
    expect(nextPos(1400, 800, 2200, 1400, 100)).toBeNull();
    // An overlap as large as the view still moves on.
    expect(nextPos(0, 800, 5000, 4200, 800)).toBe(1);
  });
  it('lets the lower frame supply the band two frames share', () => {
    expect(strips(column([0, 700, 1400]), 2200, 100)).toEqual([[0, 0, 700, 0], [1, 700, 700, 0], [2, 1400, 800, 0]]);
  });
  it('takes the last frame from where the band begins, however much more it overlaps', () => {
    expect(strips(column([0, 700, 900]), 1700, 100)).toEqual([[0, 0, 700, 0], [1, 700, 700, 0], [2, 1400, 300, 500]]);
  });
  it('lets a frame keep its bottom edge, or leave more of it than usual', () => {
    // The first frame shows something pinned near its bottom edge and keeps it all.
    expect(strips(column([0, 800, 1500], [0]), 2300, 100)).toEqual([[0, 0, 800, 0], [1, 800, 700, 0], [2, 1500, 800, 0]]);
    // The first frame holds something that has yet to appear in its last 250 px.
    expect(strips(column([0, 550, 1250], [250]), 2050, 100)).toEqual([[0, 0, 550, 0], [1, 550, 700, 0], [2, 1250, 800, 0]]);
  });
  it('starts a frame at its pinned footer when that begins above the band', () => {
    const frames = column([0, 700, 900]);
    frames[2].keepTop = 1250;
    expect(strips(frames, 1700, 100)).toEqual([[0, 0, 700, 0], [1, 700, 550, 0], [2, 1250, 450, 350]]);
  });
  it('never starts a row above its own top or above the row before it', () => {
    expect(rowStarts([{ y: 0 }, { y: 900 }], 800, 100)).toEqual([0, 900]);
    expect(rowStarts([{ y: 0 }, { y: 700 }, { y: 700 }], 800, 100)).toEqual([0, 700, 1400]);
    expect(rowStarts([{ y: 500 }, { y: 400, keepTop: 100 }], 800, 100)).toEqual([500, 500]);
  });
  it('covers every row once and only once, whatever the frames ask for', () => {
    // Frames as a capture would take them: each says how much of its bottom it leaves to the next.
    for (const [total, laps] of [[7001, [65, 0, 240, 65, 130, 65, 65, 65, 65, 65, 65]], [3000, [0, 65, 65, 65, 65]], [1700, [65, 65]]] as const) {
      const frames: GridFrame[] = [];
      for (let y: number | null = 0, row = 0; y !== null; row++) {
        const lap = laps[row] ?? 65;
        frames.push({ x: 0, y, row, col: 0, lap });
        y = nextPos(y, view.h, total, total - view.h, lap);
      }
      const ops = gridOps(frames, view, { x: 0, y: 0, w: 1000, h: total }, 65);
      let at = 0;
      for (const o of ops) { expect(o.dy).toBe(at); expect(o.sh).toBeGreaterThan(0); at += o.sh; }
      expect(at).toBe(total);
      // Each strip really is where its frame showed it.
      for (const o of ops) expect(frames[o.frame].y + o.sy).toBe(o.dy);
    }
  });
});

describe('innerOps', () => {
  it('lets the lower frame supply the shared band inside a scroll area too', () => {
    const { ops, size } = innerOps([{ y: 0 }, { y: 500 }, { y: 900 }], { w: 1200, h: 700 }, { x: 200, y: 50, w: 1000, h: 600 }, 1500, 100);
    expect(size).toEqual({ w: 1200, h: 50 + 1500 + 50 });
    expect(ops.map((o) => [o.frame, o.dy, o.sh, o.sy])).toEqual([[0, 0, 50, 0], [0, 50, 500, 50], [1, 550, 500, 50], [2, 1050, 500, 150], [2, 1550, 50, 650]]);
  });
  it('stretches the scroll area and keeps the chrome above and below once', () => {
    const { ops, size } = innerOps([{ y: 0 }, { y: 600 }, { y: 900 }], { w: 1200, h: 700 }, { x: 200, y: 50, w: 1000, h: 600 }, 1500);
    expect(size).toEqual({ w: 1200, h: 50 + 1500 + 50 });
    expect(ops[0]).toMatchObject({ frame: 0, sy: 0, sh: 50, dy: 0 });
    expect(ops[3]).toMatchObject({ frame: 2, sy: 350, sh: 300, dy: 1250 });
    expect(ops[4]).toMatchObject({ frame: 2, sy: 650, sh: 50, dy: 1550 });
  });
});

describe('tileLayout', () => {
  it('uses one tile when the image fits', () => {
    expect(tileLayout(1280, 9000)).toEqual([{ y: 0, w: 1280, h: 9000 }]);
  });
  it('splits tall images and respects the area cap', () => {
    const tiles = tileLayout(2560, 120000, 16384, 20_000_000);
    expect(tiles.every((t) => t.w * t.h <= 20_000_000 && t.h <= 16384)).toBe(true);
    expect(tiles.reduce((n, t) => n + t.h, 0)).toBe(120000);
    expect(tiles[1].y).toBe(tiles[0].h);
  });
});

describe('toPixelOps', () => {
  it('leaves no gaps or overlaps between strips at fractional scales', () => {
    for (const scale of [0.67, 1, 1.25, 1.5, 2, 2.625]) {
      const ops = gridOps(gridPositions(7001, 733).map((y, row) => ({ x: 0, y, row, col: 0 })), { x: 0, y: 0, w: 999, h: 733 }, { x: 0, y: 0, w: 999, h: 7001 });
      const px = toPixelOps(ops, scale);
      let y = 0;
      for (const o of px) { expect(o.dy).toBe(y); y += o.h; }
      expect(y).toBe(Math.round(7001 * scale));
    }
  });
  it('does the same when frames overlap', () => {
    for (const scale of [0.67, 1, 1.25, 1.5, 2, 2.625]) {
      const frames: GridFrame[] = [];
      for (let y: number | null = 0, row = 0; y !== null; row++) { frames.push({ x: 0, y, row, col: 0 }); y = nextPos(y, 733, 7001, 7001 - 733, 59); }
      const px = toPixelOps(gridOps(frames, { x: 0, y: 0, w: 999, h: 733 }, { x: 0, y: 0, w: 999, h: 7001 }, 59), scale);
      let y = 0;
      for (const o of px) { expect(o.dy).toBe(y); y += o.h; }
      expect(y).toBe(Math.round(7001 * scale));
    }
  });
});

describe('rows that miss each other by a rounding', () => {
  const view = { x: 0, y: 0, w: 100, h: 50 };
  const heights = (second: number) => {
    const ops = gridOps([{ x: 0, y: 0, row: 0, col: 0 }, { x: 0, y: second, row: 1, col: 0 }], view, { x: 0, y: 0, w: 100, h: second + 50 });
    return ops.map((o) => [o.dy, o.sh]);
  };
  it('stretches the upper row over a sliver, and leaves a real gap alone', () => {
    expect(heights(50.8)).toEqual([[0, 50.8], [50.8, 50]]);
    expect(heights(60)).toEqual([[0, 50], [60, 50]]);
  });
});
