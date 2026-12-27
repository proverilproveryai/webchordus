import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Arpeggiator } from '../src/arpeggiator.ts';
import { MidiClock } from '../src/clock.ts';

const send = (clock: MidiClock, time: number, ...bytes: number[]) =>
  clock.receive([{ at: time, bytes }], time);
const ticks = (clock: MidiClock, start: number, bpm: number, count: number) => {
  const interval = 60_000 / (24 * bpm);
  const packets = Array.from({ length: count }, (_, i) => ({ at: start + interval * i, bytes: [0xf8] }));
  const arrival = packets.at(-1)!.at;
  clock.receive(packets, arrival);
  return clock.snapshot(arrival);
};

test('timestamped bursts recover 60, 120 and 180 BPM independently of delivery', () => {
  for (const bpm of [60, 120, 180]) {
    const clock = new MidiClock();
    send(clock, 0, 0xfa);
    const state = ticks(clock, 10, bpm, 25);
    assert.ok(Math.abs(state.bpm! - bpm) < 0.001);
    assert.equal(state.quarter, 2);
    assert.equal(state.phase, 0);
    assert.equal(state.receivedTicks, 25);
    assert.equal(state.status, 'playing');
  }
});

test('tempo follows changes and gaps are visible in diagnostics', () => {
  const clock = new MidiClock();
  ticks(clock, 0, 120, 30);
  const changed = ticks(clock, 750, 180, 30);
  assert.ok(Math.abs(changed.bpm! - 180) < 0.001);
  assert.ok(changed.longGaps > 0);
});

test('Stop retains the position while pulses continue and Continue advances it', () => {
  const clock = new MidiClock();
  send(clock, 0, 0xfa);
  ticks(clock, 10, 120, 4);
  send(clock, 80, 0xfc);
  assert.equal(ticks(clock, 100, 120, 6).phase, 3 / 24);
  assert.equal(clock.snapshot(210).status, 'stopped');
  send(clock, 220, 0xfb, 0xf8);
  assert.equal(clock.snapshot(220).phase, 4 / 24);
});

test('Song Position Pointer accepts interleaved clocks and Continue uses its position', () => {
  const clock = new MidiClock();
  send(clock, 1, 0xf2, 0x05, 0xf8);
  send(clock, 20, 0x01, 0xfb);
  send(clock, 30, 0xf8);
  const position = (5 + 128) * 6;
  assert.equal(clock.snapshot(30).quarter, Math.floor(position / 24) + 1);
  assert.equal(clock.snapshot(30).phase, (position % 24) / 24);
  assert.equal(clock.snapshot(30).receivedTicks, 2);
});

test('loss resets sync; ticks alone update the signal but do not restart transport', () => {
  const clock = new MidiClock();
  send(clock, 0, 0xfa);
  assert.equal(clock.snapshot(501).status, 'lost');
  assert.equal(ticks(clock, 510, 120, 6).status, 'stopped');
  send(clock, 650, 0xfa, 0xf8);
  assert.equal(clock.snapshot(650).status, 'playing');
  assert.equal(clock.snapshot(1200).status, 'lost');
  assert.equal(clock.snapshot(1200).bpm, null);
});

test('network jitter and timestamped bursts keep interpolated beats monotonic and locked', () => {
  for (const bpm of [60, 90, 110, 120, 180]) {
    const clock = new MidiClock();
    const step = 2500 / bpm;
    send(clock, 0, 0xfa);
    let last = 0;
    for (let i = 0; i < 960; ++i) {
      const t = 10 + i * step + Math.sin(i * 2.75) * 4;
      send(clock, t, 0xf8);
      const s = clock.read(t + 4);
      assert.ok(s.state === 'playing');
      assert.ok(s.beat >= last);
      if (i > 48) {
        assert.ok(Math.abs(s.bpm - bpm) < 1);
        assert.ok(Math.abs(s.beat * 24 - i - 4 / step) < .45);
      }
      last = s.beat;
    }
  }
});

test('Stop holds the next tick across long rests, Start resets and loss needs transport', () => {
  const clock = new MidiClock();
  send(clock, 0, 0xfa);
  assert.notEqual(clock.read(1).state, 'playing');
  ticks(clock, 5, 120, 12);
  send(clock, 250, 0xfc);
  assert.equal(clock.read(3000).state, 'stopped');
  send(clock, 3100, 0xfb, 0xf8);
  const resumed = clock.read(3100);
  assert.ok(resumed.state === 'playing');
  assert.equal(resumed.beat, .5);
  send(clock, 3200, 0xfa, 0xf8);
  const first = clock.read(3200);
  assert.ok(first.state === 'playing');
  assert.equal(first.beat, 0);
  assert.ok(first.revision > resumed.revision);
  assert.equal(clock.read(3701).state, 'lost');
  send(clock, 3800, 0xf8);
  assert.equal(clock.read(3800).state, 'stopped');
});

test('tempo ramps between plateaus without restarting the musical timeline', () => {
  const clock = new MidiClock();
  let time = 0;
  send(clock, time, 0xfa);
  let count = 0;
  for (const bpm of [110, 180, 90, 120]) {
    for (let n = 0; n < 48; n++) {
      send(clock, time, 0xf8);
      const s = clock.read(time);
      assert.ok(s.state === 'playing');
      assert.equal(s.revision, 1);
      if (n === 47) {
        assert.ok(Math.abs(s.bpm - bpm) < .5);
        assert.ok(Math.abs(s.beat - count / 24) < .01);
      }
      time += 2500 / bpm;
      count++;
    }
  }
});

test('coalesced F8 bursts track tempo without inflating the clock or inventing steps', () => {
  for (const bpm of [60, 90, 120, 180]) for (const batch of [2, 4, 8]) {
    const clock = new MidiClock();
    send(clock, 0, 0xfa);
    let last = -1;
    for (let i = 0; i < 96; i++) {
      const now = 5 + i * batch * 2500 / bpm + 4 * Math.sin(i * 2.75);
      send(clock, now, ...Array(batch).fill(0xf8));
      const s = clock.read(now);
      assert.ok(s.state === 'playing');
      if (i > 32) assert.ok(Math.abs(s.bpm - bpm) < 1);
      assert.ok(s.beat >= last);
      last = s.beat;
      assert.equal(clock.snapshot(now).receivedTicks, (i + 1) * batch);
    }
  }
});

test('repeated starts wait for F8 and a continuing clock cannot move Stop', () => {
  const clock = new MidiClock();
  for (let i = 0; i < 10; i++) {
    const now = i * 1000;
    send(clock, now, 0xfa);
    assert.equal(clock.snapshot(now).status, 'waiting');
    send(clock, now + 1, 0xf8);
    const first = clock.read(now + 1);
    assert.ok(first.state === 'playing' && first.beat === 0);
    ticks(clock, now + 21, 120, 25);
    const moving = clock.read(now + 522);
    send(clock, now + 523, 0xfc);
    ticks(clock, now + 545, 120, 21);
    const frozen = clock.read(now + 980);
    assert.ok(moving.state === 'playing' && frozen.state === 'stopped');
    assert.equal(frozen.beat, moving.beat);
  }
});

test('jitter and batches deliver each Arp sixteenth once on the shared beat grid', () => {
  for (const bpm of [60, 90, 120, 180]) for (const batch of [1, 4, 8]) {
    const clock = new MidiClock();
    const indices: number[] = [];
    const arp = new Arpeggiator('lower', {
      scheduleAudio: () => () => {}, playMidi: () => {},
    }, step => indices.push(step.index));
    arp.setArmed(true);
    arp.handleNotes([{ type: 'noteOn', voice: 'x', note: 60, window: 'lower', velocity: 90, timbre: 'harp' }]);
    const period = 2500 / bpm;
    let group = 0;
    for (let now = 0; now < period * 480; now += 3) {
      const at = group * batch * period + 4 * Math.sin(group * 2.75);
      if (now >= at) {
        if (!group) send(clock, now, 0xfa);
        clock.receive([{ at, bytes: Array(batch).fill(0xf8) }], now);
        group++;
      }
      const state = clock.read(now);
      arp.update(state, now);
      if (state.state === 'playing' && indices.length) {
        assert.ok(Math.abs((indices.at(-1)! / 4) - state.beat) < .28);
      }
    }
    assert.ok(indices.length >= 80);
    indices.forEach((value, i) => assert.ok(value === i, bpm + ' BPM, group ' + batch + ', step ' + i));
  }
});

test('phase relocks after abrupt tempo changes in eight-tick bursts', () => {
  const clock = new MidiClock();
  let time = 0;
  let index = 0;
  send(clock, time, 0xfa);
  for (const bpm of [120, 180, 60, 90, 120]) {
    for (let j = 0; j < 144; j += 8) {
      const now = time + Math.sin(j * 2.7) * 3;
      send(clock, now, ...Array(8).fill(0xf8));
      const s = clock.read(now);
      assert.ok(s.state === 'playing');
      if (j === 136) {
        assert.ok(Math.abs(s.bpm - bpm) < .5);
        assert.ok(Math.abs(s.beat * 24 - index) < .25);
      }
      time += 8 * 2500 / bpm;
      index += 8;
    }
  }
});

test('one missing F8 is reported as a long gap without fabricating a received tick', () => {
  const clock = new MidiClock();
  send(clock, 0, 0xfa);
  for (let i = 0; i < 96; i++) if (i !== 32) send(clock, i * 2500 / 120, 0xf8);
  const state = clock.snapshot(2000);
  assert.equal(state.longGaps, 1);
  assert.equal(state.receivedTicks, 95);
  assert.equal(state.bpm, 120);
  assert.equal(state.status, 'playing');
});
