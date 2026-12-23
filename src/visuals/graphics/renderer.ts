import { createDrawing, palette, type Primitive } from './drawing.ts';
import { fragment, vertex } from './shaders.ts';
import { positionAt, timeNow, type GraphicsState } from './state.ts';
import type { Scene } from './scenes/types.ts';

const triangle = [0, 1, 2, 1, 3, 2];
const channels = palette.flatMap(color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255));

function buildShader(gl: WebGLRenderingContext, kind: number, source: string): WebGLShader {
  const shader = gl.createShader(kind);
  if (!shader) throw new Error('Shader allocation failed');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(message || 'Shader compilation failed');
  }
  return shader;
}

function webglPainter(gl: WebGLRenderingContext) {
  const program = gl.createProgram();
  if (!program) throw new Error('Program allocation failed');
  const shaders: WebGLShader[] = [];
  let buffer: WebGLBuffer | null = null;
  try {
    shaders.push(buildShader(gl, gl.VERTEX_SHADER, vertex));
    shaders.push(buildShader(gl, gl.FRAGMENT_SHADER, fragment));
    for (const shader of shaders) gl.attachShader(program, shader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'Shader link failed');
    }
    buffer = gl.createBuffer();
    if (!buffer) throw new Error('Buffer allocation failed');
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    for (const shader of shaders) gl.deleteShader(shader);
  }

  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.uniform3fv(gl.getUniformLocation(program, 'uInk[0]'), channels);
  const size = gl.getUniformLocation(program, 'uSize');

  const stride = 7 * Float32Array.BYTES_PER_ELEMENT;
  for (const [name, count, offset] of [['aPoint', 2, 0], ['aLocal', 2, 2], ['aStyle', 3, 4]] as const) {
    const location = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, count, gl.FLOAT, false, stride, offset * Float32Array.BYTES_PER_ELEMENT);
  }
  let vertices = new Float32Array(0);
  return (width: number, height: number, scene: Scene, primitives: Primitive[]): void => {
    const needed = primitives.length * 6 * 7;
    if (vertices.length < needed) vertices = new Float32Array(Math.max(needed, vertices.length * 2));
    let offset = 0;
    for (const { corners, ink, shape, fill } of primitives) {
      for (const id of triangle) {
        const [x, y] = corners[id];
        vertices[offset++] = x;
        vertices[offset++] = y;
        vertices[offset++] = id % 2 ? 1 : -1;
        vertices[offset++] = id >= 2 ? 1 : -1;
        vertices[offset++] = ink;
        vertices[offset++] = shape;
        vertices[offset++] = fill;
      }
    }
    gl.viewport(0, 0, width, height);
    gl.uniform2f(size, width, height);
    const base = scene.background * 3;
    gl.clearColor(channels[base], channels[base + 1], channels[base + 2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bufferData(gl.ARRAY_BUFFER, vertices.subarray(0, needed), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, needed / 7);
  };
}

function canvasPainter(ctx: CanvasRenderingContext2D, smooth: boolean) {
  const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const patterns = new Map<number, CanvasPattern | string>();
  function paint(ink: number, fill: number) {
    const level = Math.round(fill * 16);
    if (level >= 16) return palette[ink];
    const key = ink * 16 + level;
    const cached = patterns.get(key);
    if (cached) return cached;
    const tile = document.createElement('canvas');
    tile.width = tile.height = 8;
    const brush = tile.getContext('2d')!;
    brush.fillStyle = palette[ink];
    for (let i = 0; i < 16; i++) {
      if (bayer[i] < level) brush.fillRect(i % 4 * 2, Math.floor(i / 4) * 2, 2, 2);
    }
    const pattern = ctx.createPattern(tile, 'repeat') ?? palette[ink];
    patterns.set(key, pattern);
    return pattern;
  }

  return (width: number, height: number, scene: Scene, primitives: Primitive[]): void => {
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette[scene.background];
    ctx.fillRect(0, 0, width, height);
    for (const { corners: [a, b, c, e], ink, fill, shape } of primitives) {
      ctx.globalAlpha = smooth ? fill : 1;
      ctx.fillStyle = smooth ? palette[ink] : paint(ink, fill);
      ctx.beginPath();
      if (shape) {
        const r = (e[0] - a[0]) / 2;
        const x = a[0] + r;
        const y = a[1] + r;
        ctx.arc(x, y, r, 0, 2 * Math.PI);
        if (shape === 2) {
          ctx.moveTo(x + r * 0.906, y);
          ctx.arc(x, y, r * 0.906, 0, 2 * Math.PI);
        }
      } else {
        ctx.moveTo(...a);
        for (const point of [b, e, c]) ctx.lineTo(...point);
        ctx.closePath();
      }
      ctx.fill('evenodd');
    }
  };
}

export function mountRenderer(host: HTMLElement, scene: Scene, read: () => GraphicsState) {
  const surface = document.createElement('canvas');
  const backup = document.createElement('canvas');
  surface.setAttribute('aria-hidden', 'true');
  backup.setAttribute('aria-hidden', 'true');
  host.append(surface, backup);
  const context = backup.getContext('2d', { alpha: false });
  const smooth = scene.smooth === true;
  const fallback = context && canvasPainter(context, smooth);
  const gl = smooth ? null : surface.getContext('webgl', { alpha: false, antialias: false, depth: false });
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const primitives: Primitive[] = [];
  const drawing = createDrawing(primitive => primitives.push(primitive));
  let paintGl: ReturnType<typeof webglPainter> | undefined;
  let frame: number | undefined;
  let lastFrame = -Infinity;
  let dirty = true;
  let paused = false;
  let restBeat = 0;
  let previousState: GraphicsState['clock']['snapshot']['state'];

  function selectSurface(): void {
    surface.hidden = !paintGl;
    backup.hidden = Boolean(paintGl) || !fallback;
    host.dataset.renderer = paintGl ? 'webgl' : fallback ? 'canvas2d' : 'status';
  }

  function build(): void {
    if (gl) {
      try { paintGl = webglPainter(gl); }
      catch { paintGl = undefined; }
    }
    selectSurface();
    invalidate();
  }

  function render(time: number): void {
    frame = undefined;
    if (document.hidden) return;
    const state = read();
    const now = timeNow();
    const motion = !paused && !reduced.matches;
    const animating = motion && (state.clock.snapshot.state === 'playing'
      || (state.attack && now - state.attack.at < 310));
    const rect = host.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    if ((dirty || animating) && time - lastFrame >= 1000 / 30 - 1) {
      const scale = smooth ? Math.min(window.devicePixelRatio || 1, 2) : Math.min(0.75, 1200 / rect.width, 760 / rect.height);
      const width = Math.max(1, Math.round(rect.width * scale));
      const height = Math.max(1, Math.round(rect.height * scale));
      const canvas = paintGl ? surface : backup;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      primitives.length = 0;
      const clockState = state.clock.snapshot.state;
      if (motion || clockState !== previousState) {
        restBeat = positionAt(state.clock, now);
      }
      previousState = clockState;
      const drawingWidth = smooth ? rect.width : width;
      const drawingHeight = smooth ? rect.height : height;
      if (smooth) context?.setTransform(width / drawingWidth, 0, 0, height / drawingHeight, 0, 0);
      scene.draw(drawing, { width: drawingWidth, height: drawingHeight, beat: restBeat, motion, now, state });
      (paintGl ?? fallback)?.(drawingWidth, drawingHeight, scene, primitives);
      host.toggleAttribute('data-painted', true);
      dirty = false;
      lastFrame = time;
    }
    if (dirty || animating) frame = requestAnimationFrame(render);
  }

  function invalidate(): void {
    dirty = true;
    if (frame === undefined && !document.hidden) frame = requestAnimationFrame(render);
  }

  surface.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    paintGl = undefined;
    host.removeAttribute('data-painted');
    selectSurface();
    invalidate();
  });
  surface.addEventListener('webglcontextrestored', build);
  reduced.addEventListener('change', invalidate);
  document.addEventListener('visibilitychange', invalidate);
  new ResizeObserver(invalidate).observe(host);
  build();
  return {
    invalidate,
    pause(value: boolean) {
      paused = value;
      invalidate();
    },
  };
}
