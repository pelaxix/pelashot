export interface Rect { x: number; y: number; w: number; h: number }

export type Mode = 'visible' | 'full' | 'region' | 'element' | 'scrollarea' | 'follow';

/** One piece of a captured frame to paint into the output. All values are CSS pixels. */
export interface DrawOp {
  frame: number;
  sx: number; sy: number; sw: number; sh: number;
  dx: number; dy: number;
}

export interface TileInfo { y: number; w: number; h: number }

/** A finished capture as stored in history. Pixel sizes are device pixels. */
export interface CaptureRecord {
  id: string;
  url: string;
  title: string;
  domain: string;
  mode: string;
  createdAt: number;
  width: number;
  height: number;
  scale: number;
  tiles: TileInfo[];
  bytes: number;
  thumb?: Blob;
  notice?: string;
  /**
   * Set when the capture has words (see textlayer.ts): the ones the page gave when it was
   * captured, the ones read off the picture afterwards (`read` is 'only'), or both ('too').
   */
  text?: { words: number; links: number; partial?: boolean; read?: 'only' | 'too' };
  /** Editor state (annotations, crop, resize), kept beside the untouched original. */
  edits?: unknown;
}

/** What is known about a capture before its frames are stitched. */
export type CaptureAbout = Pick<CaptureRecord, 'id' | 'url' | 'title' | 'domain' | 'mode' | 'createdAt' | 'scale' | 'notice' | 'text'>;

export interface TileRecord { captureId: string; index: number; blob: Blob }
export interface FrameRecord { captureId: string; index: number; blob: Blob }

/** What the content script reports after preparing a page for capture. */
export interface PageInfo {
  /** 'grid': a scroller (window or element) cropped to `crop`. 'inner': whole window with an inner scroll area expanded. */
  kind: 'grid' | 'inner';
  /** Size of what captureVisibleTab returns, in CSS px. */
  cap: { w: number; h: number };
  /** The part of the viewport that shows scrolled content. */
  view: Rect;
  /** Scrollable content size. */
  total: { w: number; h: number };
  /** Area of the content to keep, in content coordinates. */
  crop: Rect;
  /** True when the target fits on screen and the page should be left exactly as it is. */
  single: boolean;
  pos: { x: number; y: number };
  /** How much of each frame the next one should show again, in CSS px. */
  overlap: number;
  /**
   * Set when the window has nothing to scroll and most of it is taken up by something that does
   * its own scrolling: a frame, or a canvas an app draws on.
   */
  own?: 'frame' | 'canvas';
}

/** Where the page says a frame is. Positions and sizes are places in the finished picture, not scroll positions: the two part ways when content moves between frames. */
export interface GotoResult {
  x: number; y: number;
  total: { w: number; h: number };
  /** Top edge (viewport px) of bottom-pinned elements shown in this frame, if any. */
  footerTop?: number;
}

/** What the page reports right before a frame is taken. A page that is captured as it stands reports nothing but `ok`. */
export interface ShotReady {
  ok: true;
  /** Where the frame is now, if the page had to move once more. */
  x?: number; y?: number;
  total?: { w: number; h: number };
  /**
   * How much of the bottom of this frame the next one should show again and supply: more than
   * usual when something there is still waiting to appear, 0 when something pinned is showing there.
   */
  lap?: number;
  /** Milliseconds spent waiting for the page rather than working. */
  waited?: number;
}

/** One address of a list being captured, and how it went. */
export interface BatchItem {
  url: string;
  state: 'waiting' | 'loading' | 'capturing' | 'done' | 'failed';
  /** The capture it became, when it worked. */
  id?: string;
  /** What went wrong, or what the capture has to say about itself. */
  note?: string;
}

/**
 * A list of addresses being captured one after another. It is kept in session storage, where the
 * page that started it reads how far it has got.
 */
export interface Batch {
  items: BatchItem[];
  running: boolean;
  /** Why it ended before the end of the list, if it did. */
  stopped?: string;
  /** Where the captures were saved, as a sentence. */
  saved?: string;
}
