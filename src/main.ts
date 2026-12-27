import './surface.css';
import './visuals/font.ts';
import { mountInstrument } from './instrument-ui.ts';
import { isLivePage } from './live-network.ts';
import { isVst3Editor, isVst3Page } from './vst3-network.ts';
import { mountPerformanceVisual } from './visuals/performance-visual.ts';
import type { PerformanceEvent } from './performance-events.ts';
import { staffAtlas } from './visuals/graphics/scenes/staff-atlas.ts';
import { performanceAtlas } from './visuals/graphics/scenes/performance-atlas.ts';

const live = isLivePage();
const vst3 = isVst3Page();
const embedded = isVst3Editor();
const standalone = matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const mobile = appleMobile || /Android/.test(navigator.userAgent);
const mobileVst = vst3 && !embedded && (mobile || matchMedia('(pointer: coarse)').matches);
const landscape = matchMedia('(orientation: landscape)');
const orientationAllowed = () => embedded || !(mobile || mobileVst) || landscape.matches;
const installGuide = document.querySelector<HTMLElement>('#mobile-install')!;
const rotateGuide = document.querySelector<HTMLElement>('#mobile-rotate')!;
const entry = document.querySelector<HTMLElement>('#entry')!;
const enter = document.querySelector<HTMLButtonElement>('#enter-fullscreen')!;
const template = document.querySelector<HTMLTemplateElement>('#instrument-template')!;
const root = document.documentElement;
let application: HTMLElement | undefined;
let instrument: ReturnType<typeof mountInstrument> | undefined;
let fullscreen: HTMLButtonElement | undefined;
let wantsInstrument = embedded || ((live || vst3) && standalone);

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

  if (vst3) {
    const visualHeading = document.createElement('h2');
    visualHeading.id = 'visual-heading';
    visualHeading.textContent = 'Визуализация';
    visual.setAttribute('aria-labelledby', visualHeading.id);
    tabs.remove();
    chords.before(visualHeading);
    layoutVst3Controls(instrument);
    return visual;
  }

  if (!live) {
    const template = document.querySelector<HTMLTemplateElement>('#vst3-controls-template')!;
    const controls = template.content.cloneNode(true) as DocumentFragment;
    instrument.dataset.webPads = '';
    const title = instrument.querySelector('h1')!;
    const wordmark = document.createElement('span');
    wordmark.textContent = title.textContent;
    title.replaceChildren(wordmark);
    instrument.querySelector('.screen-actions')!.prepend(controls.querySelector('.vst3-views')!);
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

function layoutVst3Controls(instrument: HTMLElement): void {
  instrument.dataset.vst3 = '';
  instrument.toggleAttribute('data-vst3-external', !embedded);
  const template = document.querySelector<HTMLTemplateElement>('#vst3-controls-template')!;
  const fragment = template.content.cloneNode(true) as DocumentFragment;
  const header = fragment.querySelector('.vst3-header-controls')!;
  const settings = fragment.querySelector('dialog')!;
  const padboard = fragment.querySelector('#padboard')!;
  const scales = instrument.querySelector('.scale-controls')!;
  scales.prepend(scales.querySelector('#scale-mode')!);
  header.querySelector('.vst3-views')!.before(scales);
  const screenActions = instrument.querySelector('.screen-actions')!;
  header.querySelector('.vst3-utilities')!.prepend(screenActions.querySelector('#instrument-fullscreen')!);
  screenActions.replaceWith(header);

  const routing = instrument.querySelector<HTMLElement>('#panel-routing')!;
  routing.removeAttribute('role');
  routing.removeAttribute('aria-labelledby');
  routing.querySelector('.routing-header')!.remove();
  routing.querySelector('.signal-routes')!.prepend(settings.querySelector('#padboard-route')!);
  routing.hidden = false;
  settings.append(routing);
  instrument.append(settings, padboard);
}

function mountAtlasControls(application: HTMLElement, visual: HTMLElement) {
  const panel = visual.parentElement!;
  const compact = document.createElement('button');
  compact.type = 'button';
  compact.className = 'vst3-atlas-compact';
  compact.setAttribute('aria-label', 'Открыть Atlas');
  compact.setAttribute('aria-describedby', 'vst3-atlas-chord vst3-atlas-clock');
  compact.setAttribute('aria-haspopup', 'dialog');
  compact.setAttribute('aria-controls', 'vst3-atlas');
  compact.dataset.vst3Gameplay = '';
  compact.innerHTML = '<strong id="vst3-atlas-chord" class="vst3-atlas-chord">C</strong>' +
    '<span id="vst3-atlas-clock" class="vst3-atlas-clock"></span><span>Atlas</span>';
  const chord = compact.querySelector<HTMLElement>('.vst3-atlas-chord')!;
  const clock = compact.querySelector<HTMLElement>('.vst3-atlas-clock')!;
  const dialog = document.createElement('dialog');
  dialog.id = 'vst3-atlas';
  dialog.setAttribute('aria-labelledby', 'vst3-atlas-heading');
  dialog.innerHTML = `<header class="vst3-settings-header">
    <h2 id="vst3-atlas-heading">Визуализация</h2>
    <form method="dialog"><button type="submit" autofocus>Закрыть</button></form>
  </header><div class="vst3-atlas-content"></div>`;
  application.append(compact, dialog);
  const compactLayout = matchMedia('(max-width: 599px), (orientation: landscape) and (max-height: 540px)');
  application.toggleAttribute('data-compact-atlas', compactLayout.matches);
  const clockLabels = { stopped: 'Стоп', playing: 'Ход', waiting: 'Ожидание', lost: 'Связь потеряна' };
  compact.addEventListener('click', () => {
    if (dialog.open) return;
    dialog.querySelector('.vst3-atlas-content')!.append(visual);
    dialog.showModal();
  });
  dialog.addEventListener('close', () => {
    panel.append(visual);
    if (!application.hidden && !compact.inert && compactLayout.matches && !application.hasAttribute('data-padboard')) {
      compact.focus();
    }
  });
  compactLayout.addEventListener('change', () => {
    application.toggleAttribute('data-compact-atlas', compactLayout.matches);
    if (!compactLayout.matches && dialog.open) dialog.close();
  });
  return (event: PerformanceEvent) => {
    if (event.type === 'chord') chord.textContent = event.harmony.label;
    if (event.type === 'transport') {
      const snapshot = event.snapshot;
      clock.textContent = 'bpm' in snapshot
        ? `${Number(snapshot.bpm.toFixed(1))} BPM · ${clockLabels[snapshot.state]}`
        : clockLabels[snapshot.state];
    }
  };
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

const launcherScreen = document.querySelector<HTMLButtonElement>('#launcher-fullscreen')!;
const launcherStatus = document.querySelector<HTMLElement>('#launcher-screen-status')!;
function syncFullscreen(): void {
  const active = Boolean(activeScreen());
  const unavailable = !screenApi();
  const reason = 'Полный экран недоступен. Можно играть в обычном окне.';
  for (const button of [launcherScreen, fullscreen]) {
    if (!button) continue;
    button.hidden = embedded || standalone || (!pages && (button === launcherScreen || (!active && unavailable)));
    button.disabled = pages && unavailable;
    button.title = button.disabled ? reason : '';
    button.textContent = active ? 'Свернуть' : 'На весь экран';
    button.setAttribute('aria-label', button.textContent);
    button.setAttribute('aria-pressed', String(active));
  }
  launcherStatus.hidden = launcherScreen.hidden || !unavailable;
  launcherStatus.textContent = unavailable ? reason : '';
  const info = document.getElementById('fullscreen-info');
  if (info) info.textContent = standalone ? 'Полный экран · PWA' : unavailable ? reason :
    (active ? 'Полный экран включён' : 'Полный экран доступен');
}

let noticeTimer = 0;
function fullscreenError() {
  syncFullscreen();
  if (pages && !entry.hidden) {
    launcherStatus.textContent = 'Браузер отклонил запрос. Можно играть в обычном окне.';
    launcherStatus.hidden = false;
    return;
  }
  const notice = application?.querySelector<HTMLElement>('#fullscreen-notice');
  if (!notice) return;
  notice.hidden = false;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => { notice.hidden = true; }, 3500);
}

async function requestFullscreen(): Promise<void> {
  const api = screenApi();
  if (!api || standalone || embedded) { syncFullscreen(); return; }
  try {
    const notice = application?.querySelector<HTMLElement>('#fullscreen-notice');
    if (notice) notice.hidden = true;
    if (activeScreen()) await api.exit();
    else await api.enter();
    syncFullscreen();
  } catch { fullscreenError(); }
}

function showInstrument(): void {
  root.dataset.playing = '';
  if (!application) {
    application = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
    application.dataset.enter = '';
    document.body.append(application);
    const visual = layoutEditors(application);
    const observeVisual = mountPerformanceVisual(visual, vst3 ? staffAtlas : performanceAtlas);
    const observeCompact = vst3 && !embedded ? mountAtlasControls(application, visual) : undefined;
    instrument = mountInstrument(false, event => {
      observeVisual(event);
      observeCompact?.(event);
    });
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
}

function hideInstrument(): void {
  for (const dialog of application?.querySelectorAll<HTMLDialogElement>('dialog[open]') ?? []) dialog.close();
  if (application && !application.hidden) instrument?.silence();
  if (application) application.hidden = true;
  delete root.dataset.playing;
  entry.hidden = false;
}

function leaveInstrument(): void {
  wantsInstrument = false;
  hideInstrument();
  enter.focus({ preventScroll: true });
  if (activeScreen()) void requestFullscreen();
}

const pages = !live && !vst3;
const needsInstallation = () => !pages && !embedded && appleMobile && !standalone;

function syncMobileLaunch(): void {
  const orientationReady = orientationAllowed();
  const rotateVst = mobileVst && !orientationReady;
  const needsInstall = needsInstallation();
  const canPlay = !needsInstall && orientationReady;
  root.toggleAttribute('data-vst3-rotate', rotateVst);
  enter.hidden = !canPlay;
  installGuide.hidden = !needsInstall || rotateVst;
  rotateGuide.hidden = orientationReady || (needsInstall && !rotateVst);
  if (canPlay && wantsInstrument) {
    showInstrument();
  } else if (!canPlay) {
    const wasPlaying = Boolean(application && !application.hidden);
    hideInstrument();
    if (wasPlaying || rotateVst) rotateGuide.querySelector('h2')!.focus({ preventScroll: true });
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
  launcherScreen.addEventListener('click', requestFullscreen);
  window.addEventListener('pageshow', syncFullscreen);
}
syncFullscreen();

if (!live && !vst3) {
  document.querySelector<HTMLElement>('#pages-welcome')!.hidden = false;
  document.querySelector<HTMLElement>('#live-help')!.hidden = false;
}

enter.textContent = standalone && !live && !vst3 ? 'Играть автономно' : 'Открыть инструмент';
enter.addEventListener('click', () => {
  if (needsInstallation() || !orientationAllowed()) return;
  wantsInstrument = true;
  if (!pages && !activeScreen()) void requestFullscreen();
  showInstrument();
});
for (const name of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(name, syncFullscreen);
for (const name of ['fullscreenerror', 'webkitfullscreenerror']) document.addEventListener(name, fullscreenError);
if (mobile || mobileVst) {
  root.dataset.mobile = '';
  document.querySelector('#mobile-install-address')!.textContent = new URL('./', location.href).href;
  landscape.addEventListener('change', syncMobileLaunch);
  syncMobileLaunch();
} else if (wantsInstrument) showInstrument();
