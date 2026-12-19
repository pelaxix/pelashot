export interface NameContext { title: string; url: string; mode: string; date: Date; n: number; /** Used for {domain} in place of the address's own, for pictures that did not come from a page. */ domain?: string }

const pad = (v: number) => String(v).padStart(2, '0');

export function domainOf(url: string): string {
  try {
    const u = new URL(url);
    return u.hostname || u.protocol.replace(':', '');
  } catch {
    return 'page';
  }
}

/** Removes anything Windows or macOS would refuse in a file name. */
export function sanitizeFilename(name: string, max = 150): string {
  let out = name
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/_{2,}/g, '_')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (out.length > max) out = out.slice(0, max).replace(/[.\s]+$/g, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(out)) out = `_${out}`;
  return out || 'screenshot';
}

/** Fills {title} {domain} {url} {date} {time} {mode} {n} and returns a safe name without extension. */
export function buildFilename(template: string, ctx: NameContext): string {
  const d = ctx.date;
  const values: Record<string, string> = {
    title: ctx.title || 'untitled',
    domain: ctx.domain || domainOf(ctx.url),
    url: ctx.url.replace(/^[a-z-]+:\/\//i, '').replace(/[?#].*$/, ''),
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`,
    mode: ctx.mode,
    n: String(ctx.n),
  };
  const filled = (template || '{domain}_{date}_{time}').replace(/\{(\w+)\}/g, (m, key: string) => (key in values ? values[key] : m));
  return sanitizeFilename(filled);
}
