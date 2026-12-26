export type PlaybackLoop = { start: number; length: number };
export type BarTiming = { beat: number; revision: number; length: number; offset: number; signature: string };

export type TransportSnapshot =
  | { state: 'waiting' | 'lost' }
  | { state: 'stopped' | 'playing'; bpm: number; beat: number; revision: number; bars?: BarTiming; loop?: PlaybackLoop };

export interface TransportSource {
  read(now: number): TransportSnapshot;
}

export class InternalTransport implements TransportSource {
  private bpm = 120;
  private running = false;
  private anchorTime = 0;
  private anchorBeat = 0;
  private revision = 0;

  read(now: number) {
    return {
      state: this.running ? 'playing' as const : 'stopped' as const,
      bpm: this.bpm,
      beat: this.anchorBeat + (this.running ? (now - this.anchorTime) * this.bpm / 60_000 : 0),
      revision: this.revision,
    };
  }

  setTempo(bpm: number, now: number): void {
    this.anchorBeat = this.read(now).beat;
    this.anchorTime = now;
    this.bpm = bpm;
  }

  start(now: number): void {
    this.anchorTime = now;
    this.anchorBeat = 0;
    this.revision++;
    this.running = true;
  }

  resume(now: number): void {
    this.anchorTime = now;
    this.revision++;
    this.running = true;
  }

  stop(now: number): void {
    this.anchorBeat = this.read(now).beat;
    this.running = false;
  }
}
