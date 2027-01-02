import type { Synth } from './audio.ts';
import { createPatch, voiceShape } from './synth-patch.ts';
import type { WebPads } from './web-pads.ts';

type Model = 'classic' | 'vintage-poly';

// Session-only bench on the actual Padboard, enabled by ?chord-lab.
export function mountChordLab(app: HTMLElement, synth: Synth, pads: WebPads) {
  const patch = createPatch('A');
  const panel = document.createElement('div');
  panel.id = 'chord-lab';
  panel.style.cssText = 'position:absolute;bottom:0;left:0;right:0;height:54px;display:flex;align-items:center;gap:12px;padding:4px 12px;overflow-x:auto;white-space:nowrap;background:#f5f1e8;color:black;font-size:13px';
  panel.innerHTML = `
    <label><input id="lab-local" type="checkbox"> Local</label>
    <label><input id="lab-midi" type="checkbox"> MIDI</label>
    <select aria-label="Модель Chord"><option value="classic">Classic</option><option value="vintage-poly">Vintage Poly</option></select>
    <output role="status"></output>`;
  app.append(panel);
  const local = panel.querySelector<HTMLInputElement>('#lab-local')!;
  const midi = panel.querySelector<HTMLInputElement>('#lab-midi')!;
  const out = app.querySelector<HTMLInputElement>('#padboard-out')!;
  const select = panel.querySelector('select')!;
  const status = panel.querySelector('output')!;
  let route: Awaited<ReturnType<Synth['prepareChord']>> | undefined;
  let active = false, generation = 0, level = .45, bend = 0;
  const sliders = (['volume','attack','release'] as const).map(key => {
    const label = document.createElement('label');
    label.innerHTML = key + ' <input type="range" min="1" style="width:82px;touch-action:none"> <span></span>';
    panel.insertBefore(label, status);
    const input = label.querySelector('input')!;
    input.id = 'lab-' + key;
    input.max = key === 'volume' ? '100' : key === 'attack' ? '500' : '2000';
    if (key === 'volume') input.min = '0';
    const value = label.querySelector('span')!;
    const show = () => { value.textContent = input.value + (key === 'volume' ? '%' : 'ms'); };
    input.oninput = () => {
      if (key === 'volume') {
        level = Number(input.value)/100;
        route?.volume(level);
      } else patch.envelopes[select.value as Model][key] = Number(input.value);
      show();
    };
    return () => {
      input.value = String(key === 'volume' ? level*100 : patch.envelopes[select.value as Model][key]);
      show();
    };
  });

  function close() {
    generation++;
    route?.close();
    route = undefined;
    status.textContent = local.disabled ? 'Нет Web Audio' : '';
  }
  async function apply() {
    for (const refresh of sliders) refresh();
    if (!active || !local.checked) return close();
    const token = ++generation;
    const model = select.value as Model;
    status.textContent = '…';
    try {
      if (!route || model !== patch.model) {
        const next = await synth.prepareChord(model);
        if (token !== generation) return next.close();
        route?.close();
        route = next;
        patch.model = model;
        next.bank.setPerformance('bend', bend);
        next.volume(level);
      }
      status.textContent = 'Ready';
    } catch (error) {
      if (token !== generation) return;
      local.checked = !!route;
      select.value = patch.model;
      for (const refresh of sliders) refresh();
      status.textContent = 'Ошибка аудио';
      status.title = String(error);
    }
  }
  function view() {
    const visible = app.hasAttribute('data-padboard') && !app.hasAttribute('data-padboard-drum');
    panel.hidden = !visible;
    app.style.paddingBottom = visible ? '54px' : '';
    if (active === visible) return;
    active = visible;
    bend = 0;
    void apply();
  }
  local.disabled = typeof AudioContext !== 'function';
  if (local.disabled) local.title = 'AudioContext недоступен';
  local.onchange = select.onchange = apply;
  midi.checked = out.checked;
  midi.onchange = () => { if (out.checked !== midi.checked) out.click(); };
  out.addEventListener('change', () => { midi.checked = out.checked; });
  for (const button of app.querySelectorAll('#instrument-pads-view,#instrument-score-view,[data-pad-mode]')) {
    button.addEventListener('click', view);
  }
  pads.chordOutput = (pad, pitches, velocity, period) => {
    if (!route || route.context.state !== 'running') return false;
    const { bank, context } = route;
    const now = context.currentTime;
    const shape = velocity ? voiceShape(patch) : undefined;
    for (const note of pitches) {
      const voice = 'pads:' + pad + ':' + note;
      if (!shape) {
        bank.releaseHeld(voice, now);
        continue;
      }
      const event = { type: 'noteOn', window: 'upper', voice, note, velocity, timbre: 'chord' } as const;
      if (period) bank.repeat(event, now, period, shape);
      else bank.attack(event, now, 0, shape);
    }
    return true;
  };
  view();
  return {
    get sounding() { return active && !!route; },
    get active() { return active; },
    bend(value: number) {
      bend = value;
      route?.bank.setPerformance('bend', value);
    },
    silence() {
      if (route) route.bank.silence(route.context.currentTime);
    },
    interrupt() {
      close();
      local.checked = false;
      status.textContent = 'Включите Local';
    },
  };
}

