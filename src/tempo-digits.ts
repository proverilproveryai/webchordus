// Leave the native button text in place for editing, Tap Tempo and accessibility.
// Its line box is not a reliable measure of the ink on iPadOS.
export function mountTempoDigits(button: HTMLButtonElement) {
  const canvas = document.createElement('canvas');
  canvas.className = 'tempo-digits';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = canvas.height = 184;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  button.after(canvas);
  const paint = () => {
    const value = button.dataset.bpm ?? '120';
    const center = canvas.width / 2;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '700 48px "Golos Text Variable", sans-serif';
    const m = ctx.measureText(value);
    const width = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
    const scale = Math.min(1, 128 / width);
    ctx.save();
    ctx.translate(center, center);
    ctx.scale(scale, scale);
    ctx.fillText(value, (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2,
      (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
    ctx.restore();
  };
  new MutationObserver(paint).observe(button, { attributes: true, attributeFilter: ['data-bpm'] });
  paint();
  void document.fonts.ready.then(paint);
}
