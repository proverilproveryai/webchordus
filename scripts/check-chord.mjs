// Run against npm run build:pages. Test-only synthetic MIDI input and audio probe.
import { chromium } from 'playwright';
import { preview } from 'vite';
import assert from 'node:assert/strict';

const server = await preview({configFile:false, preview:{host:'127.0.0.1', port:4188}});
const browser = await chromium.launch();
try {
  for (const external of [false,true]) {
    const p = await browser.newPage({viewport:{width:1024,height:768},hasTouch:true});
    p.setDefaultTimeout(4000);
    p.on('pageerror', e => console.error(e));
    await p.addInitScript(() => {
      const input = {id:'in',name:'Clock',state:'connected'};
      const usb = {id:'usb',name:'Test',state:'connected',send(b) {
        if (b[0]===144 || b[0]===128) window.log.push([performance.now(),...b]);
      }};
      const access = Object.assign(new EventTarget(),{inputs:[input],outputs:[usb]});
      Object.defineProperty(navigator,'requestMIDIAccess',{value:async()=>access});
      const names = new WeakMap();
      const original = AudioParam.prototype.setValueAtTime;
      const lookup = AudioParamMap.prototype.get;
      AudioParamMap.prototype.get = function(key) {
        const param = lookup.call(this,key);
        if (param) names.set(param,key);
        return param;
      };
      AudioParam.prototype.setValueAtTime = function(value,at) {
        const name = names.get(this);
        if (name && value===1 && /\/gate\d+$/.test(name)) window.gates.push(at);
        if (name && value===1 && /\/cut\d+$/.test(name) && at<=window.ctx.currentTime) window.cuts++;
        return original.call(this,value,at);
      };
      const connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function(target,...args) {
        if (target===this.context.destination && this instanceof WaveShaperNode) {
          window.ctx=this.context;
          const tap=ctx.createScriptProcessor(1024,1,1);
          tap.onaudioprocess=e=>{
            for(const x of e.inputBuffer.getChannelData(0)){
              window.peak=Math.max(peak,Math.abs(x));
              window.delta=Math.max(delta,Math.abs(x-window.prev));
              window.prev=x;
            }
          };
          connect.call(this,tap);
          tap.connect(target);
        }
        return connect.call(this,target,...args);
      };
      window.reset=()=>Object.assign(window,{log:[],gates:[],cuts:0,peak:0,delta:0,prev:0});
      reset();
      window.clock=(bpm)=>{
        const send=(b,t)=>input.onmidimessage({data:new Uint8Array([b]),timeStamp:t});
        if (!bpm) {clearInterval(window.timer);send(252,performance.now());return;}
        let next=performance.now();
        send(250,next);
        // Only the simulated external device owns this clock.
        window.timer=setInterval(()=>{
          while(next<=performance.now()){send(248,next);next+=2500/bpm;}
        },4);
      };
    });
    await p.goto(server.resolvedUrls.local[0]+'?chord-lab');
    await p.click('#enter-fullscreen');
    await p.click('#tab-midi');
    await p.click('#midi-enable');
    await p.waitForFunction(()=>document.querySelector('#midi-output').value==='usb');
    if(external){
      await p.selectOption('#clock-port','in');
      await p.selectOption('#clock-mode','external');
    }
    await p.click('#tab-midi');
    await p.click('#lab-local');
    await p.waitForFunction(()=>document.querySelector('#chord-lab output').value==='Ready');
    await p.click('#padboard-retrigger-toggle');
    for(let i=0;i<2;i++) await p.locator('#padboard-rhythm').press('ArrowUp');
    assert.equal(await p.locator('#padboard-rhythm-value').innerText(),'1/64');
    const client=await p.context().newCDPSession(p);
    const points=await p.evaluate(()=>[56,48,40,32].map((index,id)=>{
      const r=document.querySelector('[data-pad="'+index+'"]').getBoundingClientRect();
      return {id,x:r.x+r.width/2,y:r.y+r.height/2};
    }));
    for (const [model,release] of [['classic',30],['vintage-poly',1000]]) {
      await p.selectOption('#chord-lab select',model);
      await p.waitForFunction(()=>document.querySelector('#chord-lab output').value==='Ready');
      await p.locator('#lab-release').evaluate((el,n)=>{el.value=n;el.dispatchEvent(new Event('input'));},release);
      for(const bpm of [60,120,180]){
        if(external) await p.evaluate(n=>clock(n),bpm);
        else {
          await p.click('#transport-tempo');
          await p.fill('#transport-bpm',String(bpm));
          await p.press('#transport-bpm','Enter');
          await p.click('#transport-toggle');
        }
        await p.waitForTimeout(600);
        await p.evaluate(()=>{reset();});
        await client.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points});
        await p.waitForTimeout(480000/bpm);
        await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        const beforeStop=await p.evaluate(()=>window.cuts);
        const result=await p.evaluate(bpm=>{
          const hits=log.filter(b=>b[1]===144&&b[2]===60).map(b=>b[0]);
          const gaps=hits.slice(1).map((t,i)=>Math.abs(t-hits[i]-3750/bpm)).sort((a,b)=>a-b);
          const audio=gates.filter((_,i)=>i%12===0);
          const jitter=audio.slice(1).map((t,i)=>Math.abs((t-audio[i])*1000-3750/bpm)).sort((a,b)=>a-b);
          const balance=new Map();
          for(const [,status,note] of log) balance.set(note,(balance.get(note)??0)+(status===144?1:-1));
          return {steps:hits.length,gates:gates.length,cuts,peak,delta,
            audio95:jitter[Math.floor(.95*jitter.length)],
            p95:gaps[Math.floor(.95*gaps.length)],sampleRate:ctx.sampleRate,
            balanced:[...balance.values()].every(count=>count===0)};
        },bpm);
        if(external) await p.evaluate(()=>clock(0));
        else await p.click('#transport-toggle');
        await p.waitForTimeout(release+450);
        await p.evaluate(()=>{window.peak=0;});
        await p.waitForTimeout(150);
        const tail=await p.evaluate(()=>window.peak);
        console.log(JSON.stringify({external,model,release,bpm,...result,beforeStop,tail}));
        assert(result.balanced && result.peak>0 && result.steps>0 && result.gates===result.steps*12 && tail<.001);
      }
    }
    await p.close();
  }
} finally {
  await browser.close();
  await server.close();
}
