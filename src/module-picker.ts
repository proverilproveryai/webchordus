import type { ModuleKind, PlayingWindow } from './instrument.ts';

export function setupModulePicker(
  host: HTMLElement, slot: PlayingWindow, onSelect: (kind: ModuleKind) => void,
): { showCurrent: (kind: ModuleKind) => void; close: () => void } {
  const picker = host.querySelector<HTMLElement>('.module-picker')!;
  const toggle = picker.querySelector<HTMLButtonElement>('.module-choice')!;
  const options = picker.querySelector<HTMLElement>('.module-options')!;
  options.id = slot + '-module-options';
  const menu = setupChoiceMenu(toggle, options, 'Модуль — ' + host.getAttribute('aria-label'),
    choice => onSelect(choice.dataset.kind as ModuleKind));
  return {
    close: menu.close,
    showCurrent(kind) {
      menu.showCurrent(options.querySelector<HTMLButtonElement>(`[data-kind="${kind}"]`)!);
    },
  };
}

export function setupChoiceMenu(
  toggle: HTMLButtonElement, options: HTMLElement, label: string,
  onSelect: (choice: HTMLButtonElement) => void,
): { showCurrent: (choice: HTMLButtonElement) => void; close: () => void } {
  const choices = [...options.querySelectorAll<HTMLButtonElement>('button')];
  const viewport = window.visualViewport;
  const compact = matchMedia('(max-width: 620px), (max-height: 580px)');
  toggle.setAttribute('aria-controls', options.id);
  toggle.setAttribute('aria-expanded', 'false');
  options.setAttribute('role', 'group');
  options.setAttribute('aria-label', label);
  document.getElementById('module-menu-layer')!.append(options);

  function position(): void {
    if (options.hidden) return;
    const rect = toggle.getBoundingClientRect();
    const margin = 8;
    const left = (viewport?.offsetLeft ?? 0) + margin;
    const top = (viewport?.offsetTop ?? 0) + margin;
    const right = left + (viewport?.width ?? window.innerWidth) - margin * 2;
    const bottom = top + (viewport?.height ?? window.innerHeight) - margin * 2;
    const width = Math.min(compact.matches ? 360 : Math.max(rect.width, 178), Math.max(0, right - left));
    options.style.width = width + 'px';
    options.style.left = (compact.matches ? left + (right - left - width) / 2
      : Math.max(left, Math.min(rect.left, right - width))) + 'px';
    const below = Math.max(0, bottom - Math.max(top, rect.bottom) - 4);
    const above = Math.max(0, Math.min(rect.top, bottom) - top - 4);
    const fullHeight = options.scrollHeight + 2;
    const useAbove = compact.matches ? above >= Math.min(fullHeight, below) : fullHeight > below && above > below;
    const height = Math.min(fullHeight, useAbove ? above : below);
    options.style.maxHeight = height + 'px';
    options.style.top = (useAbove ? Math.min(rect.top, bottom) - height - 4 : Math.max(top, rect.bottom + 4)) + 'px';
  }

  function close(restore = false): void {
    if (options.hidden) return;
    options.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (restore) toggle.focus({ preventScroll: true });
  }

  function open(focus: boolean): void {
    options.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    position();
    if (focus) (choices.find(choice => choice.getAttribute('aria-pressed') === 'true') ?? choices[0]).focus();
  }

  toggle.addEventListener('click', event => {
    if (options.hidden) open(event.detail === 0);
    else close(true);
  });
  for (const choice of choices) {
    if (!choice.hasAttribute('aria-label')) choice.setAttribute('aria-label', choice.textContent?.trim() ?? '');
    choice.addEventListener('click', () => {
      close(true);
      onSelect(choice);
    });
  }

  function navigate(event: KeyboardEvent): void {
    if (event.key === 'Escape' && !options.hidden) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    const endpoint = event.key === 'Home' ? choices[0] : event.key === 'End' ? choices.at(-1) : undefined;
    if (!direction && !endpoint) return;
    event.preventDefault();
    if (options.hidden) {
      open(true);
      endpoint?.focus();
      return;
    }
    const current = choices.indexOf(document.activeElement as HTMLButtonElement);
    const index = (Math.max(0, current) + direction + choices.length) % choices.length;
    (endpoint ?? choices[index]).focus();
  }

  const contains = (node: Node) => toggle.contains(node) || options.contains(node);
  for (const element of [toggle, options]) {
    element.addEventListener('keydown', navigate);
    element.addEventListener('focusout', event => {
      if (event.relatedTarget instanceof Node && !contains(event.relatedTarget)) close();
    });
  }
  document.addEventListener('pointerdown', event => {
    if (event.target instanceof Node && !contains(event.target)) close();
  });
  document.addEventListener('scroll', position, true);
  window.addEventListener('resize', position);
  viewport?.addEventListener('resize', position);
  viewport?.addEventListener('scroll', position);

  return {
    close,
    showCurrent(current) {
      for (const choice of choices) {
        choice.setAttribute('aria-pressed', String(choice === current));
      }
      const currentLabel = document.createElement('span');
      currentLabel.textContent = current.textContent;
      toggle.replaceChildren(currentLabel);
      toggle.setAttribute('aria-label', label + ', ' + current.textContent);
    },
  };
}
