import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [destination] = process.argv.slice(2);
if (!destination) throw new Error('Pass the VST3 web resources directory');
const source = fileURLToPath(new URL('../dist/', import.meta.url));
const html = await readFile(join(source, 'index.html'), 'utf8');
if (!html.includes('<head>')) throw new Error('Invalid web build');
await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
for (const item of await readdir(source)) {
  if (['downloads', 'index.html'].includes(item)) continue;
  await cp(join(source, item), join(destination, item), { recursive: true });
}
await writeFile(join(destination, 'index.html'), html.replace('<head>',
  '<head>\n  <meta name="webchordus-vst3" content="local">'));
const manifest = join(destination, 'minichord.webmanifest');
await writeFile(manifest, JSON.stringify({
  ...JSON.parse(await readFile(manifest, 'utf8')), name: 'webchordus VST3', short_name: 'webchordus VST3',
}));
