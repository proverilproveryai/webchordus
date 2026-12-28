// A silent score in four, five and seven beats. All shapes stay on their own tiles.
export function mountGrid(canvas: HTMLCanvasElement) {
  const c = canvas.getContext('2d');
  if (!c) return () => {};
  const style = getComputedStyle(canvas);
  const [ink, blue, paper] = ['--black', '--blue', '--milk'].map(k => style.getPropertyValue(k).trim());
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const events = new AbortController();
  const options = { signal: events.signal };
  const tiles = [
    [0, 0, 4, 7], [4, 0, 2, 4], [6, 0, 2, 5], [4, 2, 4, 7],
    [0, 4, 2, 5], [2, 4, 2, 4], [0, 6, 2, 4], [2, 6, 2, 7],
    [4, 6, 2, 5], [6, 6, 2, 4],
  ].map(([x,y,size,period], i) => ({x,y,size,period,turn: 0,from: 0,start: -1000,next: period + i % 3}));
  let frame = 0, last = 0, beat = 0, stopped = false;
  function paint(now: number) {
    if (!c) return;
    const rect = (x: number,y: number,w: number,h: number,color: string) => {
      c.fillStyle = color;
      c.fillRect(x,y,w,h);
    };
    const disk = (x: number,y: number,r: number,color: string) => {
      c.fillStyle = color;
      c.beginPath();
      c.arc(x,y,r,0,Math.PI*2);
      c.fill();
    };
    c.setTransform(canvas.width/8,0,0,canvas.height/8,0,0);
    rect(0,0,8,8,paper);
    tiles.forEach((t,i) => {
      const p = motion.matches ? 1 : Math.min(1, (now-t.start)/740);
      const angle = t.from + (t.turn-t.from)*p*p*(3-2*p);
      c.save();
      c.translate(t.x+t.size/2,t.y+t.size/2);
      c.scale(t.size/2,t.size/2);
      c.beginPath();
      c.rect(-1,-1,2,2);
      c.clip();
      c.rotate(angle*Math.PI/2);
      switch (i) {
        case 0:
          disk(0,0,1,blue);
          disk(0,.5,.5,paper);
          disk(0,.5,.16,ink);
          break;
        case 1: case 7:
          for (let k=0;k<4;k++) rect(-1+k*.5,-1,.25,2,ink);
          break;
        case 2: case 6:
          for (let k=0;k<8;k++) {
            const step = (k + (i===2 ? beat : -beat) + 8) % 8;
            rect(-1+k%4*.5, -.5+Math.floor(k/4)*.5,.36,.36,
              step===0 ? blue : step===3 || step===5 ? ink : paper);
          }
          break;
        case 3:
          disk(-1,1,2,ink);
          disk(-1,1,1.5,paper);
          disk(-1,1,1,blue);
          disk(-1,1,.5,paper);
          break;
        case 4: case 5: case 9:
          c.fillStyle = i===5 ? ink : blue;
          c.beginPath();
          c.moveTo(-1,-1);
          c.lineTo(1,1);
          c.lineTo(-1,1);
          c.fill();
          break;
        case 8:
          disk(0,0,1,blue);
          rect(-1,-1,2,1,paper);
          break;
      }
      c.restore();
    });
  }
  function turn(t: typeof tiles[number], now: number) {
    if (!motion.matches && now-t.start < 800) return;
    t.from = t.turn++;
    t.start = now;
  }
  let tick = 0;
  function loop(now: number) {
    if (stopped || motion.matches || document.hidden) return;
    frame = requestAnimationFrame(loop);
    if (now-last < 1000/30) return;
    last = now;
    const n = Math.floor(now/900);
    if (n!==tick) {
      tick = n;
      beat = (beat+1)%8;
      for (const t of tiles) if (--t.next===0) {
        turn(t,now);
        t.next = t.period;
      }
    } else if (!tiles.some(t => now-t.start < 820)) return;
    paint(now);
  }
  function resize() {
    if (stopped) return;
    const size = Math.min(1200, Math.round(canvas.clientWidth * Math.min(devicePixelRatio,2)));
    if (size && canvas.width!==size) canvas.width = canvas.height = size;
    paint(performance.now());
  }
  function resume() {
    cancelAnimationFrame(frame);
    resize();
    if (!motion.matches && !document.hidden) frame = requestAnimationFrame(loop);
  }
  let previous = -1;
  function interact(e: PointerEvent) {
    const box = canvas.getBoundingClientRect();
    const x = (e.clientX-box.left)*8/box.width, y = (e.clientY-box.top)*8/box.height;
    const i = tiles.findIndex(t => x>=t.x && x<t.x+t.size && y>=t.y && y<t.y+t.size);
    if (i<0 || (i===previous && e.type==='pointermove')) return;
    previous = i;
    turn(tiles[i],performance.now());
    if (motion.matches) paint(performance.now());
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  canvas.addEventListener('pointerdown',interact,options);
  canvas.addEventListener('pointermove',interact,options);
  motion.addEventListener('change',resume,options);
  document.addEventListener('visibilitychange',resume,options);
  resume();
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
    observer.disconnect();
    events.abort();
  };
}
