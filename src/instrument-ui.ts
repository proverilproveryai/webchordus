import { MODES, SharedHarmony, nameOfPitch, type NoteEvent, type ScaleMode } from './instrument.ts';
import { Synth } from './audio.ts';
import { mountSoundSettings } from './sound-settings.ts';
import { setupMidiPanel } from './midi-panel.ts';
import { isLivePage } from './live-network.ts';
import type { LiveSessionChanged } from './live-session.ts';
import { mountPlayingWindow } from './performance-ui.ts';
import { Arpeggiator } from './arpeggiator.ts';
import { EuclideanPulse } from './euclidean-pulse.ts';
import { InternalTransport, type TransportSnapshot } from './transport.ts';
import { mountPitchBend } from './pitch-bend.ts';
import type { PerformanceEvent } from './performance-events.ts';

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export function mountInstrument(suspendOnBlur: boolean, observer?: (event: PerformanceEvent) => void): {
  silence: () => void;
  openDefaultSection: () => void;
} {
  const audioButton = element<HTMLButtonElement>('audio');
  const application = audioButton.closest<HTMLElement>('.instrument')!;
  const live = isLivePage();
  const liveStart = element('live-start');
  const liveCard = element('live-session-card');
  const liveWarning = element('live-warning');
  if (live) {
    application.dataset.awaitingLive = '';
    liveStart.hidden = false;
  }
  const sessionChanged: LiveSessionChanged = (state, label) => {
    if ('awaitingLive' in application.dataset) {
      if (state === 'connected') {
        delete application.dataset.awaitingLive;
        element('live-start-guide').hidden = true;
        const settings = element('live-session-settings');
        settings.append(liveCard);
        settings.hidden = false;
        liveStart.hidden = true;
        openDefaultSection();
      }
      return;
    }
    liveWarning.hidden = state === 'connected';
    liveWarning.textContent = label;
  };
  const harmony = new SharedHarmony();
  const synth = new Synth();
  let releaseEffectHolds = () => {};
  const { midi, transport } = setupMidiPanel(silence, runArps, sessionChanged);
  if (transport instanceof InternalTransport) application.dataset.clock = 'internal';
  const sequenceOutput = {
    scheduleAudio: synth.scheduleNote.bind(synth),
    playMidi: (event: NoteEvent) => {
      midi.play([event]);
      if (observer) publish({ type: 'notes', at: performance.now(), notes: [event] });
    },
  };
  const arp = new Arpeggiator('lower', sequenceOutput,
    observer && (step => publish({ type: 'arp', ...step })));
  const pulse = new EuclideanPulse('lower', sequenceOutput);
  pulse.setHarmony(harmony.current.chord);
  const windows = {
    upper: mountPlayingWindow(element('upper-window'), 'upper', 'chord', harmony, play, refreshHarmony,
      undefined, undefined, runArps, () => synth.silenceWindow('upper')),
    lower: mountPlayingWindow(element('lower-window'), 'lower', 'harp', harmony, play, refreshHarmony,
      arp, pulse, runArps, () => synth.silenceWindow('lower')),
  };
  const resetBends = ([['upper', 'Верхнее окно'], ['lower', 'Нижнее окно']] as const).map(([window, label]) => {
    const host = element(window + '-window').querySelector<HTMLElement>('.bend-wheel')!;
    return mountPitchBend(host, 'Pitch Bend, ' + label, value => synth.setBend(window, value));
  });
  const { upper, lower } = windows;
  let arpTimer: number | undefined;
  let lastTransport: Extract<PerformanceEvent, { type: 'transport' }> | undefined;

  function publish(event: PerformanceEvent): void {
    if (observer) queueMicrotask(() => observer(event));
  }

  function publishTransport(at: number, snapshot: TransportSnapshot): void {
    const arpArmed = arp.armed && arp.hasNotes && snapshot.state === 'playing';
    const previous = lastTransport?.snapshot;
    if (lastTransport && previous?.state === snapshot.state && lastTransport.arpArmed === arpArmed) {
      if (!('bpm' in snapshot)) return;
      if (previous && 'bpm' in previous && previous.bpm === snapshot.bpm
          && previous.revision === snapshot.revision && at - lastTransport.at < 250) return;
    }
    lastTransport = { type: 'transport', at, snapshot, arpArmed };
    publish(lastTransport);
  }

  function runArps(now = performance.now()): void {
    window.clearTimeout(arpTimer);
    const snapshot = transport.read(now);
    if ('bpm' in snapshot) synth.effects.setTempo(snapshot.bpm);
    if (application.dataset.transport !== snapshot.state) application.dataset.transport = snapshot.state;
    if (observer) publishTransport(now, snapshot);
    const arpWasArmed = arp.armed;
    const pulseWasArmed = pulse.armed;
    const pulseStep = pulse.currentStep;
    const pattern = pulse.patternRevision;
    const nextDue = Math.min(arp.update(snapshot, now) ?? Infinity, pulse.update(snapshot, now) ?? Infinity);
    if (arp.armed !== arpWasArmed || pulse.armed !== pulseWasArmed || pulse.currentStep !== pulseStep
        || pulse.patternRevision !== pattern) lower.refresh();
    if (snapshot.state === 'playing' && ((arp.armed && arp.hasNotes) || pulse.armed)) {
      const delay = Math.max(1, Math.min(12, nextDue - performance.now()));
      arpTimer = window.setTimeout(() => runArps(), delay);
    }
  }

  function play(events: readonly NoteEvent[], audioDelay?: number): void {
    synth.play(events, audioDelay);
    midi.play(events);
    if (observer && events.length) publish({ type: 'notes', at: performance.now(), notes: events });
  }

  function refreshHarmony(): void {
    pulse.setHarmony(harmony.current.chord);
    upper.refresh();
    lower.refresh();
    if (observer) publish({ type: 'chord', at: performance.now(), harmony: harmony.current });
    runArps();
  }

  const tonic = element<HTMLSelectElement>('scale-tonic');
  const mode = element<HTMLSelectElement>('scale-mode');
  for (let note = 0; note < 12; note++) tonic.add(new Option(nameOfPitch(note), String(note)));
  for (const [id, { label }] of Object.entries(MODES)) mode.add(new Option(label, id));
  for (const control of [tonic, mode]) {
    control.addEventListener('change', () => {
      harmony.setScale(Number(tonic.value), mode.value as ScaleMode);
      refreshHarmony();
    });
  }

  function silence(keepArpsArmed = false): void {
    releaseEffectHolds();
    for (const reset of resetBends) reset();
    upper.silence(keepArpsArmed);
    lower.silence(keepArpsArmed);
    synth.silence();
    midi.silence();
    if (observer) publish({ type: 'silence', at: performance.now() });
    runArps();
  }

  const channel = document.getElementById('editor-channel');
  const sections = [channel ? 'visual' : 'chords', 'routing', 'synths', 'effects'] as const;
  const tabs = sections.map(section => element<HTMLButtonElement>('tab-' + section));
  const panels = sections.map(section => element('panel-' + section));
  let selected = 0;

  function openSection(index: number, focus = false): void {
    if (!channel && selected === 0 && index !== 0) {
      upper.releaseInputs();
      resetBends[0]();
    }
    if (sections[index] !== 'effects') releaseEffectHolds();
    selected = index;
    if (channel) channel.hidden = sections[index] !== 'synths' && sections[index] !== 'effects';
    tabs.forEach((tab, position) => {
      const current = position === index;
      tab.tabIndex = current ? 0 : -1;
      tab.setAttribute('aria-selected', String(current));
      panels[position].hidden = !current;
    });
    if (focus) tabs[index].focus();
  }

  function openDefaultSection(): void {
    openSection(0, true);
  }

  if (live) {
    liveWarning.addEventListener('click', () => {
      openSection(sections.indexOf('routing'), true);
      liveCard.scrollIntoView({ block: 'nearest' });
    });
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => openSection(index));
    tab.addEventListener('keydown', event => {
      const last = tabs.length - 1;
      let next: number;
      switch (event.key) {
        case 'ArrowRight': next = index === last ? 0 : index + 1; break;
        case 'ArrowLeft': next = index === 0 ? last : index - 1; break;
        case 'Home': next = 0; break;
        case 'End': next = last; break;
        default: return;
      }
      event.preventDefault();
      openSection(next, true);
    });
  });

  const suspend = () => silence();
  document.addEventListener('visibilitychange', () => { if (document.hidden) suspend(); });
  window.addEventListener('pagehide', suspend);
  window.addEventListener('blur', () => {
    if (suspendOnBlur) suspend();
    else for (const reset of resetBends) reset();
  });
  window.screen.orientation?.addEventListener('change', suspend);
  window.matchMedia('(orientation: landscape)').addEventListener('change', suspend);

  releaseEffectHolds = mountSoundSettings(synth, () => {
    const now = performance.now();
    arp.refreshPendingAudio(now);
    pulse.refreshPendingAudio(now);
    runArps(now);
  });

  let enablingAudio = false;
  synth.onStateChange = state => {
    if (state !== 'running') silence();
    if (enablingAudio) return;
    audioButton.disabled = state === 'running';
    audioButton.textContent = state === 'running' ? 'Звук включён' : 'Восстановить звук';
  };
  audioButton.addEventListener('click', async () => {
    if (enablingAudio) return;
    enablingAudio = true;
    audioButton.disabled = true;
    audioButton.textContent = 'Запуск звука…';
    try {
      await synth.enable();
      audioButton.disabled = true;
      audioButton.textContent = 'Звук включён';
    } catch {
      audioButton.disabled = false;
      audioButton.textContent = 'Повторить запуск звука';
    } finally {
      enablingAudio = false;
    }
  });

  if (observer) publish({ type: 'chord', at: performance.now(), harmony: harmony.current });
  runArps();
  return { silence, openDefaultSection };
}
