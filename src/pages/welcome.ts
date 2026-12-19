// The page that opens once, right after PelaShot is installed, and from the menu or Settings
// whenever it is wanted: where the button is, what each way to capture does, which keys start one.
import { MODE_ICONS, MODE_ITEMS, MORE_ITEMS, modeKey } from '../shared/modes';
import { applyTheme, h } from '../shared/ui';

declare const __MODES__: string[];
const AVAILABLE = new Set(__MODES__);

function card(icon: string, label: string, about: string, key = ''): HTMLElement {
  const top = h('div', { class: 'top' });
  top.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true">${icon}</svg>`;
  top.append(h('b', {}, label));
  if (key) top.append(h('kbd', {}, key));
  return h('div', { class: 'way' }, top, h('p', {}, about));
}

async function build(): Promise<void> {
  await applyTheme();
  // The keys are read from the browser, which shows them the way this computer writes them and
  // knows which ones it could not give because something else had them.
  const order = MODE_ITEMS.map((item) => `capture-${item.mode}`);
  const place = (name = '') => (order.includes(name) ? order.indexOf(name) : order.length);
  // In the order of the menu, whatever order the browser lists them in.
  const commands = (await chrome.commands.getAll()).filter((c) => c.name && !c.name.startsWith('_')).sort((a, b) => place(a.name) - place(b.name));
  const keyOf = (mode: string) => commands.find((c) => c.name === `capture-${mode}`)?.shortcut ?? '';

  const grid = document.getElementById('grid')!;
  for (const item of MODE_ITEMS) {
    const mode = modeKey(item);
    if (AVAILABLE.has(mode)) grid.append(card(MODE_ICONS[mode], item.label, item.about, item.opts ? '' : keyOf(item.mode)));
  }
  for (const item of MORE_ITEMS) grid.append(card(item.icon, item.label, item.about));

  document.getElementById('keys')!.replaceChildren(...commands.flatMap((c) => [h('span', {}, c.description ?? c.name ?? ''), c.shortcut ? h('kbd', {}, c.shortcut) : h('span', { class: 'muted' }, 'Not set')]));
  document.getElementById('unset')!.hidden = commands.every((c) => c.shortcut);
  // The browser's shortcut page is one of its own, which a plain link may not open.
  document.getElementById('changeKeys')!.addEventListener('click', () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

  // Edge marks "show on the toolbar" with an eye where the other browsers have a pin.
  const brands = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands ?? [];
  if (brands.some((b) => /edge/i.test(b.brand))) document.getElementById('pinWord')!.textContent = 'eye';
}
void build();
