import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('../node_modules/@grame/faustwasm/', import.meta.url));
const sources = fileURLToPath(new URL('../audio/', import.meta.url));
const output = fileURLToPath(new URL('../public/faust/', import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), 'minichord-faust-'));
try {
  await mkdir(output, { recursive: true });
  for (const [source, prefix] of [
    ['minichord', 'dsp'], ['guitar', 'guitar'], ['harpsichord', 'harpsichord'], ['vintage-poly', 'vintage-poly'],
    ['dub-resonator', 'dub-resonator'], ['nocturne', 'nocturne'],
    ['delay', 'delay'], ['reverb', 'reverb'], ['shimmer', 'shimmer'],
    ['auto-wah', 'auto-wah'], ['tape-stop', 'tape-stop'], ['granular-freeze', 'granular-freeze'], ['spring-reverb', 'spring-reverb'],
  ]) {
    const target = join(temporary, source);
    execFileSync(process.execPath, [join(packageRoot, 'scripts/faust2wasm.js'), join(sources, source + '.dsp'),
      target, '-no-template', '-I', sources], { stdio: 'inherit' });
    await Promise.all(['module.wasm', 'meta.json'].map(name =>
      copyFile(join(target, 'dsp-' + name), join(output, prefix + '-' + name))));
  }
  // Faust serializes processor classes with toString(). Keep the runtime out of Vite's minifier.
  const runtime = await readFile(join(packageRoot, 'dist/esm/index.js'), 'utf8');
  await writeFile(join(output, 'faustwasm.js'), runtime.replace(/\n\/\/# sourceMappingURL=.*$/m, ''));
  await copyFile(join(packageRoot, 'COPYING.txt'), join(output, 'COPYING.txt'));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
