import type { MidiClock } from './clock.ts';

// Keep numeric samples on the MIDI path. Format CSV only on user request.
export function setupClockLog(parent: HTMLElement) {
  const capacity = 4096;
  const rows: unknown[][] = [];
  let count = 0;
  let previous: { at: number; now: number } | undefined;
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'clock-export';
  button.textContent = 'Экспорт Clock CSV';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Копировать CSV';
  const fallback = document.createElement('textarea');
  fallback.hidden = fallback.readOnly = true;
  fallback.setAttribute('aria-label', 'Clock CSV для ручного копирования');
  parent.append(button, copy, fallback);
  function csv() {
    const start = count % capacity;
    const header = 'port,mode,message,event_ms,received_ms,used_ms,interval_ms,arrival_interval_ms,raw_bpm,filtered_bpm,state,phase_error_ms,ticks,long_intervals';
    const data = rows.slice(start).concat(rows.slice(0, start)).map(row => row.map(v =>
      typeof v === 'number' ? Math.round(v * 1000) / 1000 : v).join(','));
    return [header, ...data].join('\n');
  }
  copy.onclick = async () => {
    const text = csv();
    try {
      await navigator.clipboard.writeText(text);
      fallback.hidden = true;
      copy.textContent = 'CSV скопирован';
      setTimeout(() => { copy.textContent = 'Копировать CSV'; }, 2000);
    } catch {
      fallback.value = text;
      fallback.hidden = false;
      fallback.focus();
      fallback.select();
    }
  };
  button.onclick = () => {
    const link = document.createElement('a');
    link.download = 'webchordus-clock.csv';
    link.href = URL.createObjectURL(new Blob([csv()], { type: 'text/csv' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  };
  return (port: string, external: boolean, message: number | string, stamp: number | undefined,
    now: number, at: number, clock: MidiClock) => {
    const tick = message === 0xf8;
    const dt = tick && previous ? at - previous.at : null;
    const arrival = tick && previous ? now - previous.now : null;
    if (tick) previous = { at, now };
    if (typeof message === 'string') previous = undefined;
    const s = clock.snapshot(now);
    rows[count++ % capacity] = ['"' + port.replaceAll('"', '""') + '"', external ? 'external' : 'internal',
      typeof message === 'number' ? message.toString(16).toUpperCase() : message,
      Number.isFinite(stamp) ? stamp : null, now, at, dt, arrival, dt && dt > 0 ? 2500 / dt : null,
      s.bpm, s.status, tick ? s.phaseError : null, s.receivedTicks, s.longGaps];
  };
}
