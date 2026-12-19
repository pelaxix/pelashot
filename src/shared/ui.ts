import { getSettings, onSettingsChanged } from './settings';

/**
 * Applies the theme from Settings to the current page. The last choice is also kept in
 * localStorage, which can be read at once, so a page does not flash in the wrong theme while the
 * settings load.
 */
export async function applyTheme(): Promise<void> {
  const use = (theme: string) => { document.documentElement.dataset.theme = theme; };
  try { const cached = localStorage.getItem('theme'); if (cached) use(cached); } catch { /* storage can be unavailable */ }
  const set = async () => {
    const { theme } = await getSettings();
    use(theme);
    try { localStorage.setItem('theme', theme); } catch { /* ignore */ }
  };
  await set();
  onSettingsChanged((changed) => { if (changed.includes('theme')) void set(); });
}

export function toast(text: string, ms = 2200): void {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = String(v);
    else if (k === 'style') el.style.cssText = String(v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k in el) (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  el.append(...children);
  return el;
}

export const formatBytes = (n: number) => (n > 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
