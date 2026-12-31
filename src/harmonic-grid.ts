import { OrbitJog } from './orbit-jog.ts';

const blue = '#002FA7', black = '#000000';
const rad = Math.PI / 180;

// radius, width, start and sweep in degrees, ink. Reuse this buffer for every frame.
function phases(a: Float32Array, jog: OrbitJog) {
  const { time } = jog;
  const t = time * Math.PI * 2;
  // Three voices close together every 36 seconds.
  const slow = Math.sin(t*4/36), pulse = Math.sin(t*6/36);
  a[2] = 146 + slow * 14 + jog.angle / rad;
  a[3] = 160 + pulse * 17;
  a[7] = 167 - Math.sin(t*5/36) * 32 + jog.follower / rad;
  a[8] = 190 + slow * 30;
  a[11] = 72 + 16 * pulse;
  a[12] = 90 + time * 18 + jog.inner / rad;
  a[13] = 223 + Math.sin(t*5/36) * 64;
  a[17] = 112 - time * 12 + jog.angle / rad;
  a[18] = 100 + 50 * slow;
  a[22] = 138 + Math.sin(t*4/36) * 36;
  a[27] = 142 + Math.sin(t / 6) * 26 + jog.follower / rad;
}
function score() {
  return new Float32Array([
    386,88,146,160,1, 268,102,167,190,0, 147,72,90,223,1,
    90,3,112,100,0, 336,2,138,84,1, 450,2,142,65,0,
  ]);
}

function arrive(ms: number, offset: number) {
  return 1 - (1 - Math.min(1,Math.max(0,(ms-offset)/520)))**3;
}

function draw(c: CanvasRenderingContext2D, a: Float32Array, ms: number) {
  for (let i=0; i<a.length; i+=5) {
    c.beginPath();
    const sweep = ms>=720 ? 1 : .12+.88*arrive(ms,(i/5%3)*100);
    c.arc(0, 0, a[i], a[i+2]*rad, (a[i+2]+a[i+3]*sweep)*rad);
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
  arc(435,110,282,1,black);
  arc(442,182,239,1.3,blue);
  for (let i=0; i<180; i++) {
    c.rotate(2*rad);
    const r = i<70 || i>121 ? 209 : 440;
    const length = i%15===0 ? 23 : i%5===0 ? 13 : 6;
    line(i%5 ? black : blue, i%5 ? 1 : 2, r,0,r+length,0);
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
  // A return track under the links, tangent to the two circular groups.
  const linkY = portrait ? h*.972 : h*.944;
  const bend = w*(portrait ? .38 : .27);
  const join = portrait ? w*.79 : w*.46;
  line(blue,k,w*.16,linkY-18*k,bend-18*k,linkY-18*k,bend,linkY,
    join,linkY,join+60*k,linkY-60*k);
}

// Only these narrow strips change outside the orbit. Keep the full-size etching intact.
function strip(base: HTMLCanvasElement) {
  const tile = document.createElement('canvas');
  tile.setAttribute('aria-hidden', 'true');
  tile.className = 'orbit-strip';
  base.after(tile);
  const c = tile.getContext('2d')!;
  return {
    fit(x: number, y: number, width: number, height: number, d: number) {
      tile.style.cssText = 'left:'+x+'px;top:'+y+'px;width:'+width+'px;height:'+height+'px';
      tile.width = Math.ceil(width*d);
      tile.height = Math.ceil(height*d);
      c.setTransform(tile.width/width,0,0,tile.height/height,0,0);
    },
    clear() {
      c.clearRect(0,0,tile.width,tile.height);
      c.beginPath();
      return c;
    },
    dispose() {
      tile.width = tile.height = 0;
      tile.remove();
    },
  };
}

function tracks(base: HTMLCanvasElement) {
  const grid = strip(base), ruler = strip(base), rails = strip(base), hatch = strip(base);
  let k=1, g=1, edge=0, corner=0, end=0, showRuler=false;
  function fit(w: number, h: number, x: number, scale: number, d: number) {
    const portrait = h>=w;
    k = Math.max(.42,Math.min(w/1024,h/768));
    g = Math.min(k,w/1150);
    edge = w*.5;
    corner = w*.43;
    end = x-scale*310;
    showRuler = !portrait || h>=900;
    grid.fit(w-122*g,0,122*g,86*g,d);
    ruler.fit(edge-2*k,(portrait ? h*.345 : h*.224)-32*k,edge+2*k,42*k,d);
    rails.fit(0,(portrait ? h*.855 : h*.79)-52*k,Math.max(end,corner+80*k)+2*k,72*k,d);
    hatch.fit(w-125*k,h-30*k,125*k,30*k,d);
  }
  function paint(beat: number, intro: number) {
    const three = beat*3, two = beat*2;
    const c = grid.clear();
    // Fixed frame, two travelling waves compress the inner divisions.
    c.strokeStyle = blue;
    c.lineWidth = .75*k;
    for (let i=0;i<=10;i++) {
      const px = (2+i*12+4*Math.sin(i*Math.PI/10)*Math.sin(three-i*.55))*g;
      c.moveTo(px,0);
      c.lineTo(px,84*g*intro);
      if (i<7) {
        const py = (12+i*12+4*Math.sin(i*Math.PI/6)*Math.sin(three+i*.7))*g;
        c.moveTo(122*g,py);
        c.lineTo((122-120*intro)*g,py);
      }
    }
    c.stroke();
    if (showRuler) {
      const r = ruler.clear();
      r.strokeStyle = blue;
      r.lineWidth = k;
      for (let i=0;i<13;i++) {
        const px = (2+i*6)*k;
        const length = (i%4===0 ? 21 : 12)+7*Math.sin(three-i*.55);
        r.moveTo(px,32*k);
        r.lineTo(px,(32-length*intro)*k);
      }
      r.stroke();
      r.beginPath();
      r.strokeStyle = black;
      const shift = (15*Math.sin(three)-18*(1-intro))*k;
      for (let i=0;i<2;i++) {
        const y = (32+i*5)*k;
        const bend = (98+2*i)*k+shift;
        r.moveTo((2+78*i)*k,y);
        r.lineTo(bend,y);
        r.lineTo(bend+49*k,y-22*k);
        r.lineTo(edge+2*k,y-22*k);
      }
      r.stroke();
    }
    const l = rails.clear();
    for (let i=0;i<5;i++) {
      const y = (52+i*4)*k;
      const bend = corner+(29*Math.sin(two-i*.24)-140*(1-intro))*k;
      l.beginPath();
      l.strokeStyle = i ? black : blue;
      l.lineWidth = i ? k : 2*k;
      l.moveTo(0,y);
      l.lineTo(bend,y);
      l.lineTo(bend+48*k,y-48*k);
      l.lineTo(end,y-48*k);
      l.stroke();
    }
    const a = hatch.clear();
    a.strokeStyle = black;
    a.lineWidth = 1.6*k;
    for (let i=0;i<20;i++) {
      const length = (19+8*Math.sin(two+i*.45))*k*intro;
      const left = (120-i*5)*k;
      a.moveTo(left,30*k);
      a.lineTo(left+length,30*k-length);
    }
    a.stroke();
  }
  return { fit, paint, dispose() { for (const tile of [grid,ruler,rails,hatch]) tile.dispose(); } };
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
  const bands = tracks(base);
  const rings = score();
  const ticks = new Path2D(), slashes = new Path2D();
  for (let i=1;i<=42;i++) {
    const angle = i*.68*rad;
    const dx = Math.cos(angle), dy = Math.sin(angle);
    ticks.moveTo(-350*dx,-350*dy);
    ticks.lineTo(-331*dx,-331*dy);
  }
  for (let i=0;i<17;i++) {
    slashes.moveTo(-183+i*4,32);
    slashes.lineTo(-175+i*4,24);
  }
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
    const ms = stationary() ? 720 : elapsed;
    const beat = elapsed*Math.PI*2/12000;
    const intro = arrive(ms,120);
    bands.paint(beat,intro);
    const c = ctx!;
    c.save();
    c.rotate((12*Math.sin(beat*4)-32*(1-intro))*rad);
    c.lineWidth = 1.5;
    c.strokeStyle = black;
    c.stroke(ticks);
    c.restore();
    c.save();
    c.translate(14*Math.sin(beat*5),0);
    c.lineWidth = 1.2;
    c.strokeStyle = blue;
    c.stroke(slashes);
    c.restore();
    draw(c,rings,ms);
    // A reference mark stays visible as the open end turns off screen.
    ctx!.beginPath();
    for (let n=0; n<4; n++) {
      const a = (rings[2]+26+n*38)*rad;
      if (ms<720 && 26+n*38 > rings[3]*(.12+.88*arrive(ms,0))) break;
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
    bands.fit(w,h,x,scale,d);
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
    else {
      poster.classList.remove('orbit-entry');
      elapsed = Math.max(elapsed,720);
      paint();
    }
  }
  function press(e: PointerEvent) {
    if (stationary() || jog.pointer !== null || e.button !== 0) return;
    // The etched backdrop slides in. The jog pivot stays in poster coordinates.
    const box = poster.getBoundingClientRect();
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
  const poster = base.parentElement!;
  if (!stationary()) poster.classList.add('orbit-entry');
  resize();
  resume();
  return () => {
    stopped = true;
    poster.classList.remove('orbit-entry');
    cancel();
    cancelAnimationFrame(frame);
    events.abort();
    observer.disconnect();
    bands.dispose();
    leftArt.width = leftArt.height = base.width = base.height = canvas.width = canvas.height = 0;
  };
}
