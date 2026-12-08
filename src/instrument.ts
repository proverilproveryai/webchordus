export const MODES = {
  ionian: { label: 'Ионийский (мажор)', intervals: [0, 2, 4, 5, 7, 9, 11] },
  dorian: { label: 'Дорийский', intervals: [0, 2, 3, 5, 7, 9, 10] },
  phrygian: { label: 'Фригийский', intervals: [0, 1, 3, 5, 7, 8, 10] },
  lydian: { label: 'Лидийский', intervals: [0, 2, 4, 6, 7, 9, 11] },
  mixolydian: { label: 'Миксолидийский', intervals: [0, 2, 4, 5, 7, 9, 10] },
  aeolian: { label: 'Эолийский (минор)', intervals: [0, 2, 3, 5, 7, 8, 10] },
  locrian: { label: 'Локрийский', intervals: [0, 1, 3, 5, 6, 8, 10] },
} as const;
export type ScaleMode = keyof typeof MODES;

const COLUMN_DEGREES = [3, 0, 4, 1, 5, 2, 6] as const;

export function scaleRoots(tonic: number, mode: ScaleMode): number[] {
  return COLUMN_DEGREES.map(degree => (tonic + MODES[mode].intervals[degree]) % 12);
}

const DEFAULT_ROOTS = scaleRoots(0, 'ionian');

export const ROWS = [
  { label: 'Maj', mask: 1 },
  { label: 'Min', mask: 2 },
  { label: '7', mask: 4 },
] as const;

export const CHORDS = {
  1: { suffix: '', offsets: [0, 4, 7, 12] },
  2: { suffix: 'm', offsets: [0, 3, 7, 12] },
  3: { suffix: 'dim', offsets: [0, 3, 6, 12] },
  4: { suffix: '7', offsets: [0, 4, 10, 7] },
  5: { suffix: 'maj7', offsets: [0, 4, 11, 7] },
  6: { suffix: 'm7', offsets: [0, 3, 10, 7] },
  7: { suffix: 'aug', offsets: [0, 4, 8, 12] },
} as const;

const PITCH_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

export const STRING_COUNT = 12;
export const nameOfPitch = (note: number) => PITCH_NAMES[note % 12];

export type ChordMask = keyof typeof CHORDS;
export type RowMask = (typeof ROWS)[number]['mask'];
export const PLAYING_WINDOWS = ['upper', 'lower'] as const;
export type PlayingWindow = (typeof PLAYING_WINDOWS)[number];
export type ModuleKind = 'chord' | 'harp' | 'pulse';
export const DEFAULT_VELOCITY = 90;

export type NoteEvent = {
  voice: string;
  window: PlayingWindow;
  note: number;
} & (
  | { type: 'noteOn'; timbre: 'chord' | 'harp'; velocity: number }
  | { type: 'noteOff' }
);

export type Harmony = {
  column: number;
  mask: ChordMask;
  sharp: boolean;
  slash: number | null;
  label: string;
  chord: readonly number[];
  harp: readonly number[];
};

type Control = { kind: 'chord'; column: number; row: RowMask } | { kind: 'sharp' };
type StringVoice = { string: number; note: number };
export type PlayingInput =
  | { type: 'down'; id: string; control: Control }
  | { type: 'string'; id: string; string: number }
  | { type: 'up'; id: string }
  | { type: 'hold'; enabled: boolean }
  | { type: 'silence' };

export function resolveHarmony(
  column: number, mask: ChordMask, sharp: boolean, slash: number | null, roots: readonly number[] = DEFAULT_ROOTS,
): Harmony {
  const root = roots[column] + Number(sharp);
  const bass = slash === null ? root : roots[slash] + Number(sharp);
  const { suffix, offsets } = CHORDS[mask];
  const relative = [bass, ...offsets.slice(1).map(offset => root + offset)];
  const chord = relative.map(note => 48 + note);
  const harp = Array.from({ length: STRING_COUNT }, (_, index) =>
    60 + relative[index % 3] + Math.floor(index / 3) * 12);
  const label = nameOfPitch(root) + suffix + (slash === null ? '' : '/' + nameOfPitch(bass));
  return { column, mask, sharp, slash, label, chord, harp };
}

export class SharedHarmony {
  current = resolveHarmony(1, 1, false, null);
  private columnRoots: readonly number[] = DEFAULT_ROOTS;

  get roots(): readonly number[] {
    return this.columnRoots;
  }

  setScale(tonic: number, mode: ScaleMode): void {
    this.columnRoots = scaleRoots(tonic, mode);
    const { column, mask, sharp, slash } = this.current;
    this.select(column, mask, sharp, slash);
  }

  select(column: number, mask: ChordMask, sharp: boolean, slash: number | null): void {
    this.current = resolveHarmony(column, mask, sharp, slash, this.columnRoots);
  }
}

export class Instrument {
  hold = false;
  readonly chordSettings = { octave: 0, velocity: DEFAULT_VELOCITY, inversion: 0, spread: 0 };
  readonly harpSettings = { octave: 0, velocity: DEFAULT_VELOCITY, octaves: 4, order: 0 };
  private controls = new Map<string, Control>();
  private strings = new Map<string, StringVoice>();
  private chord: readonly number[] = [];
  private rootColumn: number | null = null;
  private readonly window: PlayingWindow;
  private readonly shared: SharedHarmony;

  constructor(window: PlayingWindow, shared = new SharedHarmony()) {
    this.window = window;
    this.shared = shared;
  }

  get harmony(): Harmony {
    return this.shared.current;
  }

  get roots(): readonly number[] {
    return this.shared.roots;
  }

  get soundingChord(): readonly number[] {
    return this.chord;
  }

  harpNote(string: number): number | undefined {
    const { octave, octaves, order } = this.harpSettings;
    if (string < 0 || string >= octaves * 3) return;
    const index = order === 0 ? string : Math.floor(string / 3) * 3 + 2 - string % 3;
    const note = this.harmony.harp[index];
    return note === undefined ? undefined : note + octave * 12;
  }

  hasStringVoice(id: string): boolean {
    return this.strings.has(id);
  }

  dispatch(input: PlayingInput): NoteEvent[] {
    const events: NoteEvent[] = [];
    switch (input.type) {
      case 'down':
        if (this.controls.has(input.id) || this.strings.has(input.id)) break;
        this.controls.set(input.id, input.control);
        if (input.control.kind === 'chord' && this.rootColumn === null) {
          this.rootColumn = input.control.column;
        }
        this.applyHarmony(events);
        break;
      case 'string': {
        const previous = this.strings.get(input.id);
        if (this.controls.has(input.id) || previous?.string === input.string) break;
        this.releaseString(input.id, events);
        const note = this.harpNote(input.string);
        if (note === undefined) break;
        this.strings.set(input.id, { string: input.string, note });
        events.push({
          type: 'noteOn', window: this.window, voice: input.id, note,
          timbre: 'harp', velocity: this.harpSettings.velocity,
        });
        break;
      }
      case 'up':
        this.releaseString(input.id, events);
        if (!this.controls.delete(input.id)) break;
        if (!this.hasChordButton(this.rootColumn)) this.rootColumn = null;
        if (!this.hold && !this.hasChordButton()) this.setChord([], events);
        break;
      case 'hold':
        this.hold = input.enabled;
        if (!this.hold) {
          for (const [id, control] of this.controls) {
            if (control.kind === 'chord') this.controls.delete(id);
          }
          this.rootColumn = null;
          this.setChord([], events);
        }
        break;
      case 'silence':
        this.hold = false;
        this.controls.clear();
        this.rootColumn = null;
        this.setChord([], events);
        for (const id of this.strings.keys()) this.releaseString(id, events);
        break;
    }
    return events;
  }

  private hasChordButton(column?: number | null): boolean {
    for (const control of this.controls.values()) {
      if (control.kind === 'chord' && (column === undefined || control.column === column)) return true;
    }
    return false;
  }

  private applyHarmony(events: NoteEvent[]): void {
    if (this.rootColumn === null) return;
    let mask = 0;
    let sharp = false;
    let slash: number | null = null;
    for (const control of this.controls.values()) {
      if (control.kind === 'sharp') sharp = true;
      else if (control.column === this.rootColumn) mask |= control.row;
      else if (slash === null || control.column > slash) slash = control.column;
    }
    if (!mask) return;
    this.shared.select(this.rootColumn, mask as ChordMask, sharp, slash);
    this.setChord(this.chordNotes(), events);
  }

  private chordNotes(): number[] {
    const { octave, inversion, spread } = this.chordSettings;
    const notes = this.harmony.chord.map(note => note + octave * 12);
    if (inversion > 0) {
      notes.sort((a, b) => a - b);
      notes.push(...notes.splice(0, inversion).map(note => note + 12));
      notes.sort((a, b) => a - b);
    }
    if (spread > 0) {
      const highest = notes.lastIndexOf(Math.max(...notes));
      notes[highest] += 12;
    }
    return notes;
  }

  private setChord(next: readonly number[], events: NoteEvent[]): void {
    this.chord.forEach((note, slot) => {
      if (next[slot] !== note) events.push({ type: 'noteOff', window: this.window, voice: String(slot), note });
    });
    next.forEach((note, slot) => {
      if (this.chord[slot] !== note) {
        events.push({
          type: 'noteOn', window: this.window, voice: String(slot), note,
          timbre: 'chord', velocity: this.chordSettings.velocity,
        });
      }
    });
    this.chord = next;
  }

  private releaseString(id: string, events: NoteEvent[]): void {
    const voice = this.strings.get(id);
    if (!voice) return;
    this.strings.delete(id);
    events.push({ type: 'noteOff', window: this.window, voice: id, note: voice.note });
  }
}
