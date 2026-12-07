import './surface.css';
import './visuals/font.ts';
import { mountInstrument } from './instrument-ui.ts';
import { isLivePage } from './live-network.ts';
import { mountLiveLinkForm } from './live-link-ui.ts';
import { mountPerformanceVisual } from './visuals/performance-visual.ts';
import { performanceAtlas } from './visuals/graphics/scenes/performance-atlas.ts';

const live = isLivePage();
const standalone = matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const mobile = appleMobile || /Android/.test(navigator.userAgent);
const landscape = matchMedia('(orientation: landscape)');
const installGuide = document.querySelector<HTMLElement>('#mobile-install')!;
const rotateGuide = document.querySelector<HTMLElement>('#mobile-rotate')!;
const entry = document.querySelector<HTMLElement>('#entry')!;
const enter = document.querySelector<HTMLButtonElement>('#enter-fullscreen')!;
const template = document.querySelector<HTMLTemplateElement>('#instrument-template')!;
const root = document.documentElement;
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
  const visualTab = tabs.querySelector('#tab-chords')!;
  visualTab.id = 'tab-visual';
  visualTab.textContent = 'Визуализация';
  visualTab.setAttribute('aria-controls', 'panel-visual');

  const pane = document.createElement('div');
  pane.className = 'editor-pane';
  const channel = document.createElement('div');
  channel.id = 'editor-channel';
  channel.hidden = true;
  channel.setAttribute('role', 'group');
  channel.setAttribute('aria-label', 'Редактируемый канал');
  const panels = document.createElement('div');
  panels.className = 'editor-content';
  const visual = document.createElement('section');
  visual.id = 'panel-visual';
  visual.setAttribute('role', 'tabpanel');
  visual.setAttribute('aria-labelledby', visualTab.id);
  panels.append(visual, ...instrument.querySelectorAll('#panel-routing, #panel-synths, #panel-effects'));
  pane.append(channel, panels);
  chords.before(heading, tabs);
  chords.after(pane);
  instrument.querySelector('#fx-channel')!.closest('label')!.remove();
  return visual;
}

function syncFullscreen(): void {
  if (fullscreen) fullscreen.hidden = standalone || !document.fullscreenEnabled || Boolean(document.fullscreenElement);
}

function requestFullscreen(): void {
  if (!standalone && document.fullscreenEnabled && !document.fullscreenElement) {
    void root.requestFullscreen().catch(syncFullscreen);
  }
}

function showInstrument(): void {
  root.dataset.playing = '';
  if (!application) {
    application = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
    application.dataset.enter = '';
    document.body.append(application);
    const visual = layoutEditors(application);
    instrument = mountInstrument(false, mountPerformanceVisual(visual, performanceAtlas));
    application.querySelector('#back-to-launcher')!.addEventListener('click', leaveInstrument);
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
  if (application && !application.hidden) instrument?.silence();
  if (application) application.hidden = true;
  delete root.dataset.playing;
  entry.hidden = false;
}

function leaveInstrument(): void {
  wantsInstrument = false;
  hideInstrument();
  enter.focus({ preventScroll: true });
  if (document.fullscreenElement) void document.exitFullscreen().catch(syncFullscreen);
}

function syncMobileLaunch(): void {
  const needsInstall = appleMobile && !standalone;
  const canPlay = !needsInstall && landscape.matches;
  enter.hidden = !canPlay;
  installGuide.hidden = !needsInstall;
  rotateGuide.hidden = needsInstall || canPlay;
  if (canPlay && wantsInstrument) {
    showInstrument();
  } else if (!canPlay) {
    const wasPlaying = Boolean(application && !application.hidden);
    hideInstrument();
    if (wasPlaying) rotateGuide.querySelector('h2')!.focus({ preventScroll: true });
  }
}

if (!live) {
  document.querySelector<HTMLElement>('#pages-welcome')!.hidden = false;
  document.querySelector<HTMLElement>('#download-live')!.hidden = false;
  document.querySelector<HTMLElement>('#live-help')!.hidden = false;
  mountLiveLinkForm(document.querySelector<HTMLElement>('#alternate-live-link')!);
}

enter.textContent = standalone && !live ? 'Играть автономно' : 'Открыть инструмент';
enter.addEventListener('click', () => {
  if ((appleMobile && !standalone) || (mobile && !landscape.matches)) return;
  wantsInstrument = true;
  requestFullscreen();
  showInstrument();
});
document.addEventListener('fullscreenchange', syncFullscreen);
if (mobile) {
  root.dataset.mobile = '';
  document.querySelector('#mobile-install-address')!.textContent = new URL('./', location.href).href;
  landscape.addEventListener('change', syncMobileLaunch);
  syncMobileLaunch();
} else if (wantsInstrument) showInstrument();
