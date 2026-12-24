import { describe, expect, it } from 'vitest';
import { NARROWEST, STEPS, secondsPerPicture, sharperFactor } from '../../src/shared/sharper';

/** A page in a window this many CSS px wide, a number of windows full long. */
const page = (width: number, screens = 3) => ({ wideEnough: (px: number) => width >= px, screens });
const usual = { zoom: 1, seconds: 120, pause: 150 };

describe('how far a page is zoomed in for a sharper capture', () => {
  it('takes the largest step that leaves the page wide enough for its usual layout', () => {
    expect(sharperFactor(page(2560), usual)).toBe(2);
    expect(sharperFactor(page(2048), usual)).toBe(2);
    expect(sharperFactor(page(2047), usual)).toBe(1.75);
    expect(sharperFactor(page(1920), usual)).toBe(1.75);
    expect(sharperFactor(page(1791), usual)).toBe(1.5);
    expect(sharperFactor(page(1536), usual)).toBe(1.5);
    expect(sharperFactor(page(1440), usual)).toBe(1.25);
    expect(sharperFactor(page(1280), usual)).toBe(1.25);
  });

  it('leaves a page as it is in a window too narrow for the smallest step', () => {
    expect(sharperFactor(page(1279.5), usual)).toBe(1);
    expect(sharperFactor(page(1024), usual)).toBe(1);
    expect(sharperFactor(page(400), usual)).toBe(1);
  });

  it('asks whether the page is wide enough to be left at least 1,024 px after each step', () => {
    const asked: number[] = [];
    sharperFactor({ wideEnough: (px) => { asked.push(px); return false; }, screens: 1 }, usual);
    expect(NARROWEST).toBe(1024);
    expect(STEPS).toEqual([2, 1.75, 1.5, 1.25]);
    expect(asked).toEqual([2048, 1792, 1536, 1280]);
  });

  it('counts the zoom the tab has already, and stays within what the browser can do', () => {
    // A page someone has zoomed to 200% themselves is as wide as it is: 1,280 px here.
    expect(sharperFactor(page(1280), { ...usual, zoom: 2 })).toBe(1.25);
    expect(sharperFactor(page(5000), { ...usual, zoom: 2.5 })).toBe(2);
    expect(sharperFactor(page(5000), { ...usual, zoom: 3 })).toBe(1.5);
    expect(sharperFactor(page(5000), { ...usual, zoom: 4 })).toBe(1.25);
    expect(sharperFactor(page(5000), { ...usual, zoom: 4.5 })).toBe(1);
    expect(sharperFactor(page(5000), { ...usual, zoom: 5 })).toBe(1);
    // A zoom that makes no sense is taken for 100%.
    expect(sharperFactor(page(5000), { ...usual, zoom: 0 })).toBe(2);
    expect(sharperFactor(page(5000), { ...usual, zoom: NaN })).toBe(2);
  });

  it('takes a smaller step, or none, for a page too long to finish in the time one capture may take', () => {
    // Two minutes at 0.6 seconds a picture, less a fifth held back: 160 pictures.
    expect(sharperFactor(page(2560, 40), usual)).toBe(2);
    expect(sharperFactor(page(2560, 41), usual)).toBe(1.75);
    expect(sharperFactor(page(2560, 52), usual)).toBe(1.75);
    expect(sharperFactor(page(2560, 53), usual)).toBe(1.5);
    expect(sharperFactor(page(2560, 71), usual)).toBe(1.5);
    expect(sharperFactor(page(2560, 72), usual)).toBe(1.25);
    expect(sharperFactor(page(2560, 102), usual)).toBe(1.25);
    expect(sharperFactor(page(2560, 103), usual)).toBe(1);
    // More time allows for more, and so does a page that is not so long.
    expect(sharperFactor(page(2560, 103), { ...usual, seconds: 600 })).toBe(2);
    expect(sharperFactor(page(2560, 7.45), { ...usual, seconds: 20 })).toBe(1.75);
    expect(sharperFactor(page(2560, 9.9), { ...usual, seconds: 10 })).toBe(1);
    // A page shorter than its window still counts as one window full.
    expect(sharperFactor(page(2560, 0), { ...usual, seconds: 5 })).toBe(2);
    expect(sharperFactor(page(2560, 0.2), { ...usual, seconds: 5 })).toBe(2);
  });

  it('allows for the pause after each scroll step', () => {
    expect(secondsPerPicture(0)).toBe(0.6);
    expect(secondsPerPicture(150)).toBe(0.6);
    expect(secondsPerPicture(300)).toBe(0.6);
    expect(secondsPerPicture(700)).toBeCloseTo(1, 10);
    expect(secondsPerPicture(2000)).toBeCloseTo(2.3, 10);
    // At a second a picture, two minutes are 96 pictures: 24 windows full at twice the size.
    expect(sharperFactor(page(2560, 23), { ...usual, pause: 700 })).toBe(2);
    expect(sharperFactor(page(2560, 25), { ...usual, pause: 700 })).toBe(1.75);
  });

  it('takes the largest step that both the width and the time allow', () => {
    // Too narrow for 2 and too long for 1.75: the next step that passes both is taken.
    expect(sharperFactor(page(1900, 53), usual)).toBe(1.5);
    expect(sharperFactor(page(1500, 53), usual)).toBe(1.25);
    expect(sharperFactor(page(1500, 103), usual)).toBe(1);
  });
});
