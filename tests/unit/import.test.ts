import { describe, expect, it } from 'vitest';
import { droppedPicture, importTitle, looksLikeImage } from '../../src/shared/import';
import { fileNames } from '../../src/shared/save';
import { DEFAULTS } from '../../src/shared/settings';
import type { CaptureRecord } from '../../src/shared/types';

describe('importTitle', () => {
  it('is the file name without its folders or its extension', () => {
    expect(importTitle('Quarterly chart.png')).toBe('Quarterly chart');
    expect(importTitle('C:\\Users\\me\\Pictures\\IMG_2041.JPG')).toBe('IMG_2041');
    expect(importTitle('/home/me/shot.final.webp')).toBe('shot.final');
    expect(importTitle('  spaced name .jpeg ')).toBe('spaced name');
  });
  it('keeps a name that has no extension, or is nothing but one', () => {
    expect(importTitle('README')).toBe('README');
    expect(importTitle('notes v1.2')).toBe('notes v1.2');
    expect(importTitle('.png')).toBe('.png');
  });
  it('gives a pasted picture a name, since the clipboard has none to give', () => {
    expect(importTitle('image.png', true)).toBe('Pasted image');
    expect(importTitle('', true)).toBe('Pasted image');
    expect(importTitle('', false)).toBe('Image');
    // A file copied in the file manager and pasted here still has its own name.
    expect(importTitle('Budget 2026.png', true)).toBe('Budget 2026');
    expect(importTitle('image.png', false)).toBe('image');
  });
});

describe('looksLikeImage', () => {
  it('tries pictures and files of no known kind, and nothing else', () => {
    expect(['image/png', 'image/jpeg', 'image/x-unknown', ''].map((type) => looksLikeImage({ type }))).toEqual([true, true, true, true]);
    expect(['text/plain', 'application/pdf', 'video/mp4', 'text/html'].map((type) => looksLikeImage({ type }))).toEqual([false, false, false, false]);
  });
});

describe('droppedPicture', () => {
  const inline = 'data:image/png;base64,AAAA';
  it('finds a picture whose address holds all of it', () => {
    expect(droppedPicture(inline, '')).toEqual({ kind: 'inline', url: inline });
    // Inside a link the address that comes along is the link's.
    expect(droppedPicture('https://a.example/page', `<a href="https://a.example/page"><img alt="x" src="${inline}"></a>`)).toEqual({ kind: 'inline', url: inline });
  });
  it('knows a picture that is only an address from a plain link', () => {
    expect(droppedPicture('https://a.example/p?id=4', '<img src="https://a.example/p?id=4">').kind).toBe('online');
    expect(droppedPicture('# a note\r\nhttps://a.example/cat.JPG?w=200', '').kind).toBe('online');
    expect(droppedPicture('https://a.example/page', '<a href="https://a.example/page">words</a>').kind).toBe('link');
    expect(droppedPicture('https://a.example/?u=cat.png', '').kind).toBe('link');
    expect(droppedPicture('', '').kind).toBe('nothing');
  });
});

describe('file names for an opened picture', () => {
  const rec = { id: 'x', url: '', title: 'Quarterly chart', domain: '', mode: 'image', createdAt: new Date(2026, 0, 5, 9, 7, 3).getTime(), width: 1, height: 1, scale: 1, tiles: [], bytes: 0 } as CaptureRecord;
  it('uses the picture\'s own name where a capture has its site', () => {
    expect(fileNames(rec, DEFAULTS, 1, 1, 'png')).toEqual(['Quarterly chart_2026-01-05_09-07-03.png']);
    expect(fileNames(rec, { ...DEFAULTS, filenameTemplate: '{title} {mode} {n}' }, 7, 2, 'jpg')).toEqual(['Quarterly chart image 7_part1.jpg', 'Quarterly chart image 7_part2.jpg']);
    expect(fileNames({ ...rec, title: '' }, DEFAULTS, 1, 1, 'png')).toEqual(['image_2026-01-05_09-07-03.png']);
  });
  it('leaves captures of pages as they were', () => {
    expect(fileNames({ ...rec, mode: 'full', url: 'https://www.acme.com/pricing', domain: 'www.acme.com' }, DEFAULTS, 1, 1, 'png')).toEqual(['www.acme.com_2026-01-05_09-07-03.png']);
  });
});
