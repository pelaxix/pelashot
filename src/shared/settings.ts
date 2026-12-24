export interface Settings {
  format: 'png' | 'jpeg' | 'webp';
  quality: number;
  iconAction: 'popup' | 'full' | 'visible' | 'region' | 'element';
  afterCapture: 'editor' | 'save';
  saveAs: boolean;
  subfolder: string;
  filenameTemplate: string;
  useFolder: boolean;
  settleDelay: number;
  maxCaptureSeconds: number;
  infiniteMaxHeight: number;
  infiniteMaxSeconds: number;
  hideFixed: boolean;
  footerAtBottom: boolean;
  hideScrollbars: boolean;
  /** Zoom the page in while a full page is captured, so letters get more pixels (see shared/sharper.ts). */
  sharper: boolean;
  /** Keep the page's words and links with each capture, for searchable PDFs. */
  captureText: boolean;
  retentionDays: number;
  theme: 'system' | 'light' | 'dark';
  pdfPaper: 'long' | 'a4' | 'a3' | 'letter' | 'legal' | 'custom';
  pdfLandscape: boolean;
  /** Page size in millimetres when pdfPaper is 'custom'. */
  pdfCustomW: number;
  pdfCustomH: number;
  pdfMargin: number;
  pdfHeader: boolean;
  /** Put the page's words and links into PDFs, so they can be searched, copied and clicked. */
  pdfText: boolean;
  /** What to capture of each page when several are captured at once (all tabs, or a list of addresses). */
  allTabsMode: 'full' | 'visible';
  /** What to do with them afterwards. They are in history either way. */
  allTabsOutput: 'files' | 'pdf' | 'history';
  /** Seconds to give each page of a list after it has loaded, before capturing it. */
  batchDelay: number;
}

export const DEFAULTS: Settings = {
  format: 'png',
  quality: 90,
  iconAction: 'popup',
  afterCapture: 'editor',
  saveAs: false,
  subfolder: 'PelaShot',
  filenameTemplate: '{domain}_{date}_{time}',
  useFolder: false,
  settleDelay: 150,
  maxCaptureSeconds: 120,
  infiniteMaxHeight: 30000,
  infiniteMaxSeconds: 30,
  hideFixed: true,
  footerAtBottom: true,
  hideScrollbars: true,
  sharper: false,
  captureText: true,
  retentionDays: 0,
  theme: 'light',
  pdfPaper: 'long',
  pdfLandscape: false,
  pdfCustomW: 210,
  pdfCustomH: 297,
  pdfMargin: 10,
  pdfHeader: false,
  pdfText: true,
  allTabsMode: 'full',
  allTabsOutput: 'files',
  batchDelay: 2,
};

/** The values each choice setting may take. Anything else falls back to the default. */
const CHOICES: Partial<Record<keyof Settings, readonly unknown[]>> = {
  format: ['png', 'jpeg', 'webp'],
  iconAction: ['popup', 'full', 'visible', 'region', 'element'],
  afterCapture: ['editor', 'save'],
  theme: ['system', 'light', 'dark'],
  pdfPaper: ['long', 'a4', 'a3', 'letter', 'legal', 'custom'],
  allTabsMode: ['full', 'visible'],
  allTabsOutput: ['files', 'pdf', 'history'],
};

/** Keeps only known keys with the right type, so imported or stale data cannot break anything. */
export function sanitizeSettings(raw: unknown): Settings {
  const out: Settings = { ...DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  const src = raw as Record<string, unknown>;
  for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    const v = src[key];
    if (typeof v !== typeof DEFAULTS[key]) continue;
    if (typeof v === 'number' && !Number.isFinite(v)) continue;
    if (CHOICES[key] && !CHOICES[key]!.includes(v)) continue;
    (out as unknown as Record<string, unknown>)[key] = v;
  }
  out.quality = Math.min(100, Math.max(10, Math.round(out.quality)));
  out.settleDelay = Math.min(5000, Math.max(0, out.settleDelay));
  out.maxCaptureSeconds = Math.min(1800, Math.max(5, out.maxCaptureSeconds));
  out.infiniteMaxHeight = Math.min(500000, Math.max(1000, out.infiniteMaxHeight));
  out.infiniteMaxSeconds = Math.min(600, Math.max(2, out.infiniteMaxSeconds));
  out.batchDelay = Math.min(60, Math.max(0, Math.round(out.batchDelay)));
  out.pdfMargin = Math.min(50, Math.max(0, out.pdfMargin));
  out.pdfCustomW = Math.min(5080, Math.max(30, out.pdfCustomW));
  out.pdfCustomH = Math.min(5080, Math.max(30, out.pdfCustomH));
  out.retentionDays = Math.min(3650, Math.max(0, Math.round(out.retentionDays)));
  out.subfolder = out.subfolder.replace(/[<>:"|?*\x00-\x1f]/g, '').split(/[\\/]+/).map((p) => p.trim().replace(/\.+$/, '')).filter(Boolean).join('/');
  return out;
}

const KEYS = Object.keys(DEFAULTS) as (keyof Settings)[];
const MOVED = 'settingsOnDevice';

/** Settings live in this browser profile only (chrome.storage.local), so nothing is sent anywhere. */
export async function getSettings(): Promise<Settings> {
  const local = await chrome.storage.local.get([...KEYS, MOVED]);
  return sanitizeSettings(local[MOVED] ? local : await moveFromSync(local));
}

export async function setSettings(patch: Partial<Settings>): Promise<void> {
  await chrome.storage.local.set(patch);
}

/** Calls back with the names of the settings that changed, in whichever part of the extension changed them. */
export function onSettingsChanged(fn: (changed: (keyof Settings)[]) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const changed = KEYS.filter((k) => k in changes);
    if (changed.length) fn(changed);
  });
}

/**
 * Builds before 0.7 kept settings in Chrome sync storage, which can upload them to the user's
 * Google account. This copies them to the device once and deletes the synced copy.
 */
async function moveFromSync(local: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    const old = await chrome.storage.sync.get(KEYS);
    const merged = { ...old, ...local };
    await chrome.storage.local.set({ ...merged, [MOVED]: true });
    if (Object.keys(old).length) await chrome.storage.sync.remove(KEYS);
    return merged;
  } catch {
    return local;
  }
}
