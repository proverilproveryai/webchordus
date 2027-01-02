import { mountTempoDigits } from './tempo-digits.ts';
import './surface.css';
import { Synth } from './audio.ts';
import { mountGrid } from './harmonic-grid.ts';
import './visuals/font.ts';
import { mountInstrument } from './instrument-ui.ts';
import { isLivePage } from './live-network.ts';
import { mountPerformanceVisual } from './visuals/performance-visual.ts';
import { performanceAtlas } from './visuals/graphics/scenes/performance-atlas.ts';

const live = isLivePage();
const standalone = matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const mobile = appleMobile || /Android/.test(navigator.userAgent);
const landscape = matchMedia('(orientation: landscape)');
const orientationAllowed = () => !mobile || landscape.matches;
const installGuide = document.querySelector<HTMLElement>('#mobile-install')!;
const rotateGuide = document.querySelector<HTMLElement>('#mobile-rotate')!;
const entry = document.querySelector<HTMLElement>('#entry')!;
const enter = document.querySelector<HTMLButtonElement>('#enter-fullscreen')!;
const template = document.querySelector<HTMLTemplateElement>('#instrument-template')!;
const root = document.documentElement;
const synth = new Synth();
let application: HTMLElement | undefined;
let instrument: ReturnType<typeof mountInstrument> | undefined;
let fullscreen: HTMLButtonElement | undefined;
let wantsInstrument = live && standalone;

function layoutEditors(instrument: HTMLElement): HTMLElement {
  const tabs = instrument.querySelector('.sections')!;
  const chords = instrument.querySelector('#panel-chords')!;
  chords.removeAttribute('role');
  const heading = document.createElement('h2');
  heading.id = 'chords-heading';
  heading.textContent = 'Аккорды';
  chords.setAttribute('aria-labelledby', heading.id);
  const pane = document.createElement('div');
  pane.className = 'editor-pane';
  const panels = document.createElement('div');
  panels.className = 'editor-content';
  const visual = document.createElement('section');
  visual.id = 'panel-visual';
  panels.append(visual);
  pane.append(panels);
  chords.before(heading);
  chords.after(pane);

  if (!live) {
    const template = document.querySelector<HTMLTemplateElement>('#instrument-controls-template')!;
    const controls = template.content.cloneNode(true) as DocumentFragment;
    instrument.dataset.webPads = '';
    mountTempoDigits(instrument.querySelector<HTMLButtonElement>('#transport-tempo')!);
    const title = instrument.querySelector('h1')!;
    const wordmark = document.createElement('span');
    wordmark.textContent = title.textContent;
    title.replaceChildren(wordmark);
    instrument.querySelector('.screen-actions')!.prepend(controls.querySelector('.instrument-views')!);
    instrument.append(controls.querySelector('#padboard')!);
    const bend = document.createElement('div');
    bend.className = 'bend-wheel';
    instrument.querySelector('.padboard-body')!.prepend(bend);
  }

  const visualTab = tabs.querySelector('#tab-chords')!;
  visualTab.id = 'tab-visual';
  visualTab.textContent = 'Визуализация';
  visualTab.setAttribute('aria-controls', visual.id);
  const channel = document.createElement('div');
  channel.id = 'editor-channel';
  channel.hidden = true;
  channel.setAttribute('role', 'group');
  channel.setAttribute('aria-label', 'Редактируемый канал');
  visual.setAttribute('role', 'tabpanel');
  visual.setAttribute('aria-labelledby', visualTab.id);
  panels.append(...instrument.querySelectorAll('#panel-routing, #panel-synths, #panel-effects'));
  pane.prepend(channel);
  chords.before(tabs);
  instrument.querySelector('#fx-channel')!.closest('label')!.remove();
  return visual;
}

const webkit = document as Document & {
  webkitFullscreenElement?: Element;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => void | Promise<void>;
};
const webkitRoot = root as HTMLElement & { webkitRequestFullscreen?: () => void | Promise<void> };
const activeScreen = () => document.fullscreenElement || webkit.webkitFullscreenElement;
function screenApi() {
  if (document.fullscreenEnabled !== false && typeof root.requestFullscreen === 'function' &&
      typeof document.exitFullscreen === 'function') {
    return { enter: () => root.requestFullscreen(), exit: () => document.exitFullscreen() };
  }
  if (webkit.webkitFullscreenEnabled !== false && typeof webkitRoot.webkitRequestFullscreen === 'function' &&
      typeof webkit.webkitExitFullscreen === 'function') {
    return { enter: () => webkitRoot.webkitRequestFullscreen!(), exit: () => webkit.webkitExitFullscreen!() };
  }
}

function syncFullscreen(): void {
  const active = Boolean(activeScreen());
  const unavailable = !screenApi();
  const reason = 'Полный экран недоступен. Можно играть в обычном окне.';
  if (fullscreen) {
    const button = fullscreen;
    button.hidden = standalone || (!pages && !active && unavailable);
    button.disabled = pages && unavailable;
    button.title = button.disabled ? reason : '';
    button.textContent = active ? 'Свернуть' : 'На весь экран';
    button.setAttribute('aria-label', button.textContent);
    button.setAttribute('aria-pressed', String(active));
  }
  const info = document.getElementById('fullscreen-info');
  if (info) info.textContent = standalone ? 'Полный экран · PWA' : unavailable ? reason :
    (active ? 'Полный экран включён' : 'Полный экран доступен');
}

let noticeTimer = 0;
function fullscreenError() {
  syncFullscreen();
  const notice = application?.querySelector<HTMLElement>('#fullscreen-notice');
  if (!notice) return;
  notice.hidden = false;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => { notice.hidden = true; }, 3500);
}

async function requestFullscreen(): Promise<void> {
  const api = screenApi();
  if (!api || standalone) { syncFullscreen(); return; }
  try {
    const notice = application?.querySelector<HTMLElement>('#fullscreen-notice');
    if (notice) notice.hidden = true;
    if (activeScreen()) await api.exit();
    else await api.enter();
    syncFullscreen();
  } catch { fullscreenError(); }
}

let stopGrid: (() => void) | undefined;
function startGrid() {
  if (pages && !wantsInstrument && !stopGrid) stopGrid = mountGrid(entry.querySelector<HTMLCanvasElement>('#harmonic-grid')!);
}

function stopPoster() {
  stopGrid?.();
  stopGrid = undefined;
}

function showInstrument(): void {
  stopPoster();
  root.dataset.playing = '';
  if (!application) {
    application = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
    application.dataset.enter = '';
    document.body.append(application);
    const visual = layoutEditors(application);
    const observeVisual = mountPerformanceVisual(visual, performanceAtlas);
    instrument = mountInstrument(false, observeVisual, synth);
    application.querySelector<HTMLButtonElement>('#back-to-launcher')?.addEventListener('click', leaveInstrument);
    fullscreen = application.querySelector<HTMLButtonElement>('#instrument-fullscreen')!;
    fullscreen.addEventListener('click', requestFullscreen);
    const sound = application.querySelector<HTMLButtonElement>('#audio')!;
    if (typeof AudioContext !== 'function') {
      sound.disabled = true;
      sound.textContent = 'Звук недоступен';
    }
  }
  entry.hidden = true;
  application.hidden = false;
  syncFullscreen();
  window.scrollTo(0, 0);
  if (!live) instrument?.openDefaultSection();
  void instrument?.startAudio();
}

function hideInstrument(): void {
  for (const dialog of application?.querySelectorAll<HTMLDialogElement>('dialog[open]') ?? []) dialog.close();
  if (application && !application.hidden) instrument?.silence();
  if (application) application.hidden = true;
  delete root.dataset.playing;
  entry.hidden = false;
  startGrid();
}

function leaveInstrument(): void {
  wantsInstrument = false;
  hideInstrument();
  enter.focus({ preventScroll: true });
  if (activeScreen()) void requestFullscreen();
}

const pages = !live;
const needsInstallation = () => !pages && appleMobile && !standalone;

function syncMobileLaunch(): void {
  const orientationReady = orientationAllowed();
  const needsInstall = needsInstallation();
  const canPlay = !needsInstall && orientationReady;
  enter.hidden = !canPlay && (!pages || wantsInstrument);
  installGuide.hidden = !needsInstall;
  rotateGuide.hidden = (pages && !wantsInstrument) || orientationReady || needsInstall;
  if (canPlay && wantsInstrument) {
    showInstrument();
  } else if (!canPlay) {
    const wasPlaying = Boolean(application && !application.hidden);
    hideInstrument();
    if (wasPlaying) rotateGuide.querySelector('h2')!.focus({ preventScroll: true });
  }
}

if (pages && !standalone) {
  const fit = () => {
    const viewport = window.visualViewport;
    if (viewport && viewport.scale !== 1) return;
    root.style.setProperty('--play-height', Math.floor(viewport?.height || innerHeight) + 'px');
    root.style.setProperty('--play-width', Math.floor(viewport?.width || innerWidth) + 'px');
  };
  fit();
  window.visualViewport?.addEventListener('resize', fit);
  window.addEventListener('resize', fit);
  window.addEventListener('pageshow', syncFullscreen);
}
syncFullscreen();

if (pages) {
  entry.classList.add('poster');
  for (const id of ['pages-welcome', 'orbit-guides', 'orbit-satellite', 'harmonic-grid', 'ipad-browser', 'poster-links']) {
    document.getElementById(id)!.hidden = false;
  }
  const label = document.createElement('span');
  label.textContent = 'START';
  enter.replaceChildren(label);
  for (const link of entry.querySelectorAll('#poster-links a')) {
    const inner = document.createElement('span');
    inner.append(...link.childNodes);
    link.append(inner);
  }
  startGrid();
}
enter.addEventListener('click', () => {
  if (needsInstallation() || (!pages && !orientationAllowed())) return;
  wantsInstrument = true;
  synth.setMuted(false);
  stopPoster();
  if (orientationAllowed()) showInstrument();
  else {
    // Unlock while START still owns the gesture, before the rotation prompt.
    if (typeof AudioContext === 'function') void synth.resumeMaster().catch(() => {});
    syncMobileLaunch();
  }
  if (!activeScreen()) void requestFullscreen();
});
for (const name of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(name, syncFullscreen);
for (const name of ['fullscreenerror', 'webkitfullscreenerror']) document.addEventListener(name, fullscreenError);
if (mobile) {
  root.dataset.mobile = '';
  document.querySelector('#mobile-install-address')!.textContent = new URL('./', location.href).href;
  landscape.addEventListener('change', syncMobileLaunch);
  syncMobileLaunch();
} else if (wantsInstrument) showInstrument();
