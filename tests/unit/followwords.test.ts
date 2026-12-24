import { describe, expect, it } from 'vitest';
import { FOLLOW_DONE_HINT, FOLLOW_GAP_TITLE, FOLLOW_HINT, FOLLOW_INTRO, FOLLOW_LOST_TITLE, FOLLOW_PANEL_NOTE, FOLLOW_STEPS, FOLLOW_TITLE, followNotice, followStatus, ownScrollNotice, type FollowOutcome } from '../../src/shared/followwords';
import { MODE_ITEMS } from '../../src/shared/modes';

const fine: FollowOutcome = { kept: 12, parts: 1, unsure: 0, resized: 0, maxKept: 300, maxMinutes: 15 };

describe('what PelaShot says about following', () => {
  it('says nothing when it went as it should', () => {
    expect(followNotice(fine)).toBeUndefined();
  });

  it('says so when nothing moved', () => {
    expect(followNotice({ ...fine, kept: 1 })).toBe('Nothing on the page moved while PelaShot was following, so this is the visible area. Scroll the page after you press Start, and press Done when you have reached the end.');
    // A second picture that did not join the first one is something else: a gap.
    expect(followNotice({ ...fine, kept: 2, parts: 2 })).toMatch(/^The page moved too far between two pictures once, so the picture has a gap there\./);
  });

  it('counts the gaps in words', () => {
    expect(followNotice({ ...fine, parts: 2 })).toBe('The page moved too far between two pictures once, so the picture has a gap there. Scrolling a little slower avoids that, and scrolling back to before a gap while PelaShot is following closes it.');
    expect(followNotice({ ...fine, parts: 3 })).toMatch(/twice, so the picture has 2 gaps there/);
    expect(followNotice({ ...fine, parts: 5 })).toMatch(/4 times, so the picture has 4 gaps there/);
  });

  it('says why it ended when it was not the person who ended it', () => {
    expect(followNotice({ ...fine, end: 'switched' })).toBe('Following ended when you switched to another tab.');
    expect(followNotice({ ...fine, end: 'time' })).toBe('Following ended at the 15 minute limit.');
    expect(followNotice({ ...fine, end: 'many', kept: 300 })).toBe('Following ended after 300 pictures, the most PelaShot joins into one capture.');
    expect(followNotice({ ...fine, end: 'wide' })).toMatch(/widest size the browser can make/);
    expect(followNotice({ ...fine, end: 'refused' })).toMatch(/stopped letting PelaShot take pictures of this tab/);
  });

  it('puts several things one after another', () => {
    const said = followNotice({ ...fine, end: 'switched', parts: 2, unsure: 3, resized: 1 })!;
    expect(said.split('. ').length).toBeGreaterThanOrEqual(5);
    expect(said).toMatch(/^Following ended when you switched to another tab\. The page moved too far/);
    expect(said).toMatch(/In 3 places the page looks the same over and over, so how far it had moved there is a best guess\./);
    expect(said).toMatch(/The window changed size on the way\. Pictures taken after that were left out\.$/);
    expect(followNotice({ ...fine, unsure: 1 })).toMatch(/^In one place the page looks the same/);
  });

  it('points from Full page to following', () => {
    expect(ownScrollNotice('frame')).toBe(`Most of this page is shown inside a frame that does its own scrolling, so Full page could only take what is on the screen. ${FOLLOW_HINT}`);
    expect(ownScrollNotice('canvas')).toBe(`This page is drawn by an app that does its own scrolling, so Full page could only take what is on the screen. ${FOLLOW_HINT}`);
    // The hint names the entry by the name it has in the menu.
    const entry = MODE_ITEMS.find((m) => m.mode === 'follow')!;
    expect(FOLLOW_HINT).toContain(entry.label);
  });

  it('says how it is going while it follows', () => {
    expect(followStatus(0, true)).toBe('Scroll the page now, about half a screen a second.');
    expect(followStatus(1, true)).toBe('Scroll the page now, about half a screen a second.');
    expect(followStatus(2, true)).toBe('2 pictures joined so far.');
    expect(followStatus(40, true)).toBe('40 pictures joined so far.');
    expect(followStatus(40, false)).toBe('That was too fast to follow. Scroll back to where you were, or go on from here and the picture gets a gap.');
  });

  it('says so for as long as the picture has a gap, and how to close it', () => {
    expect(followStatus(12, true, 1)).toBe('12 pictures so far, with a gap where the page moved too fast. Scroll back to before the gap to close it.');
    expect(followStatus(30, true, 3)).toBe('30 pictures so far, with 3 gaps where the page moved too fast. Scrolling back to before a gap closes it.');
    // Losing track is said first, and with nothing joined yet there is nothing to speak of.
    expect(followStatus(12, false, 1)).toMatch(/^That was too fast to follow/);
    expect(followStatus(1, true, 0)).toMatch(/^Scroll the page now/);
    expect(followStatus(12, true, 0)).toBe('12 pictures joined so far.');
    expect(FOLLOW_GAP_TITLE).toMatch(/has a gap where the page moved too fast: scroll back to before it to close it/);
  });

  it('says how to end it wherever it speaks of following', () => {
    // In the panel it is the Done button, and without the panel the button in the toolbar.
    expect(FOLLOW_STEPS[FOLLOW_STEPS.length - 1]).toBe(FOLLOW_DONE_HINT);
    expect(FOLLOW_DONE_HINT).toMatch(/Press Done/);
    expect(FOLLOW_PANEL_NOTE).toMatch(/button in the toolbar.*red square.*a click on it finishes/);
    for (const title of [FOLLOW_TITLE, FOLLOW_LOST_TITLE, FOLLOW_GAP_TITLE]) expect(title).toMatch(/Click here when you are done\.$/);
    expect(MODE_ITEMS.find((m) => m.mode === 'follow')!.about).toMatch(/Press Done when you have reached the end\.$/);
  });

  it('keeps its words plain', () => {
    const all = [FOLLOW_INTRO, ...FOLLOW_STEPS, FOLLOW_PANEL_NOTE, FOLLOW_HINT, FOLLOW_TITLE, FOLLOW_LOST_TITLE, FOLLOW_GAP_TITLE, followStatus(3, true), followStatus(3, false), followStatus(9, true, 1), followStatus(9, true, 2), ownScrollNotice('frame'), ownScrollNotice('canvas'), followNotice({ ...fine, end: 'many', parts: 3, unsure: 2, resized: 1 })!];
    for (const text of all) {
      expect(text, text).not.toMatch(/[\u2014\u2013\u2192]/);
      expect(text, text).not.toMatch(/\b(pro|upgrade|licen[cs]e|premium)\b/i);
    }
  });
});
