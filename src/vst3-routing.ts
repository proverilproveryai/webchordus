type Route = { uid: number; daw: boolean; hardware: boolean };
type Port = { uid: number; name: string; status: string; syncing?: boolean };
type Sync = { uid: number; clock: boolean; transport: boolean };
export type HardwareSession = { routes?: Route[]; ports?: Port[]; sync?: Sync[] };

const labels: Record<string, string> = {
  error: 'Ошибка отправки', online: 'Подключён', ready: 'Открыт', busy: 'Занят', ambiguous: 'Неоднозначный ID', missing: 'Отключён',
};

function toggle(parent: HTMLElement, text: string) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  label.append(input, text);
  parent.append(label);
  return input;
}

export function mountRouting(panel: HTMLElement, channels: HTMLSelectElement[],
  send: (message: Record<string, unknown>) => boolean, silence: () => void) {
  const section = document.createElement('section');
  section.className = 'hardware-midi';
  section.innerHTML = `<h3>Hardware MIDI · Mac с VST3</h3>
    <output>External / DAW</output>
    <p>Если Bitwig отправляет Clock или транспорт на порт, оставьте соответствующий переключатель выключенным.</p>
    <div></div><button type="button">All Notes Off · все каналы</button>`;
  panel.append(section);
  const transport = section.querySelector('output')!;
  const list = section.querySelector('div')!;
  const panic = document.createElement('button');
  panic.type = 'button';
  panic.textContent = 'Panic';
  panic.onclick = () => silence();
  panel.closest('dialog')!.querySelector('form')!.before(panic);
  // WKWebView has no JavaScript confirmation delegate in this editor.
  const prompt = document.createElement('div');
  prompt.className = 'hardware-confirm';
  prompt.hidden = true;
  prompt.innerHTML = '<p></p><button type="button">Отмена</button><button type="button">Подтвердить</button>';
  const [cancel, accept] = prompt.querySelectorAll('button');
  const dismiss = () => { prompt.hidden = true; accept.onclick = null; };
  cancel.onclick = dismiss;
  panel.closest('dialog')!.addEventListener('close', dismiss);
  function confirmAction(after: HTMLElement, message: string, action: () => void) {
    prompt.querySelector('p')!.textContent = message;
    after.after(prompt);
    prompt.hidden = false;
    accept.onclick = () => { dismiss(); action(); };
    cancel.focus();
    prompt.scrollIntoView({ block: 'nearest' });
  }
  const reset = section.querySelector('button')!;
  reset.onclick = () => confirmAction(reset,
    'Отпустить ноты на всех каналах открытых портов Mac, включая другие инструменты?', () => {
      silence();
      send({ type: 'allNotesOff' });
    });

  const rows = channels.map((channel, part) => {
    const row = channel.closest('.signal-route')!;
    const title = ['Аккорды', 'Арфа / Arp / Euclidean', 'Padboard'][part];
    row.querySelector('h3')!.textContent = title;
    const field = channel.closest('fieldset')!;
    const daw = toggle(field, 'DAW');
    const hardware = toggle(field, 'Hardware');
    const port = document.createElement('select');
    port.setAttribute('aria-label', 'Выход Mac · ' + title);
    field.append(port);
    const change = () => {
      silence();
      send({ type: 'route', part, uid: Number(port.value), flags: Number(daw.disabled ? daw.defaultChecked : daw.checked) + 2 * Number(hardware.checked) });
    };
    daw.onchange = hardware.onchange = change;
    port.onchange = () => {
      if (!Number(port.value)) hardware.checked = false;
      hardware.disabled = !Number(port.value);
      change();
    };
    return { daw, hardware, port };
  });

  let signature = '';
  return {
    clock(valid: boolean, playing: boolean, bpm: number) {
      transport.textContent = 'External / DAW · ' + (valid
        ? (playing ? 'Play' : 'Stop') + ' · ' + Number(bpm.toFixed(2)) + ' BPM' : 'Нет транспорта');
    },
    update(session: HardwareSession, mode: number) {
      const { routes = [], ports = [], sync = [] } = session;
      const next = JSON.stringify([routes, ports, sync, mode]);
      if (signature === next) return;
      signature = next;
      dismiss();
      const all = new Map(ports.map(p => [p.uid, p]));
      for (const { uid } of [...routes, ...sync]) {
        if (uid && !all.has(uid)) all.set(uid, { uid, name: 'Порт', status: 'missing' });
      }
      list.replaceChildren();
      if (!all.size) list.textContent = 'Нет доступных выходов Mac';
      for (const row of rows) row.port.replaceChildren(new Option('Выход Mac…', '0'));
      for (const { uid, name, status, syncing } of all.values()) {
        const text = name + ' · ' + uid + ' · ' + labels[status];
        for (const row of rows) {
          const option = new Option(text, String(uid));
          option.disabled = status === 'ambiguous' || status === 'missing';
          row.port.add(option);
        }
        const field = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.textContent = text + (syncing ? ' · Sync OUT' : '');
        field.append(legend);
        const clock = toggle(field, 'Send Clock');
        const transport = toggle(field, 'Send Transport');
        const saved = sync.find(s => s.uid === uid);
        clock.checked = Boolean(saved?.clock);
        transport.checked = Boolean(saved?.transport);
        field.disabled = !saved && (sync.length >= 16 || status === 'ambiguous' || status === 'missing');
        const commit = () => {
          silence();
          send({ type: 'sync', uid, flags: Number(clock.checked) + 2 * Number(transport.checked) });
        };
        for (const input of [clock, transport]) input.onchange = () => {
          dismiss();
          if (!input.checked) return commit();
          input.checked = false;
          confirmAction(field, 'В Bitwig выключена отправка на ' + name + ' · ' + uid + '?', () => {
            input.checked = true;
            commit();
          });
        };
        list.append(field);
      }
      rows.forEach(({ daw, hardware, port }, part) => {
        const route = routes[part];
        daw.defaultChecked = route?.daw ?? true;
        daw.checked = mode !== 2 && daw.defaultChecked;
        daw.disabled = mode === 2;
        port.value = String(route?.uid ?? 0);
        hardware.checked = Boolean(route?.hardware);
        hardware.disabled = !route?.uid;
      });
    },
  };
}
