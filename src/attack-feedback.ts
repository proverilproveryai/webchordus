// A single frame loop for all surfaces. New hits overwrite the same envelope.
const layers = new WeakMap<HTMLElement, HTMLElement>();
const active = new Map<HTMLElement, number>();
let frame = 0;
let motion: MediaQueryList | undefined;

export function prepareFeedback(button: HTMLElement) {
  const layer = layers.get(button) ?? document.createElement('i');
  layer.className = 'attack-feedback';
  layer.setAttribute('aria-hidden', 'true');
  button.append(layer);
  layers.set(button, layer);
  motion ??= matchMedia('(prefers-reduced-motion: reduce)');
}

export function attack(button: HTMLElement, delay = 0) {
  const layer = layers.get(button);
  if (!layer || motion?.matches) return;
  active.set(layer, performance.now() + delay * 1000);
  if (!frame) frame = requestAnimationFrame(draw);
}

function draw(now: number) {
  frame = 0;
  for (const [layer, start] of active) {
    const t = Math.max(0, (now - start) / 120);
    if (t >= 1 || motion?.matches || !layer.isConnected) {
      layer.style.opacity = '0';
      active.delete(layer);
    } else if (start <= performance.now()) {
      const remaining = (1 - t) ** 3;
      layer.style.opacity = String(remaining);
      layer.style.transform = 'scale(' + (1 - .38 * remaining) + ')';
    }
  }
  if (active.size) frame = requestAnimationFrame(draw);
}
