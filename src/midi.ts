import { PLAYING_WINDOWS, type NoteEvent, type PlayingWindow } from './instrument.ts';

export type MidiRoute = {
  id: string;
  channel: number;
  send: (bytes: number[]) => void;
};

const parts = [...PLAYING_WINDOWS, 'pads'] as const;
export type Part = typeof parts[number];
type MidiEvent = NoteEvent | { window: 'pads'; voice: string; note: number; type: 'noteOn' | 'noteOff'; velocity: number };
type RoutedVoice = { window: Part; route: MidiRoute; note: number; velocity: number };
const keyOf = ({ route, note }: RoutedVoice) => JSON.stringify([route.id, route.channel, note]);

export class MidiOutput {
  private routes: Partial<Record<Part, MidiRoute>> = {};
  private bent = new Set<Part>();
  private voices = new Map<string, RoutedVoice>();
  private readonly onError: (id: string) => void;

  constructor(onError: (id: string) => void = () => {}) {
    this.onError = onError;
  }

  get hasPadRoute() { return !!this.routes.pads; }

  setRoute(window: PlayingWindow, route?: MidiRoute): void {
    this.setRoutes({ ...this.routes, [window]: route });
  }

  setRoutes(routes: Partial<Record<Part, MidiRoute>>): void {
    const changed = parts.filter(window =>
      this.routes[window]?.id !== routes[window]?.id || this.routes[window]?.channel !== routes[window]?.channel);
    for (const part of changed) this.center(part);
    this.routes = { ...routes };
    if (!changed.length) return;
    const nextVoices = new Map(this.voices);
    for (const [voice, value] of nextVoices) {
      if (changed.includes(value.window)) nextVoices.delete(voice);
    }
    this.reconcile(nextVoices);
  }

  play(events: readonly MidiEvent[]): void {
    if (!events.length) return;
    const next = new Map(this.voices);
    for (const event of events) {
      const voice = event.window + ':' + event.voice;
      const route = this.routes[event.window];
      if (event.type === 'noteOff') {
        if (next.get(voice)?.note === event.note) next.delete(voice);
      } else if (route) {
        next.set(voice, { window: event.window, route, note: event.note, velocity: event.velocity });
      }
    }
    this.reconcile(next);
  }

  bend(part: Part, value: number): void {
    const route = this.routes[part];
    if (!route) return;
    const raw = Math.max(0, Math.min(16383, Math.round(8192 + value * 8192)));
    try {
      route.send([0xe0 + route.channel - 1, raw & 127, raw >> 7]);
      if (raw === 8192) this.bent.delete(part);
      else this.bent.add(part);
    } catch { this.onError(route.id); }
  }

  private center(part: Part): void {
    if (this.bent.delete(part)) this.bend(part, 0);
  }

  silence(): void {
    for (const part of this.bent) this.center(part);
    this.reconcile(new Map());
  }

  private reconcile(next: Map<string, RoutedVoice>): void {
    const before = this.byDestination(this.voices);
    const after = this.byDestination(next);
    const failed = new Set<string>();
    const active = new Map(before);
    const send = (voice: RoutedVoice, on: boolean) => {
      if (failed.has(voice.route.id)) return;
      const status = (on ? 0x90 : 0x80) + voice.route.channel - 1;
      try {
        voice.route.send([status, voice.note, on ? voice.velocity : 0]);
        if (on) active.set(keyOf(voice), voice);
        else active.delete(keyOf(voice));
      } catch {
        failed.add(voice.route.id);
      }
    };
    for (const [key, voice] of before) {
      if (!after.has(key)) send(voice, false);
    }
    for (const [key, voice] of after) {
      if (!before.has(key)) send(voice, true);
    }
    this.voices = next;
    for (const id of failed) {
      for (const voice of active.values()) {
        if (voice.route.id !== id) continue;
        try {
          voice.route.send([0x80 + voice.route.channel - 1, voice.note, 0]);
        } catch {
          // A removed endpoint cannot receive releases.
        }
      }
      for (const [voice, value] of this.voices) {
        if (value.route.id === id) this.voices.delete(voice);
      }
      for (const window of parts) {
        if (this.routes[window]?.id === id) this.routes[window] = undefined;
      }
      this.onError(id);
    }
  }

  private byDestination(voices: ReadonlyMap<string, RoutedVoice>): Map<string, RoutedVoice> {
    const destinations = new Map<string, RoutedVoice>();
    for (const voice of voices.values()) {
      const key = keyOf(voice);
      if (!destinations.has(key)) destinations.set(key, voice);
    }
    return destinations;
  }
}
