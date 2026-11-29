// Run with Node; the share folder only needs to contain its one HTML file.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const here = new URL('./', import.meta.url);
const readText = name => readFile(new URL(name, here), 'utf8');
const dataURI = async (name, mime) =>
  'data:' + mime + ';base64,' + (await readFile(new URL(name, here))).toString('base64');
let html = await readText('index.html');
const css = await readText('style.css');
const js = await readText('site.js');

function once(before, after) {
  if (html.split(before).length !== 2) throw new Error('Source changed: expected one ' + before);
  html = html.replace(before, () => after); // CSS and JS can contain literal "$" sequences.
}
if (/<\/style/i.test(css) || /@import\b|url\(\s*['"]?(?![#])[^'"#\s)]/i.test(css) ||
    /<\/script/i.test(js)) throw new Error('Review new asset references before exporting.');
once('href="./o.svg"', 'href="' + await dataURI('o.svg', 'image/svg+xml') + '"');
once('<link rel="stylesheet" href="./style.css">', '<style>\n' + css + '\n</style>');
once('  <script src="./site.js" defer></script>', '');
const screenshots = [...new Set(Array.from(html.matchAll(/src="(\.\/assets\/[\w-]+\.png)"/g), m => m[1]))];
if (!screenshots.length) throw new Error('No product screenshots found.');
for (const asset of screenshots) {
  once('src="' + asset + '"', 'src="' + await dataURI(asset, 'image/png') + '"');
  once('href="' + asset + '"', 'data-full-image'); // Turn into a real link only after it is usable.
}
const unresolved = Array.from(html.matchAll(/\s(?:src|href|poster|srcset)\s*=\s*["']([^"']*)["']/gi),
  m => m[1]).filter(x => !x.startsWith('#') && !x.startsWith('data:'));
if (unresolved.length) throw new Error('Unbundled resource: ' + unresolved.join(', '));

// Browsers block top-level navigation to data: images. Make a working new-tab
// link from the embedded PNG without bundling a second copy of every image.
const fullSizeLinks = `for (const link of document.querySelectorAll('a[data-full-image]')) {
  const encoded = link.querySelector('img').getAttribute('src').split(',')[1];
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  link.href = URL.createObjectURL(new Blob([bytes], {type: 'image/png'}));
}`;
once('</body>', '<script>\n' + js + '\n</script>\n<script>\n' + fullSizeLinks + '\n</script>\n</body>');
const out = new URL('./share/O-产品介绍.html', here);
await mkdir(new URL('./share/', here), {recursive: true});
await writeFile(out, html, 'utf8');
console.log(fileURLToPath(out) + ' | ' + screenshots.length + ' screenshots | ' + Buffer.byteLength(html) + ' bytes');
