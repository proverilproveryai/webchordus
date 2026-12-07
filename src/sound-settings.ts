import { DEFAULT_OUTPUT_LEVEL, DEFAULT_WINDOW_VOLUME, type Synth } from './audio.ts';
import { FX_DEFAULTS, INSERT_SLOTS, type InsertSlot } from './effects.ts';
import { INSERT_DEFAULTS, INSERT_EFFECTS, type InsertEffect, type InsertSettings } from './insert-effects.ts';
import { mountFilterEditor } from './filter-ui.ts';
import { PLAYING_WINDOWS } from './instrument.ts';
import { createKnob, renderKnobs } from './module-knobs.ts';
import { RECLOCK_DEFAULTS, reclockFrequency } from './reclock.ts';
import { ROOM_DEFAULTS, type ReverbMode } from './reverb.ts';
import { SYNTH_SLOTS, type SynthSlot } from './synth-patch.ts';
import { mountSynthEditor, percent } from './synth-ui.ts';

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function mountSoundSettings(synth: Synth, refreshArpSound: () => void): void {
  for (const window of PLAYING_WINDOWS) {
    const target = element<HTMLSelectElement>(window + '-synth');
    target.value = synth.getRoute(window);
    target.addEventListener('change', () => {
      if (synth.setRoute(window, target.value as SynthSlot) && window === 'lower') refreshArpSound();
    });
    const control = createKnob(
      { label: 'Громкость', reset: Math.round(DEFAULT_WINDOW_VOLUME[window] * 100), min: 0, max: 100, format: percent }, Math.round(synth.getVolume(window) * 100),
      value => synth.setVolume(window, value / 100),
    );
    element(window + '-volume').append(control.element);
  }
  for (const slot of SYNTH_SLOTS) {
    mountSynthEditor(element('synth-' + slot + '-editor'), synth, slot, part => {
      if (part !== 'upper' && synth.getRoute('lower') === slot) refreshArpSound();
    });
    const control = createKnob(
      { label: 'Выход ' + slot, reset: DEFAULT_OUTPUT_LEVEL * 100, min: 0, max: 100, format: percent }, Math.round(synth.getOutputLevel(slot) * 100),
      value => synth.setOutputLevel(slot, value / 100),
    );
    element('synth-output-knobs').append(control.element);
  }
  const setEffectChannel = mountEffects(synth);
  const channel = document.getElementById('editor-channel');
  if (channel) {
    const buttons = SYNTH_SLOTS.map(slot => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = slot;
      button.setAttribute('aria-label', 'Канал ' + slot);
      button.addEventListener('click', () => selectChannel(slot));
      channel.append(button);
      return button;
    });
    function selectChannel(active: SynthSlot): void {
      SYNTH_SLOTS.forEach((slot, index) => {
        const selected = slot === active;
        buttons[index].setAttribute('aria-pressed', String(selected));
        element('synth-' + slot + '-editor').closest('fieldset')!.hidden = !selected;
      });
      setEffectChannel(active);
    }
    selectChannel('A');
  }
}

function mountEffects(synth: Synth): (channel: SynthSlot) => void {
  let slot: SynthSlot = 'A';
  const sections = ['filter', ...INSERT_SLOTS, 'ambience'] as const;
  const tabs = sections.map(section => element<HTMLButtonElement>('tab-fx-' + section));
  const panels = sections.map(section => element('fx-' + section));
  const channel = document.querySelector<HTMLSelectElement>('#fx-channel');
  const syncFilter = mountFilterEditor(element('fx-filter-knobs'), () => synth.effects.settings[slot].filter,
    () => synth.effects.update(slot, 'filter'), () => synth.effects.sampleRate);
  const division = element<HTMLSelectElement>('delay-division');
  division.addEventListener('change', () => {
    synth.effects.settings[slot].delay.division = Number(division.value);
    synth.effects.update(slot, 'delay');
  });

  const cancels = new Map<string, () => void>();
  const choices = new Map<InsertSlot, HTMLSelectElement>();
  const reverbKnobs = element('reverb-knobs');
  const reverbModes = element('reverb-mode').querySelectorAll<HTMLButtonElement>('button');
  let displayedSampleRate = synth.effects.sampleRate;

  function updateReverbStatus(): void {
    const status = synth.effects.reverbStatus(slot);
    const message = element('reverb-status');
    message.hidden = status === 'ready';
    message.textContent = status === 'loading' ? 'Загрузка Reclock…'
      : status === 'error' ? 'Reclock недоступен. Переключитесь на Room и обратно, чтобы повторить.' : '';
  }

  function showReverb(): void {
    displayedSampleRate = synth.effects.sampleRate;
    const current = slot;
    const settings = synth.effects.settings[current].reverb;
    const update = () => synth.effects.update(current, 'reverb');
    const seconds = (value: number) => value.toFixed(1) + ' с';
    for (const button of reverbModes) button.setAttribute('aria-pressed', String(button.dataset.value === settings.mode));
    cancels.get('reverb')?.();
    reverbKnobs.classList.toggle('reclock-knobs', settings.mode === 'reclock');
    const cancel = settings.mode === 'room'
      ? renderKnobs(reverbKnobs, settings.room, [
        { key: 'tail', label: 'Затухание', reset: ROOM_DEFAULTS.tail, min: 0.5, max: 6, step: 0.1, format: seconds },
        { key: 'level', label: 'Уровень', reset: ROOM_DEFAULTS.level, min: 0, max: 100, format: percent },
      ], update)
      : renderKnobs(reverbKnobs, settings.reclock, [
        { key: 'clock', label: 'Clock', reset: RECLOCK_DEFAULTS.clock, min: 0, max: 100,
          format: value => {
            const hz = reclockFrequency(value, synth.effects.sampleRate);
            return hz < 1000 ? Math.round(hz) + ' Гц' : (hz / 1000).toFixed(1) + ' кГц';
          } },
        { key: 'decay', label: 'Decay', reset: RECLOCK_DEFAULTS.decay, min: 0.5, max: 6, step: 0.1, format: seconds },
        { key: 'mix', label: 'Mix', reset: RECLOCK_DEFAULTS.mix, min: 0, max: 100, format: percent },
      ], update);
    cancels.set('reverb', cancel);
    updateReverbStatus();
  }

  for (const button of reverbModes) button.addEventListener('click', () => {
    const reverb = synth.effects.settings[slot].reverb;
    const mode = button.dataset.value as ReverbMode;
    if (reverb.mode === mode) return;
    reverb.mode = mode;
    synth.effects.update(slot, 'reverb');
    showReverb();
  });
  synth.effects.onReverbStatus = changed => {
    if (changed !== slot) return;
    if (displayedSampleRate !== synth.effects.sampleRate) showReverb();
    else updateReverbStatus();
  };

  function updateInsertStatus(section: InsertSlot): void {
    const status = synth.effects.insertStatus(slot, section);
    const message = element('fx-' + section + '-status');
    message.hidden = status === 'ready';
    message.textContent = status === 'loading' ? 'Загрузка Shimmer…'
      : status === 'error' ? 'Не удалось загрузить Shimmer. Перевыберите эффект, чтобы повторить.' : '';
  }

  function syncInsert(section: InsertSlot): void {
    const settings = synth.effects.settings[slot].inserts[section];
    const host = element('fx-' + section + '-knobs');
    choices.get(section)!.value = settings.type;
    cancels.get(section)?.();
    host.hidden = settings.type === 'bypass';
    if (host.hidden) host.replaceChildren();
    else {
      const current = slot;
      cancels.set(section, mountInsertKnobs(host, settings, () => synth.effects.update(current, section)));
    }
    updateInsertStatus(section);
  }

  for (const insert of INSERT_SLOTS) {
    const choice = element<HTMLSelectElement>('fx-' + insert + '-type');
    for (const [type, name] of Object.entries(INSERT_EFFECTS)) choice.add(new Option(name, type));
    choices.set(insert, choice);
    choice.addEventListener('change', () => {
      synth.effects.settings[slot].inserts[insert].type = choice.value as InsertEffect;
      synth.effects.update(slot, insert);
      syncInsert(insert);
    });
  }
  synth.effects.onInsertStatus = (changed, insert) => {
    if (slot === changed) updateInsertStatus(insert);
  };

  function showChannel(): void {
    const settings = synth.effects.settings[slot];
    syncFilter();
    for (const insert of INSERT_SLOTS) syncInsert(insert);
    division.value = String(settings.delay.division);
    cancels.get('delay')?.();
    const current = slot;
    cancels.set('delay', renderKnobs(element('delay-knobs'), settings.delay, [
      { key: 'feedback', label: 'Feedback', reset: FX_DEFAULTS.delay.feedback, min: 0, max: 75, format: percent },
      { key: 'mix', label: 'Mix', reset: FX_DEFAULTS.delay.mix, min: 0, max: 100, format: percent },
    ], () => synth.effects.update(current, 'delay')));
    showReverb();
  }

  function showSection(index: number, focus = false): void {
    tabs.forEach((tab, position) => {
      const active = position === index;
      tab.tabIndex = active ? 0 : -1;
      tab.setAttribute('aria-selected', String(active));
      panels[position].hidden = !active;
    });
    if (focus) tabs[index].focus();
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => showSection(index));
    tab.addEventListener('keydown', event => {
      const last = tabs.length - 1;
      const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
        : event.key === 'ArrowLeft' ? (index + last) % tabs.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? last : undefined;
      if (next === undefined) return;
      event.preventDefault();
      showSection(next, true);
    });
  });

  function selectChannel(next: SynthSlot): void {
    if (next === slot) return;
    slot = next;
    showChannel();
  }

  channel?.addEventListener('change', () => selectChannel(channel.value as SynthSlot));
  showChannel();
  return selectChannel;
}

function mountInsertKnobs(host: HTMLElement, settings: InsertSettings, update: () => void): () => void {
  if (settings.type === 'phaser') {
    const defaults = INSERT_DEFAULTS.phaser;
    return renderKnobs(host, settings.phaser, [
      { key: 'rate', label: 'Rate', reset: defaults.rate, min: 0.05, max: 3, step: 0.01, format: value => value.toFixed(2) + ' Гц' },
      { key: 'depth', label: 'Depth', reset: defaults.depth, min: 0, max: 100, format: percent },
      { key: 'mix', label: 'Mix', reset: defaults.mix, min: 0, max: 100, format: percent },
    ], update);
  }
  if (settings.type === 'chorus') {
    return renderKnobs(host, settings.chorus, [
      { key: 'rate', label: 'Rate', reset: INSERT_DEFAULTS.chorus.rate, min: 0.1, max: 5, step: 0.1, format: value => value.toFixed(1) + ' Гц' },
      { key: 'depth', label: 'Depth', reset: INSERT_DEFAULTS.chorus.depth, min: 0, max: 100, format: percent },
      { key: 'mix', label: 'Mix', reset: INSERT_DEFAULTS.chorus.mix, min: 0, max: 100, format: percent },
    ], update);
  }
  if (settings.type === 'shimmer') {
    return renderKnobs(host, settings.shimmer, [
      { key: 'feedback', label: 'Feedback', reset: INSERT_DEFAULTS.shimmer.feedback, min: 0, max: 100, format: percent },
      { key: 'level', label: 'Уровень', reset: INSERT_DEFAULTS.shimmer.level, min: 0, max: 100, format: percent },
    ], update);
  }
  if (settings.type === 'bypass') return () => {};
  const defaults = INSERT_DEFAULTS[settings.type];
  return renderKnobs(host, settings[settings.type], [
    { key: 'drive', label: 'Drive', reset: defaults.drive, min: 0, max: 100, format: percent },
    { key: 'mix', label: 'Mix', reset: defaults.mix, min: 0, max: 100, format: percent },
  ], update);
}
