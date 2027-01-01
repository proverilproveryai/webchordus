import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MidiOutput } from '../src/midi.ts';
import { WebPads } from '../src/web-pads.ts';
import { defaultRetrigger } from '../src/padboard.ts';

const pitches = [[48,52,55],[52,55,59],[50,53,57],[53,57,60]];
const reference = 'ce7c2a66c67cd289f1ca4b92b86e5bdd4a2de285794fdceb278f679aa021319b';

test('Chord lab preserves pre-10C packets with overlapping owners at 1/64', () => {
  for (const local of [false,true]) for (const external of [false,true]) {
    const packets: number[][] = [];
    const midi = new MidiOutput();
    if (external) midi.setRoutes({pads:{id:'test', channel:3, send: b => packets.push(b)}});
    const clock = {state:'playing' as const,beat:0,bpm:120,revision:1};
    const pads = new WebPads(midi,{read:()=>clock},()=>{});
    let starts=0, ends=0, pulses=0;
    const held = new Set<number>();
    pads.onAttack = () => ++pulses;
    pads.chordOutput = (pad, notes, velocity) => {
      if (!local) return false;
      assert.deepEqual(notes,pitches[pad]);
      if (velocity) {
        assert(!held.has(pad));
        held.add(pad);
        starts+=notes.length;
      } else if (held.delete(pad)) ends+=notes.length;
      return true;
    };
    pads.configureRetrigger({...defaultRetrigger,enabled:true,rhythm:4,velocity:1,depth:75});
    pitches.forEach((notes,pad)=>pads.playPad({pressed:true,pad,pitches:notes,drum:false}));
    for(let i=0;i<128;i++) for(const t of [0,.56]){
      clock.beat=(i+t)/16;
      pads.update(clock);
    }
    assert.equal(starts, local ? 1536 : 0);
    // WebPads may issue redundant releases before a new boundary.
    assert.equal(ends,starts);
    assert.equal(held.size,0);
    assert.equal(pulses, local || external ? 512 : 0);
    if(external) assert.equal(createHash('sha256').update(JSON.stringify(packets)).digest('hex'),reference);
    else assert.deepEqual(packets,[]);
  }
});

test('Drum never reaches the chord receiver, even after an interrupted repeat', () => {
  const clock={state:'playing' as const,beat:0,bpm:120,revision:1};
  const pads=new WebPads(new MidiOutput(),{read:()=>clock},()=>{});
  const notes: number[]=[];
  pads.chordOutput=(_,p,v)=>{ if(v) notes.push(...p); return true; };
  pads.playPad({pressed:true,pad:1,pitches:[72],drum:false});
  pads.playPad({pressed:false,pad:1});
  pads.configureRetrigger({...defaultRetrigger,enabled:true,rhythm:4});
  pads.playPad({pressed:true,pad:1,pitches:[48,52,55],drum:false});
  pads.playPad({pressed:false,pad:1});
  pads.playPad({pressed:true,pad:1,pitches:[36],drum:true});
  pads.update(clock);
  assert.deepEqual(notes,[72]);
});
