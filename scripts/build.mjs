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
const MODES = ['full', 'visible', 'region', 'element', 'scrollarea', 'follow', 'infinite', 'alltabs'];
// Not minified: the code that ships is meant to be readable by anyone who wants to check it.
const common = { define: { __MODES__: JSON.stringify(MODES) }, bundle: true, target: 'chrome120', minify: false, sourcemap: false, logLevel: 'warning', legalComments: 'none', metafile: true };
const builds = [
  await build({ ...common, entryPoints: { background: 'src/background.ts' }, outdir: out, format: 'esm' }),
  await build({ ...common, entryPoints: { content: 'src/content.ts' }, outdir: out, format: 'iife' }),
  await build({
    ...common, format: 'esm', outdir: out,
    entryPoints: { offscreen: 'src/pages/offscreen.ts', popup: 'src/pages/popup.ts', editor: 'src/pages/editor.ts', history: 'src/pages/history.ts', options: 'src/pages/options.ts', list: 'src/pages/list.ts', welcome: 'src/pages/welcome.ts' },
  }),
  await build({ ...common, entryPoints: { 'ocr/worker': 'src/ocr/worker.ts' }, outdir: out, format: 'iife' }),
];
cpSync('static', out, { recursive: true });
// Nunito (SIL Open Font License) gives the pages the rounded, friendly type it wants without any network request.
mkdirSync(`${out}/fonts`, { recursive: true });
for (const subset of ['latin', 'latin-ext']) cpSync(`node_modules/@fontsource-variable/nunito/files/nunito-${subset}-wght-normal.woff2`, `${out}/fonts/nunito-${subset}.woff2`);
cpSync('node_modules/@fontsource-variable/nunito/LICENSE', `${out}/fonts/OFL.txt`);
makeIcons(`${out}/icons`);

// The engine that reads text off a picture: Tesseract compiled to WebAssembly, and what it knows
// about English. The files are copied exactly as their packages hold them, so anyone can compare
// them with the originals (the versions are in licenses.txt). The first engine is for processors
// that can work on several numbers at once, which is nearly all of them; the second for the rest.
const ENGINES = ['tesseract-core-relaxedsimd-lstm', 'tesseract-core-lstm'];
for (const name of ENGINES) for (const ext of ['js', 'wasm']) cpSync(`node_modules/tesseract.js-core/${name}.${ext}`, `${out}/ocr/${name}.${ext}`);
cpSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', `${out}/ocr/eng.traineddata.gz`);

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
// The reader's engine is not bundled but shipped as files, and it is built from other libraries in turn.
const version = (name) => JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')).version;
const rule = '='.repeat(72);
notices.push(rule, 'The text reader (the files in the ocr folder)', rule, '',
  `tesseract.js-core ${version('tesseract.js-core')} is the Tesseract OCR engine compiled to WebAssembly by the Tesseract.js project.`,
  `eng.traineddata.gz is the English language data of the Tesseract project (tessdata_best, in its whole-number form), as packaged in @tesseract.js-data/eng ${version('@tesseract.js-data/eng')}.`,
  'Both, and Tesseract itself, are under the Apache License 2.0:', '', readFileSync('node_modules/tesseract.js-core/LICENSE', 'utf8').trim(), '',
  'The engine is built with Emscripten and contains the libraries below. This software is based in part on the work of the Independent JPEG Group.', '');
for (const [name, file] of [['Leptonica', 'leptonica'], ['libpng', 'libpng'], ['The Independent JPEG Group\'s JPEG software', 'libjpeg'], ['LibTIFF', 'libtiff'], ['libwebp', 'libwebp'], ['GIFLIB', 'giflib'], ['zlib', 'zlib'], ['OpenLibm', 'openlibm'], ['Emscripten', 'emscripten'], ['musl (the C library Emscripten supplies)', 'musl']]) {
  notices.push('-'.repeat(72), name, '-'.repeat(72), '', readFileSync(`licenses/${file}.txt`, 'utf8').trim(), '');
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
for (const file of [...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon), manifest.action.default_popup, manifest.background.service_worker, manifest.options_page, 'welcome.html', 'welcome.js', 'ocr/worker.js']) {
  if (!existsSync(`${out}/${file}`)) problems.push(`${file} is needed and missing from the build`);
}
// Compiled code may run (the text reader is WebAssembly), but only from the extension's own files,
// and nothing else is loosened: no code from text, none from another place.
if (manifest.content_security_policy?.extension_pages !== "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" || Object.keys(manifest.content_security_policy).length !== 1) problems.push('the content security policy is not the one expected');
// The reader must have no way to fetch anything: its scripts may not even name a place on the network.
for (const file of readdirSync(`${out}/ocr`).filter((f) => f.endsWith('.js'))) {
  const named = /\b(?:https?|wss?|ftp):\/\/[^\s"'`)]+/.exec(readFileSync(`${out}/ocr/${file}`, 'utf8'));
  if (named) problems.push(`ocr/${file} names a place on the network: ${named[0]}`);
}
if (problems.length) throw new Error(`Refusing to build: ${problems.join('; ')}`);
if (test) manifest.host_permissions = ['<all_urls>'];
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(`built ${out}/`);
