import type { TransportSnapshot } from './transport.ts';

export type ClockPacket = { at: number; bytes: readonly number[] };

const TICKS_PER_QUARTER = 24;
const TIMING_WINDOW = 24;

export class MidiClock {
  private intervals: number[] = [];
  private times: { at: number; tick: number }[] = [];
  private phaseTick = 0;
  private rate = 120 / 2500;
  private phaseError: number | null = null;
  private period = 2500 / 120;
  private estimate: number | null = null;
  private anchor?: number;
  private revision = 0;
  private floorBeat = 0;
  private stopped = false;

  // Treat a burst as one timing observation but count every F8. Median
  // slopes over wider baselines tolerate isolated delayed packets.
  private track(at: number) {
    const times = this.times;
    const tick = this.receivedTicks;
    if (times.length && at - times.at(-1)!.at < 3) return false;
    times.push({ at, tick });
    if (times.length > 33) times.shift();
    if (times.length < 4) return true;
    const medianSlope = (window: number) => {
      const first = Math.max(0, times.length - window);
      const span = Math.max(1, Math.floor((times.length - first) / 3));
      const slopes: number[] = [];
      for (let i = first; i < times.length - span; i++) {
        for (let j = i + span; j < times.length; j++) {
          slopes.push((times[j].at - times[i].at) / (times[j].tick - times[i].tick));
        }
      }
      slopes.sort((a, b) => a - b);
      return slopes[Math.floor(slopes.length / 2)];
    };
    const recent = medianSlope(9);
    const change = times.length >= 9 && Math.abs(recent - this.period) > this.period * .12 &&
      Math.abs(medianSlope(5) - recent) < recent * .06;
    if (change) times.splice(0, times.length - 6);
    const interval = medianSlope(33);
    if (interval >= 5 && interval <= 250) {
      const gain = this.estimate === null ? 1 : change || times.length < 12 ? .55 : .18;
      this.period += (interval - this.period) * gain;
      this.estimate = Math.round(25000 / this.period) / 10;
    }
    return true;
  }

  read(now: number): TransportSnapshot & { gridGraceMs?: number } {
    this.expire(now);
    if (this.lost) return { state: 'lost' };
    if (!this.playing && !this.stopped && this.lastSignal === undefined) return { state: 'waiting' };
    const running = this.playing && this.anchor !== undefined;
    // Do not free-run across a dropped connection or step backwards on jitter.
    if (running) {
      const phase = this.phaseTick + (now - this.anchor!) * this.rate;
      this.floorBeat = Math.max(this.floorBeat, Math.min(this.currentTick + 2, phase) / TICKS_PER_QUARTER);
    }
    return { state: running ? 'playing' : 'stopped', beat: this.floorBeat,
      gridGraceMs: 8, revision: this.revision, bpm: this.estimate ?? 120 };
  }

  private previousTick?: number;
  private lastSignal?: number;
  private positionBytes?: number[];
  private nextTick = 0;
  private currentTick = 0;
  private receivedTicks = 0;
  private longGaps = 0;
  private playing = false;
  private lost = false;

  receive(packets: readonly ClockPacket[], receivedAt: number): void {
    const first = packets[0]?.at;
    const last = packets.at(-1)?.at;
    const span = first !== undefined && last !== undefined ? last - first : 0;
    this.expire(receivedAt - (Number.isFinite(span) ? Math.max(0, span) : 0));
    for (const packet of packets) {
      if (!Number.isFinite(packet.at)) continue;
      for (const byte of packet.bytes) {
        switch (byte) {
          case 0xf8:
            this.tick(packet.at, receivedAt);
            break;
          case 0xfa:
            this.nextTick = this.currentTick = 0;
            this.start(receivedAt);
            break;
          case 0xfb:
            this.start(receivedAt);
            break;
          case 0xfc:
            this.playing = false;
            this.stopped = true;
            this.anchor = undefined;
            this.phaseError = null;
            break;
          default:
            if (byte === 0xf2) this.positionBytes = [];
            else if (byte < 0x80 && this.positionBytes) this.songPosition(byte);
            else if (byte >= 0x80 && byte < 0xf8) this.positionBytes = undefined;
        }
      }
    }
  }

  snapshot(now: number) {
    this.expire(now);
    const mean = this.intervals.length >= 3
      ? this.intervals.reduce((sum, interval) => sum + interval, 0) / this.intervals.length
      : undefined;
    const jitter = mean === undefined ? null : Math.sqrt(
      this.intervals.reduce((sum, interval) => sum + (interval - mean) ** 2, 0) / this.intervals.length,
    );
    return {
      bpm: this.estimate,
      phaseError: this.phaseError,
      phase: this.currentTick % TICKS_PER_QUARTER / TICKS_PER_QUARTER,
      quarter: Math.floor(this.currentTick / TICKS_PER_QUARTER) + 1,
      status: this.lost ? 'lost' : this.playing ? (this.anchor === undefined ? 'waiting' : 'playing') :
        this.lastSignal === undefined && !this.stopped ? 'waiting' : 'stopped',
      receivedTicks: this.receivedTicks,
      longGaps: this.longGaps,
      jitter,
    } as const;
  }

  private songPosition(byte: number): void {
    const bytes = this.positionBytes!;
    bytes.push(byte);
    if (bytes.length === 2) {
      this.nextTick = this.currentTick = (bytes[0] + bytes[1] * 128) * 6;
      this.positionBytes = undefined;
    }
  }

  private start(receivedAt: number): void {
    this.playing = true;
    this.lost = false;
    this.stopped = false;
    this.anchor = undefined;
    this.phaseError = null;
    this.floorBeat = this.nextTick / TICKS_PER_QUARTER;
    this.revision++;
    this.lastSignal = receivedAt;
  }

  private tick(at: number, receivedAt: number): void {
    const observation = this.track(at);
    const previous = this.previousTick;
    if (previous !== undefined && at > previous) {
      const interval = at - previous;
      if (this.intervals.length >= 6) {
        const ordered = [...this.intervals].sort((a, b) => a - b);
        const median = ordered[Math.floor(ordered.length / 2)];
        if (interval > median * 1.75) this.longGaps++;
      }
      this.intervals.push(interval);
      if (this.intervals.length > TIMING_WINDOW) this.intervals.shift();
    }
    if (previous === undefined || at >= previous) this.previousTick = at;
    this.lastSignal = receivedAt;
    this.lost = false;
    this.receivedTicks++;
    if (this.playing) {
      this.currentTick = this.nextTick++;
      if (this.anchor === undefined) {
        this.anchor = receivedAt;
        this.phaseTick = this.currentTick;
        this.rate = 1 / this.period;
      } else if (observation) {
        // Integrate using the old rate first. Correct frequency, never jump
        // the grid across a step already queued by the scheduler.
        this.phaseTick = Math.min(this.currentTick + 1, this.phaseTick + (receivedAt - this.anchor) * this.rate);
        this.anchor = receivedAt;
        const error = this.currentTick - this.phaseTick + (receivedAt - at) * this.rate;
        this.phaseError = -error * this.period;
        const span = this.receivedTicks - 1 - (this.times.at(-2)?.tick ?? 0);
        // Spread the correction across coalesced ticks without waiting a
        // full quarter for each small adjustment on sparse packet streams.
        const correction = Math.max(-.25, Math.min(.25, error * .18 / Math.sqrt(Math.max(1, span))));
        this.rate = (1 + correction) / this.period;
      } else this.phaseError = null;
    }
  }

  private expire(now: number): void {
    if (this.lastSignal === undefined || now - this.lastSignal <= 500) return;
    this.lost = this.playing;
    this.playing = false;
    this.previousTick = this.lastSignal = undefined;
    this.positionBytes = undefined;
    if (this.lost) this.currentTick = this.nextTick = 0;
    this.anchor = undefined;
    this.phaseError = null;
    this.estimate = null;
    this.times = [];
    this.intervals = [];
  }
}
