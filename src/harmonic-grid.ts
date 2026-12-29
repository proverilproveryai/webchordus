const blue = '#002FA7', black = '#000000';
const rad = Math.PI / 180;

// radius, width, start and sweep in degrees, ink. Reuse this buffer for every frame.
function phases(a: Float32Array, time: number, x: number, y: number) {
  const t = time * Math.PI * 2;
  const slow = Math.sin(t / 13), pulse = Math.sin(t / 7);
  a[2] = 146 + slow * 14 + x * 14;
  a[3] = 160 + pulse * 17 - x * 12;
  a[7] = 167 - Math.sin(t / 9) * 32 + y * 18;
  a[8] = 190 + slow * 30;
  a[11] = 72 + 16 * pulse;
  a[12] = 90 + time * 18 + x * 36;
  a[13] = 223 + Math.sin(t / 11) * 64;
  a[17] = 112 - time * 12 + y * 55;
  a[18] = 100 + 50 * slow;
  a[22] = 138 + Math.sin(t / 8) * 36;
  a[27] = 142 + Math.sin(t / 6) * 26 + x * 20;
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

export function mountGrid(canvas: HTMLCanvasElement) {
  const base = document.querySelector<HTMLCanvasElement>('#orbit-guides')!;
  const background = base.getContext('2d');
  const ctx = canvas.getContext('2d');
  if (!ctx || !background) return () => {};
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const events = new AbortController();
  const options = {signal: events.signal};
  const rings = score();
  const step = 1000/30;
  let w=0, h=0, x=0, y=0, scale=1, quality=1;
  let hitWidth=1, hitHeight=1;
  let targetX=0, targetY=0, phaseX=0, phaseY=0;
  let frame=0, last=0, next=0, elapsed=0, slow=0, stopped=false;
  const stationary = () => motion.matches || typeof WebGLRenderingContext === 'undefined';

  function sizeSurface() {
    // Limit the backing store to the visible portion of the orbit.
    const left = Math.max(0,Math.floor(x-462*scale));
    const top = Math.max(0,Math.floor(y-462*scale));
    const width = w-left, height = Math.min(h-top,Math.ceil(y+462*scale)-top);
    const density = Math.min(devicePixelRatio,1.25,960/Math.max(width,height))*quality;
    hitWidth = width;
    hitHeight = height;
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
    phases(rings,elapsed/1000,phaseX,phaseY);
    draw(ctx!,rings);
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
    const d = Math.min(devicePixelRatio,2,1664/Math.max(w,h));
    base.width = Math.round(w*d);
    base.height = Math.round(h*d);
    background!.setTransform(d,0,0,d,0,0);
    guides(background!,w,h,x,y,scale);
    sizeSurface();
    paint();
  }
  function loop(now: number) {
    if (stopped || document.hidden || stationary()) return;
    frame = requestAnimationFrame(loop);
    if (now+3 < next) return;
    const dt = last ? now-last : step;
    last = now;
    // Keep the fractional remainder. Discard a backlog after a stall.
    next = next && now-next < step*1.5 ? next+step : now+step;
    elapsed += Math.min(dt,65);
    slow = dt>48 ? slow+3 : Math.max(0,slow-1);
    if (slow>24 && quality>.7) {
      quality *= .8;
      slow = 0;
      sizeSurface();
    }
    phaseX += (targetX-phaseX)*.14;
    phaseY += (targetY-phaseY)*.14;
    paint();
  }
  function resume() {
    cancelAnimationFrame(frame);
    last = next = 0;
    if (stopped || document.hidden) return;
    if (!stationary()) frame = requestAnimationFrame(loop);
    else paint();
  }
  function follow(e: PointerEvent) {
    if (stationary()) return;
    targetX = 2*e.offsetX/hitWidth-1;
    targetY = 2*e.offsetY/hitHeight-1;
  }
  function press(e: PointerEvent) {
    if (stationary()) return;
    follow(e);
    phaseX += .35 * targetX;
    phaseY += .35 * targetY;
  }
  function release() { targetX = targetY = 0; }
  const observer = new ResizeObserver(() => {
    if (w !== base.clientWidth || h !== base.clientHeight) resize();
  });
  observer.observe(base);
  canvas.addEventListener('pointermove',follow,options);
  canvas.addEventListener('pointerdown',press,options);
  for (const type of ['pointerleave','pointerup','pointercancel']) canvas.addEventListener(type,release,options);
  motion.addEventListener('change',resume,options);
  document.addEventListener('visibilitychange',resume,options);
  resize();
  resume();
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
    events.abort();
    observer.disconnect();
    base.width = base.height = canvas.width = canvas.height = 0;
  };
}
