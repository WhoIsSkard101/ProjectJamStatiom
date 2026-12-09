// Project model and app settings.

export const PAD_COUNT = 8; // a project always has 8 pad slots; the layout shows 3, 4, 6 or 8
export const LAYOUTS = [3, 4, 6, 8];

export const KNOBS = [
  { id: 'attack', label: 'ATTACK', min: 0, max: 2, def: 0.002, curve: 3, unit: 's' },
  { id: 'release', label: 'RELEASE', min: 0.005, max: 3, def: 0.06, curve: 3, unit: 's' },
  { id: 'pitch', label: 'PITCH', min: -12, max: 12, def: 0, unit: 'st', step: 0.1 },
  { id: 'filter', label: 'FILTER', min: -1, max: 1, def: 0, unit: 'filter' },
  { id: 'delay', label: 'DELAY', min: 0, max: 1, def: 0, unit: '%' },
  { id: 'level', label: 'LEVEL', min: 0, max: 1.5, def: 1, unit: 'db' },
];

export function defaultKnobs() {
  return Object.fromEntries(KNOBS.map((k) => [k.id, k.def]));
}

export function defaultPad(index) {
  return {
    index,
    alive: false,
    name: '',
    sampleId: null,
    bpm: 120,
    loop: false,
    tempoMode: 'free',
    start: 0,
    end: 0,
    loopBars: null,
    knobs: defaultKnobs(),
  };
}

export function defaultProject() {
  return {
    version: 1,
    name: 'UNTITLED JAM',
    layout: 4,
    projectBpm: 120,
    masterVolume: 0.8,
    pads: Array.from({ length: PAD_COUNT }, (_, i) => defaultPad(i)),
  };
}

/** Bring older or partial project data up to the current shape. */
export function normaliseProject(p) {
  const base = defaultProject();
  const out = { ...base, ...p };
  out.layout = LAYOUTS.includes(out.layout) ? out.layout : 4;
  out.pads = Array.from({ length: PAD_COUNT }, (_, i) => {
    const pad = { ...defaultPad(i), ...(p.pads?.[i] || {}) };
    pad.index = i;
    pad.knobs = { ...defaultKnobs(), ...(pad.knobs || {}) };
    return pad;
  });
  return out;
}

export const DEFAULT_SETTINGS = {
  theme: 'black76',
  pitchMode: 'keep-speed', // 'keep-speed' (pitch shifter) or 'vinyl' (pitch knob also changes speed)
  glideBars: 4,
  holdMs: 220, // press longer than this and the pad plays only while held
  latencyHint: 'interactive',
  overdubCompAuto: true,
  overdubCompMs: 0,
  sampleSource: 'files', // what the eject button opens: 'files' (phone file browser) or 'library'
  acceptAnyFile: false,
};

const SETTINGS_KEY = 'pjs.settings';

export function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/** Tiny event emitter used as the app's store. */
export class Emitter {
  constructor() {
    this.handlers = new Map();
  }
  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type).add(fn);
    return () => this.handlers.get(type).delete(fn);
  }
  emit(type, detail) {
    this.handlers.get(type)?.forEach((fn) => fn(detail));
  }
}
