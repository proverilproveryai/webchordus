import test from 'node:test';
import assert from 'node:assert/strict';
import { InternalTransport } from '../src/transport.ts';
import { MidiMaster } from '../src/midi-master.ts';
import { MidiOutput } from '../src/midi.ts';

function rig(canClear = true) {
  const source = new InternalTransport();
  const master = new MidiMaster(source, () => assert.fail('unexpected output failure'));
  const scheduled: number[] = [];
  const delivered: number[] = [];
  const transport: number[] = [];
  const output = {
    id: 'a', clear: canClear ? () => { scheduled.length = 0; } : undefined,
    send(bytes: number[], time?: number) {
      if (bytes[0] === 248) scheduled.push(time!);
      else transport.push(bytes[0]);
    },
  };
  const drain = (now: number) => {
    while (scheduled.length && scheduled[0] <= now) delivered.push(scheduled.shift()!);
  };
  const flags = new Map([['a', { clock: true, transport: true }]]);
  master.configure([output, output], flags, 0);
  return { source, master, scheduled, delivered, transport, drain, output, flags };
}

for (const bpm of [60, 90, 120, 180]) test('24 PPQN at ' + bpm + ' BPM without drift under irregular wakeups', () => {
  const { source, master, scheduled, delivered, transport, drain, output, flags } = rig();
  source.setTempo(bpm, 0);
  source.start(0);
  master.change('start', 0);
  for (let now = 0; now < 60000; now += 1 + (now * 7 + 11) % 35) {
    drain(now);
    master.configure([output], flags, now);
    master.pump(now);
  }
  drain(59999.999);
  source.stop(60000);
  master.change('stop', 60000);
  assert.equal(scheduled.length, 0);
  assert.equal(delivered.length, bpm * 24);
  delivered.forEach((time, i) => assert.ok(Math.abs(time - i * 60000 / (bpm * 24)) < 1e-6));
  assert.deepEqual(transport, [250, 252]);
});

test('tempo change cancels pending ticks, Continue preserves phase, Stop cancels future sends', () => {
  const { source, master, scheduled, transport, drain } = rig();
  source.start(0);
  master.change('start', 0);
  master.pump(0);
  drain(10);
  source.setTempo(60, 10);
  master.change('tempo', 10);
  master.pump(10);
  assert.ok(Math.abs(scheduled[0] - (1000/24 - 10)) < 1e-8);
  source.stop(15);
  master.change('stop', 15);
  master.pump(100);
  assert.deepEqual(scheduled, []);
  source.resume(115);
  master.change('continue', 115);
  master.pump(115);
  assert.ok(Math.abs(scheduled[0] - (1000/24 + 90)) < 1e-8);
  assert.deepEqual(transport, [250,252,251]);
});

test('no clear support never queues a future tick or flushes a backlog', () => {
  const { source, master, scheduled } = rig(false);
  source.start(0);
  master.change('start', 0);
  master.pump(0);
  master.pump(1);
  master.pump(2000);
  assert.deepEqual(scheduled, [undefined, undefined]);
});

test('three ports preserve velocity, re-routing centers pitch and releases old notes only', () => {
  const midi = new MidiOutput();
  const packets: [string, ...number[]][] = [];
  const route = (id: string, channel: number) => ({ id, channel, send: (bytes: number[]) => packets.push([id, ...bytes]) });
  const pads = route('a',1), upper = route('b',2), lower = route('c',3);
  midi.setRoutes({ pads, upper, lower });
  midi.play([
    { window: 'pads', voice: '1', note: 36, velocity: 127, type: 'noteOn' },
    { window: 'upper', voice: '1', note: 60, velocity: 89, type: 'noteOn', timbre: 'chord' },
    { window: 'lower', voice: '1', note: 60, velocity: 42, type: 'noteOn', timbre: 'harp' },
  ]);
  midi.bend('upper', 1);
  midi.setRoutes({ pads, upper: route('a',16), lower });
  assert.deepEqual(packets, [['a',144,36,127],['b',145,60,89],['c',146,60,42],
    ['b',225,127,127],['b',225,0,64],['b',129,60,0]]);
  midi.silence();
  assert.deepEqual(packets.slice(-2), [['a',128,36,0],['c',130,60,0]]);
});

test('tempo at an exact clock boundary never repeats the tick or resets unrelated ports', () => {
  const { source, master, scheduled, delivered, drain, output, flags } = rig();
  source.start(0);
  master.change('start', 0);
  master.pump(0);
  drain(0);
  source.setTempo(90, 0);
  master.change('tempo', 0);
  master.pump(0);
  flags.get('a')!.transport = false;
  master.configure([output], flags, 0);
  master.pump(0);
  assert.deepEqual(delivered, [0]);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0], 60000 / 2160);
});

test('rejected timestamp or clear preserves immediate clock and Stop', () => {
  for (const error of ['timestamp', 'clear']) {
    const { source, master, output } = rig();
    const sent: number[] = [];
    output.send = function(bytes, at) {
      if (error === 'timestamp' && arguments.length > 1) throw Error('unsupported');
      sent.push(bytes[0]);
    };
    output.clear = () => { throw Error('unsupported'); };
    source.start(0);
    master.change('start', 0);
    master.pump(0);
    source.stop(5);
    master.change('stop', 5);
    assert.equal(master.scheduled(output), false);
    assert.equal(sent.at(-1), 252);
    if (error === 'timestamp') assert.deepEqual(sent, [250, 248, 252]);
  }
});
