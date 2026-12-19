// Bundles the extension into dist/ (or dist-test/ with --test, which adds host access so
// automated tests can start captures without a real toolbar click).
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { makeIcons } from './icons.mjs';

const test = process.argv.includes('--test');
const out = test ? 'dist-test' : 'dist';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Capture modes offered in the popup. Grows as milestones land.
const MODES = ['full', 'visible', 'region', 'element', 'scrollarea', 'infinite', 'alltabs'];
// Not minified: the code that ships is meant to be readable by anyone who wants to check it.
const common = { define: { __MODES__: JSON.stringify(MODES) }, bundle: true, target: 'chrome120', minify: false, sourcemap: false, logLevel: 'warning', legalComments: 'none', metafile: true };
const builds = [
  await build({ ...common, entryPoints: { background: 'src/background.ts' }, outdir: out, format: 'esm' }),
  await build({ ...common, entryPoints: { content: 'src/content.ts' }, outdir: out, format: 'iife' }),
  await build({
    ...common, format: 'esm', outdir: out,
    entryPoints: { offscreen: 'src/pages/offscreen.ts', popup: 'src/pages/popup.ts', editor: 'src/pages/editor.ts', history: 'src/pages/history.ts', options: 'src/pages/options.ts', list: 'src/pages/list.ts', welcome: 'src/pages/welcome.ts' },
  }),
];
cpSync('static', out, { recursive: true });
// Nunito (SIL Open Font License) gives the pages the rounded, friendly type it wants without any network request.
mkdirSync(`${out}/fonts`, { recursive: true });
for (const subset of ['latin', 'latin-ext']) cpSync(`node_modules/@fontsource-variable/nunito/files/nunito-${subset}-wght-normal.woff2`, `${out}/fonts/nunito-${subset}.woff2`);
cpSync('node_modules/@fontsource-variable/nunito/LICENSE', `${out}/fonts/OFL.txt`);
makeIcons(`${out}/icons`);

// Every package whose code ends up in the bundles ships with its licence text, as those licences ask.
const bundled = new Set();
for (const b of builds) for (const file of Object.keys(b.metafile.inputs)) {
  const m = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(file);
  if (m) bundled.add(m[1]);
}
const notices = ['PelaShot includes the following open source software.', 'The Nunito typeface is licensed separately: see fonts/OFL.txt.', ''];
for (const name of [...bundled].sort()) {
  const dir = `node_modules/${name}`;
  const pkg = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'));
  const file = readdirSync(dir).find((f) => /^licen[cs]e(\.|$)/i.test(f));
  if (!file) throw new Error(`${name} is bundled but has no licence file to ship`);
  notices.push('='.repeat(72), `${name} ${pkg.version} (${pkg.license})`, '='.repeat(72), '', readFileSync(`${dir}/${file}`, 'utf8').trim(), '');
}
writeFileSync(`${out}/licenses.txt`, notices.join('\n'));

const manifest = JSON.parse(readFileSync('src/manifest.json', 'utf8'));
manifest.version = JSON.parse(readFileSync('package.json', 'utf8')).version;
// What ships must ask for exactly this at install time and nothing more. Anything else is a
// decision for a person, not something a build should let through by accident.
const INSTALL = ['activeTab', 'scripting', 'storage', 'unlimitedStorage', 'downloads', 'contextMenus', 'offscreen'];
const problems = [];
if (JSON.stringify(manifest.permissions) !== JSON.stringify(INSTALL)) problems.push(`permissions are ${manifest.permissions}`);
if (manifest.host_permissions || manifest.content_scripts || manifest.externally_connectable || manifest.web_accessible_resources) problems.push('the manifest grants access it should not');
if (manifest.description.length > 132) problems.push(`the description is ${manifest.description.length} characters (the store allows 132)`);
if (!/^\d+\.\d+\.\d+$/.test(manifest.version) || manifest.version === '0.0.0') problems.push(`version "${manifest.version}" is not a real version`);
for (const file of [...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon), manifest.action.default_popup, manifest.background.service_worker, manifest.options_page, 'welcome.html', 'welcome.js']) {
  if (!existsSync(`${out}/${file}`)) problems.push(`${file} is needed and missing from the build`);
}
if (problems.length) throw new Error(`Refusing to build: ${problems.join('; ')}`);
if (test) manifest.host_permissions = ['<all_urls>'];
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(`built ${out}/`);
