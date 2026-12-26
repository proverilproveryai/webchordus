import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const mode = process.argv[2];
const win = process.platform === 'win32' && process.arch === 'x64';
const mac = process.platform === 'darwin' && process.arch === 'arm64';
const faust = mode === 'faust' || process.argv.includes('--faust');
const probe = mode === 'probe' || mode === 'probe-test';
const env = process.env;

function fail(message) {
  console.error('webchordus VST3: ' + message);
  process.exit(1);
}
function run(file, args, capture = false) {
  const result = spawnSync(file, args, { stdio: capture ? 'pipe' : 'inherit', encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) {
    fail(file + ' ' + args.join(' ') + ' — ' + (result.error?.message ?? result.stderr ?? 'exit ' + result.status));
  }
  return result.stdout;
}
function npm(name) {
  run(process.execPath, [env.npm_execpath, 'run', name]);
}
function webTests(assets, quick = false) {
  env.WEBCHORDUS_VST3_TEST_ASSETS = assets;
  run(process.execPath, ['node_modules/playwright/cli.js', 'test', '-c', 'playwright.vst3.config.ts',
    ...(quick ? ['--grep', 'VST3 preview'] : [])]);
}

if (mode === 'win' && !win) fail('build:vst3:win requires native Windows x64.');
if (mode === 'mac' && !mac) fail('build:vst3:mac requires native macOS Apple Silicon (arm64).');
if (mode !== 'preview' && !win && !mac) fail('Supported native hosts: Windows x64 and macOS arm64.');
if (process.versions.node.split('.')[0] !== '24') fail('Use Node.js 24 (' + process.version + ' detected).');
if (!existsSync('node_modules/typescript/bin/tsc')) fail('Run npm ci first.');
if (mode === 'preview') {
  npm('build');
  const assets = resolve('dist-vst3/web-preview');
  run(process.execPath, ['scripts/package-vst3-web.mjs', assets]);
  webTests(assets, true);
  process.exit(0);
}

const sdk = env.VST3_SDK_ROOT;
if (!sdk || !['CMakeLists.txt', 'base/source/fstreamer.h', 'public.sdk/source/vst/vstaudioeffect.h',
  'pluginterfaces/vst/ivstevents.h', 'cmake/modules/SMTG_VST3_SDK.cmake'].every(p => existsSync(join(sdk, p))))
  fail('Set VST3_SDK_ROOT to a complete Steinberg VST3 SDK 3.8 checkout with submodules.');

run('cmake', ['--version'], true);
if (win && env.VSCMD_ARG_TGT_ARCH && env.VSCMD_ARG_TGT_ARCH !== 'x64') fail('Use the x64 Native Tools prompt.');
if (mac) run('xcrun', ['--find', 'clang++'], true);
if (faust && !run('faust', ['--version'], true).includes('FAUST Version 2.95.5')) fail('Install Faust 2.95.5.');

const dir = resolve('dist-vst3', (win ? 'win' : 'mac') + (faust ? '-faust' : probe ? '-probe' : ''));
const parallel = env.CMAKE_BUILD_PARALLEL_LEVEL || '4';
const config = ['-S', 'vst3', '-B', dir, '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_TESTING=ON',
  '-DVST3_SDK_ROOT=' + resolve(sdk), '-DWEBCHORDUS_PRODUCT=' + (probe ? 'OFF' : 'ON'),
  '-DWEBCHORDUS_FAUST=' + (faust ? 'ON' : 'OFF'), '-DWEBCHORDUS_NODE=' + process.execPath];
if (win && !existsSync(join(dir, 'CMakeCache.txt'))) {
  if (env.CMAKE_GENERATOR === 'Ninja' || (!env.CMAKE_GENERATOR && env.VSCMD_ARG_TGT_ARCH === 'x64' &&
      spawnSync('ninja', ['--version'], { windowsHide: true }).status === 0)) config.push('-G', 'Ninja');
  else config.push('-A', 'x64');
}
for (const name of ['CIVETWEB', 'WEBCHORDUS_JSON', 'WEBVIEW2']) {
  const key = 'FETCHCONTENT_SOURCE_DIR_' + name;
  if (env[key]) config.push('-D' + key + '=' + resolve(env[key]));
}
run('cmake', config);
if (!probe) npm('build');
const targets = probe ? ['webchordus_probe'] : ['webchordus_bundle', 'validator'];
if (mode === 'test' || mode === 'probe-test') targets.push('webchordus_probe_test', 'webchordus_performance_test');
if (faust) targets.push('webchordus_faust_test');
run('cmake', ['--build', dir, '--config', 'Release', '--parallel', parallel, '--target', ...targets]);
const ctest = ['--test-dir', dir, '-C', 'Release', '--output-on-failure', '--no-tests=error'];
if (mode === 'probe-test') run('ctest', ctest);
if (!probe) {
  const [bundle, validator, host] = readFileSync(join(dir, 'release-Release.txt'), 'utf8').trim().split(/\r?\n/);
  const assets = join(bundle, 'Contents', 'Resources', 'web');
  if (!existsSync(join(assets, 'index.html'))) fail('Missing web assets in ' + bundle);
  if (mac) run('codesign', ['--verify', '--strict', bundle]);
  run(validator, [bundle]);
  if (mode === 'test') {
    run('ctest', ctest);
    const bridge = ['scripts/test-vst3-bridge.mjs', host, bundle];
    run(process.execPath, [...bridge, ...(process.argv.includes('--lan') ? ['--lan'] : [])]);
    if (win && process.argv.includes('--editor')) run(process.execPath, [...bridge, '--editor']);
    webTests(assets);
  } else if (faust) run('ctest', [...ctest, '-R', '^webchordus_faust$']);
  console.log('Release: ' + bundle);
}
