import type { TransportSnapshot } from './transport.ts';

export type ClockPacket = { at: number; bytes: readonly number[] };

const TICKS_PER_QUARTER = 24;
const TIMING_WINDOW = 24;

export class MidiClock {
  private intervals: number[] = [];
  private times: number[] = [];
  private period = 2500 / 120;
  private estimate: number | null = null;
  private anchor?: number;
  private revision = 0;
  private floorBeat = 0;
  private stopped = false;

  // Fit tick time against tick index. Batches can have identical timestamps.
  // A persistent tempo change shortens the fitting window, not the tick count.
  private track(at: number) {
    const times = this.times;
    times.push(at);
    if (times.length > TIMING_WINDOW + 1) times.shift();
    const slope = (n: number) => {
      const first = times.length - n;
      const center = (n - 1) / 2;
      let sum = 0;
      for (let i = 0; i < n; i++) sum += (i - center) * (times[first + i] - at);
      return sum * 12 / (n * (n * n - 1));
    };
    if (times.length < 4) return;
    if (times.length >= 12) {
      const recent = slope(8);
      if (Math.abs(recent - this.period) > this.period * .1 &&
          Math.abs(slope(5) - recent) < recent * .08) times.splice(0, times.length - 8);
    }
    const interval = slope(times.length);
    if (interval < 5 || interval > 250) return;
    this.period = this.estimate === null ? interval : this.period + (interval - this.period) * .32;
    this.estimate = Math.round(25000 / this.period) / 10;
  }

  read(now: number): TransportSnapshot {
    this.expire(now);
    if (this.lost) return { state: 'lost' };
    if (!this.playing && !this.stopped && this.lastSignal === undefined) return { state: 'waiting' };
    const running = this.playing && this.anchor !== undefined;
    // Do not free-run across a dropped connection or step backwards on jitter.
    const fraction = running ? Math.min(1.25, Math.max(0, (now - this.anchor!) / this.period)) : 0;
    this.floorBeat = Math.max(this.floorBeat, (this.currentTick + fraction) / TICKS_PER_QUARTER);
    return { state: running ? 'playing' : 'stopped', beat: this.floorBeat,
      revision: this.revision, bpm: this.estimate ?? 120 };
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
      phase: this.currentTick % TICKS_PER_QUARTER / TICKS_PER_QUARTER,
      quarter: Math.floor(this.currentTick / TICKS_PER_QUARTER) + 1,
      status: this.lost ? 'lost' : this.playing ? 'playing' : this.lastSignal === undefined && !this.stopped ? 'waiting' : 'stopped',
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
    this.floorBeat = this.nextTick / TICKS_PER_QUARTER;
    this.revision++;
    this.lastSignal = receivedAt;
  }

  private tick(at: number, receivedAt: number): void {
    this.track(at);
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
      if (this.anchor === undefined) this.anchor = receivedAt;
      else {
        const predicted = this.anchor + this.period;
        const error = at - predicted;
        this.anchor = Math.abs(error) > 2 * this.period ? at : predicted + error * .22;
      }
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
    this.estimate = null;
    this.times = [];
    this.intervals = [];
  }
}
