import type { InternalTransport } from './transport.ts';
import type { TransportEvent } from './internal-clock-ui.ts';

export type SyncOutput = Pick<MIDIOutput, 'id' | 'send'> & { clear?: () => void; state?: string };
export type SyncFlags = { clock: boolean; transport: boolean };
type Target = SyncFlags & { port: SyncOutput; next: number };

// Only Clock uses future timestamps. Musical gestures and transport go out immediately.
export class MidiMaster {
  private targets = new Map<string, Target>();
  private source: InternalTransport;
  private failed: (id: string) => void;

  private sent?: (id: string, status: number) => void;

  constructor(source: InternalTransport, failed: (id: string) => void, sent?: (id: string, status: number) => void) {
    this.sent = sent;
    this.source = source;
    this.failed = failed;
  }

  private send(t: Target, status: number, at?: number) {
    t.port.send([status], at);
    this.sent?.(t.port.id, status);
  }

  get active() {
    return Array.from(this.targets.values()).some(t => t.clock);
  }

  private deliver(t: Target, action: () => void) {
    try { action(); }
    catch {
      this.targets.delete(t.port.id);
      this.failed(t.port.id);
    }
  }

  configure(ports: SyncOutput[], flags: Map<string, SyncFlags>, now: number) {
    const s = this.source.read(now);
    for (const [id, t] of this.targets) {
      const choice = flags.get(id);
      const same = ports.includes(t.port);
      if (same && choice?.clock === t.clock && choice.transport === t.transport) continue;
      if (same && t.clock && choice?.clock) {
        if (s.state === 'playing' && t.transport && !choice.transport)
          this.deliver(t, () => this.send(t, 0xfc));
        t.transport = choice.transport;
        continue;
      }
      this.targets.delete(id);
      this.deliver(t, () => {
        if (t.clock) t.port.clear?.();
        if (s.state === 'playing' && t.port.state !== 'disconnected' && t.transport && (!same || !choice?.transport)) this.send(t, 0xfc);
      });
    }
    for (const port of ports) {
      const f = flags.get(port.id);
      if (!f || (!f.clock && !f.transport) || this.targets.has(port.id)) continue;
      this.targets.set(port.id, { port, ...f, next: Math.ceil(s.beat * 24) });
    }
  }

  change(event: TransportEvent, now: number) {
    const s = this.source.read(now);
    for (const t of this.targets.values()) this.deliver(t, () => {
      if (t.clock && (event === 'stop' || event === 'tempo')) t.port.clear?.();
      if (t.port.state !== 'disconnected' && t.transport && event !== 'tempo') {
        this.send(t, event === 'start' ? 0xfa : event === 'continue' ? 0xfb : 0xfc);
      }
      // A tick already due at the exact tempo/stop boundary belongs to the old grid.
      if (event === 'start') t.next = 0;
      else if (event !== 'continue') {
        const tick = s.beat * 24;
        t.next = t.next > tick ? Math.floor(tick) + 1 : Math.ceil(tick);
      }
    });
  }

  pump(now: number) {
    const s = this.source.read(now);
    if (s.state !== 'playing') return 10;
    let delay = 10;
    const tick = s.beat * 24;
    const period = 60000 / (24 * s.bpm);
    for (const t of this.targets.values()) {
      if (!t.clock) continue;
      this.deliver(t, () => {
        // Absolute tick numbers prevent cumulative rounding drift. Never burst a stale backlog.
        if (t.next < tick - 1) t.next = Math.ceil(tick);
        // A port without clear() cannot safely cancel future timestamps.
        const horizon = t.port.clear ? 45 : 0;
        while ((t.next - tick) * period <= horizon) {
          this.send(t, 0xf8, Math.max(now, now + (t.next - tick) * period));
          t.next++;
        }
        if (!horizon) delay = Math.min(delay, (t.next - tick) * period);
      });
    }
    return Math.max(1, delay);
  }
}
