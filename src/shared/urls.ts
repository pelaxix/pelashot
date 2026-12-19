// Reads a list of web addresses as people really paste them: one per line, perhaps with bullets,
// numbers, quotes or a label in front, sometimes without the "https://". No browser APIs in here.

/** The most addresses one run takes. Every capture is kept in history, so there has to be an end. */
export const MAX_LIST = 200;

export interface UrlList {
  /** Addresses to capture, in the order given, each one once. */
  urls: string[];
  /** Lines that had something on them but no web address. */
  skipped: string[];
  /** How many addresses were left out for being on the list already. */
  repeats: number;
  /** How many addresses were left out for coming after the limit. */
  over: number;
}

/** Takes away what often clings to an address in running text: quotes, brackets, a comma or full stop after it. */
function bare(word: string): string {
  let w = word.trim().replace(/^[<(\["'“‘]+/, '');
  for (;;) {
    const last = w.slice(-1);
    const closes = last === ')' ? '(' : last === ']' ? '[' : '';
    // A closing bracket stays when it has its opening one inside the address, as in ".../Mercury_(planet)".
    if (closes ? w.split(closes).length >= w.split(last).length : !/[>"'”’,;.!]/.test(last)) return w;
    if (!w) return w;
    w = w.slice(0, -1);
  }
}

/** Turns one word of a line into a web address, or null when it is not one. */
export function toAddress(word: string): string | null {
  let w = bare(word);
  if (!w) return null;
  // "example.com/page" and "localhost:8080" are addresses written without their scheme.
  const schemeless = !/^[a-z][a-z0-9+.-]*:/i.test(w) || /^[^\s/:@]+:\d+([/?#]|$)/.test(w);
  if (schemeless) {
    const local = /^(localhost|\d+\.\d+\.\d+\.\d+)(:\d+)?([/?#]|$)/i.test(w);
    if (!local && !/^[^\s/:@]+\.[a-z][a-z0-9-]+(:\d+)?([/?#]|$)/i.test(w)) return null;
    w = `${local ? 'http' : 'https'}://${w}`;
  }
  try {
    const u = new URL(w);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return null;
    return u.href;
  } catch {
    return null;
  }
}

export function parseUrls(text: string, max = MAX_LIST): UrlList {
  const out: UrlList = { urls: [], skipped: [], repeats: 0, over: 0 };
  const seen = new Set<string>();
  for (const raw of text.split(/[\r\n]+/)) {
    const line = raw.trim();
    if (!line) continue;
    // Addresses have no spaces in them, so each word is looked at on its own: a line may hold
    // a label and an address, or several addresses.
    const found = line.split(/\s+/).map(toAddress).filter((u): u is string => !!u);
    if (!found.length) { out.skipped.push(line); continue; }
    for (const url of found) {
      if (seen.has(url)) { out.repeats++; continue; }
      seen.add(url);
      if (out.urls.length < max) out.urls.push(url);
      else out.over++;
    }
  }
  return out;
}
