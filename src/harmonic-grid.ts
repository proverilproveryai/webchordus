import { OrbitJog } from './orbit-jog.ts';

const blue = '#002FA7', black = '#000000';
const rad = Math.PI / 180;

// radius, width, start and sweep in degrees, ink. Reuse this buffer for every frame.
function phases(a: Float32Array, jog: OrbitJog) {
  const { time } = jog;
  const t = time * Math.PI * 2;
  const slow = Math.sin(t / 13), pulse = Math.sin(t / 7);
  a[2] = 146 + slow * 14 + jog.angle / rad;
  a[3] = 160 + pulse * 17;
  a[7] = 167 - Math.sin(t / 9) * 32 + jog.follower / rad;
  a[8] = 190 + slow * 30;
  a[11] = 72 + 16 * pulse;
  a[12] = 90 + time * 18 + jog.inner / rad;
  a[13] = 223 + Math.sin(t / 11) * 64;
  a[17] = 112 - time * 12 + jog.angle / rad;
  a[18] = 100 + 50 * slow;
  a[22] = 138 + Math.sin(t / 8) * 36;
  a[27] = 142 + Math.sin(t / 6) * 26 + jog.follower / rad;
}
function score() {
  return new Float32Array([
    386,88,146,160,1, 268,102,167,190,0, 147,72,90,223,1,
    90,3,112,100,0, 336,2,138,84,1, 450,2,142,65,0,
  ]);
}

function draw(c: CanvasRenderingContext2D, a: Float32Array) {
  for (let i=0; i<a.length; i+=5) {
    c.beginPath();
    c.arc(0, 0, a[i], a[i+2]*rad, (a[i+2]+a[i+3])*rad);
    c.lineWidth = a[i+1];
    c.strokeStyle = a[i+4] ? blue : black;
    c.stroke();
  }
}

// Etch the fixed guides once at display resolution, independently of moving arcs.
function guides(c: CanvasRenderingContext2D, w: number, h: number, x: number, y: number, scale: number) {
  function line(color: string, width: number, ...points: number[]) {
    c.beginPath();
    c.moveTo(points[0], points[1]);
    for (let i=2; i<points.length; i+=2) c.lineTo(points[i], points[i+1]);
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke();
  }
  function arc(r: number, start: number, end: number, width: number, color: string) {
    c.beginPath();
    c.arc(0,0,r,start*rad,end*rad);
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke();
  }
  c.save();
  c.translate(x,y);
  c.scale(scale,scale);
  arc(33,0,360,66,black);
  arc(76,0,310,1.3,blue);
  arc(100,120,377,1,black);
  arc(201,150,340,1.5,black);
  arc(327,180,261,1,blue);
  arc(112,164,258,1.3,blue);
  arc(190,51,149,2,black);
  arc(456,193,271,1,black);
  for (let i=0; i<17; i++) {
    line(blue,1.2,-183+i*4,32,-175+i*4,24);
  }
  arc(435,110,282,1,black);
  arc(442,182,239,1.3,blue);
  for (let i=0; i<180; i++) {
    c.rotate(2*rad);
    const r = i<70 || i>121 ? 209 : 440;
    const length = i%15===0 ? 23 : i%5===0 ? 13 : 6;
    line(i%5 ? black : blue, i%5 ? 1 : 2, r,0,r+length,0);
  }
  for (let i=0; i<42; i++) {
    c.rotate(.68*rad);
    line(black,1.5,-350,0,-331,0);
  }
  c.restore();

  // A second centre below the trim. Its tracks break away toward the main orbit.
  const unit = Math.min(w/1024,h/768);
  c.save();
  c.translate(w*.065,h+24*unit);
  const lower = unit*(h<500 ? .78 : .92);
  c.scale(lower,lower);
  arc(142,180,360,140,black);
  arc(64,184,343,2,blue);
  arc(53,208,302,1.3,black);
  arc(222,198,339,1.4,blue);
  arc(230,260,345,1,black);
  c.translate(185,-5);
  arc(60,180,360,120,blue);
  c.restore();

  const portrait = h>=w;
  const k = Math.max(.42,unit);
  const rail = portrait ? h*.855 : h*.79;
  const end = x-scale*310;
  const corner = w*.43;
  for (let i=0;i<5;i++) {
    const v = rail + i*4*k;
    line(i===0 ? blue : black, i===0 ? 2*k : k,
      0,v,corner,v,corner+48*k,v-48*k,end,v-48*k);
  }
  // A return track under the links, tangent to the two circular groups.
  const linkY = portrait ? h*.972 : h*.944;
  const bend = w*(portrait ? .38 : .27);
  const join = portrait ? w*.79 : w*.46;
  line(blue,k,w*.16,linkY-18*k,bend-18*k,linkY-18*k,bend,linkY,
    join,linkY,join+60*k,linkY-60*k);
  const top = portrait ? h*.345 : h*.224;
  const edge = w*.5;
  if (!portrait || h>=900) {
    for (let i=0;i<13;i++) {
      const d = i*6*k;
      line(blue,k,edge+d,top,edge+d,top-(i%4===0 ? 21 : 12)*k);
    }
    line(black,k,edge,top,edge+96*k,top,edge+145*k,top-22*k,w,top-22*k);
    line(black,k,edge+78*k,top+5*k,edge+98*k,top+5*k,edge+147*k,top-17*k,w,top-17*k);
  }
  const grid = Math.min(k,w/1150);
  const gridX = w-120*grid, gridY = 12*grid;
  for (let i=0;i<=10;i++) {
    line(blue,k*.75,gridX+i*12*grid,0,gridX+i*12*grid,gridY+72*grid);
    if(i<7) line(blue,k*.75,gridX,gridY+i*12*grid,w,gridY+i*12*grid);
  }
  for (let i=0;i<20;i++) {
    const left = w-(i+1)*5*k;
    line(black,k*1.6,left,h,left+19*k,h-19*k);
  }
}

function satellite(c: CanvasRenderingContext2D, t: number) {
  // Include the full left radius even on very wide screens.
  c.clearRect(-224,-245,544,246);
  c.strokeStyle = '#F5F1E8';
  const sweep = 4.65 + .84*Math.sin(t*.72);
  c.beginPath();
  c.arc(0,0,162,sweep-.55,sweep+.31);
  c.lineWidth = 9;
  c.stroke();
  c.beginPath();
  c.arc(185,-5,83,4.7+.9*Math.cos(t*.98),5.9+.9*Math.cos(t*.98));
  c.lineWidth = 4;
  c.stroke();
  c.strokeStyle = blue;
  c.beginPath();
  c.arc(0,0,218,4.52+.63*Math.sin(t*.44),5.08+.63*Math.sin(t*.44));
  c.lineWidth = 5;
  c.stroke();
}

export function mountGrid(canvas: HTMLCanvasElement) {
  const base = document.querySelector<HTMLCanvasElement>('#orbit-guides')!;
  const leftArt = document.querySelector<HTMLCanvasElement>('#orbit-satellite')!;
  const leftCtx = leftArt.getContext('2d');
  const background = base.getContext('2d');
  const ctx = canvas.getContext('2d');
  if (!ctx || !background || !leftCtx) return () => {};
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const events = new AbortController();
  const options = {signal: events.signal};
  const rings = score();
  const jog = new OrbitJog();
  let w=0, h=0, x=0, y=0, scale=1;
  let frame=0, last=0, next=0, elapsed=0, stopped=false;
  let originX=0, originY=0;
  let economy=false, sampleStart=0, draws=0, callbacks=0;
  const stationary = () => motion.matches || typeof WebGLRenderingContext === 'undefined';

  function sizeSurface() {
    // Limit the backing store to the visible portion of the orbit.
    const left = Math.max(0,Math.floor(x-462*scale));
    const top = Math.max(0,Math.floor(y-462*scale));
    const width = w-left, height = Math.min(h-top,Math.ceil(y+462*scale)-top);
    // Native pixels avoid resampling on Retina. Bound memory on larger displays.
    const density = Math.min(devicePixelRatio, 2, 1800/Math.max(width,height));
    canvas.style.left = left+'px';
    canvas.style.top = top+'px';
    canvas.style.width = width+'px';
    canvas.style.height = height+'px';
    canvas.width = Math.round(width*density);
    canvas.height = Math.round(height*density);
    ctx!.setTransform(density*scale,0,0,density*scale,(x-left)*density,(y-top)*density);
  }
  function paint() {
    ctx!.clearRect(-462,-462,924,924);
    phases(rings,jog);
    draw(ctx!,rings);
    // A reference mark stays visible as the open end turns off screen.
    ctx!.beginPath();
    for (let n=0; n<4; n++) {
      const a = (rings[2]+26+n*38)*rad;
      const dx = Math.cos(a), dy = Math.sin(a);
      ctx!.moveTo(352*dx,352*dy);
      ctx!.lineTo((n===0 ? 420 : 386)*dx,(n===0 ? 420 : 386)*dy);
    }
    ctx!.strokeStyle = '#F5F1E8';
    ctx!.lineWidth = 3;
    ctx!.stroke();
    satellite(leftCtx!,elapsed/1000);
  }
  function resize() {
    if (stopped) return;
    w = base.clientWidth;
    h = base.clientHeight;
    if (!w || !h) return;
    const portrait = h>=w;
    x = w*(portrait ? .962 : .9);
    y = h*(portrait ? .603 : .675);
    scale = portrait ? Math.min(w/865,h/1610) : Math.min(w/1024,h/745);
    const d = Math.min(devicePixelRatio,2,2560/Math.max(w,h));
    base.width = Math.round(w*d);
    base.height = Math.round(h*d);
    background!.setTransform(d,0,0,d,0,0);
    guides(background!,w,h,x,y,scale);
    const unit = Math.min(w/1024,h/768);
    const lower = unit*(h<500 ? .78 : .92);
    const sw = Math.ceil(w*.065 + 315*lower), sh = Math.ceil(237*lower - 24*unit);
    leftArt.style.width = sw+'px';
    leftArt.style.height = sh+'px';
    leftArt.style.left = '0';
    leftArt.style.bottom = '0';
    leftArt.width = Math.round(sw*d);
    leftArt.height = Math.round(sh*d);
    leftCtx!.setTransform(d*lower,0,0,d*lower,w*.065*d,(sh+24*unit)*d);
    sizeSurface();
    paint();
  }
  function loop(now: number) {
    if (stopped || document.hidden || stationary()) return;
    frame = requestAnimationFrame(loop);
    // Measure callback supply separately from paints so 30 Hz can recover.
    if (!sampleStart) sampleStart = now;
    callbacks++;
    const windowMs = now - sampleStart;
    if (windowMs >= 1500) {
      if (economy && callbacks*1000/windowMs >= 56) economy = false;
      else if (!economy && draws*1000/windowMs < 53) {
        economy = true;
      }
      sampleStart = now;
      callbacks = draws = 0;
    }
    const step = 1000 / (economy ? 30 : 60);
    if (now+3 < next) return;
    draws++;
    const dt = last ? Math.min(now-last,65) : step;
    last = now;
    next = next && now-next < step ? next+step : now+step;
    elapsed += dt;
    jog.advance(dt/1000);
    paint();
  }
  function cancel() {
    if (jog.pointer === null) return;
    const id = jog.pointer;
    jog.release(id,performance.now(),true);
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }
  function resume() {
    cancel();
    cancelAnimationFrame(frame);
    last = next = sampleStart = draws = callbacks = 0;
    if (stopped || document.hidden) return;
    if (!stationary()) frame = requestAnimationFrame(loop);
    else paint();
  }
  function press(e: PointerEvent) {
    if (stationary() || jog.pointer !== null || e.button !== 0) return;
    const box = base.getBoundingClientRect();
    originX = box.left + x;
    originY = box.top + y;
    const dx = (e.clientX-originX)/scale, dy = (e.clientY-originY)/scale;
    if (dx*dx + dy*dy > 462*462) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    jog.grab(e.pointerId,dx,dy,e.timeStamp);
  }
  function follow(e: PointerEvent) {
    if (jog.pointer !== e.pointerId) return;
    jog.move(e.pointerId,(e.clientX-originX)/scale,(e.clientY-originY)/scale,e.timeStamp);
  }
  function release(e: PointerEvent) {
    jog.release(e.pointerId,e.timeStamp,e.type !== 'pointerup');
  }
  const observer = new ResizeObserver(() => {
    if (w !== base.clientWidth || h !== base.clientHeight) { cancel(); resize(); }
  });
  observer.observe(base);
  canvas.addEventListener('pointermove',follow,options);
  canvas.addEventListener('pointerdown',press,options);
  canvas.addEventListener('contextmenu', e => e.preventDefault(), options);
  for (const type of ['lostpointercapture','pointerup','pointercancel'] as const) canvas.addEventListener(type,release,options);
  motion.addEventListener('change',resume,options);
  document.addEventListener('visibilitychange',resume,options);
  resize();
  resume();
  return () => {
    stopped = true;
    cancel();
    cancelAnimationFrame(frame);
    events.abort();
    observer.disconnect();
    leftArt.width = leftArt.height = base.width = base.height = canvas.width = canvas.height = 0;
  };
}
