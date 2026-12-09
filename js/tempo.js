// Tempo maths. Pure functions, no DOM or audio, so they can be tested in Node.
//
// Rule from the plan: tempo matching is by REPITCH, never time-stretch.
// A pad reaches a new tempo by changing its playback rate, so speed and
// pitch move together, like speeding up vinyl.

export const BEATS_PER_BAR = 4;
export const LOOP_LENGTHS = [
  { bars: 4, label: '4' },
  { bars: 2, label: '2' },
  { bars: 1, label: '1' },
  { bars: 0.5, label: '1/2' },
  { bars: 0.25, label: '1/4' },
];
export const TEMPO_MODES = ['free', 'sync', 'glide'];
export const MIN_BPM = 30;
export const MAX_BPM = 300;

export function clampBpm(bpm) {
  if (!Number.isFinite(bpm)) return 120;
  return Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));
}

/** Length of one bar, in seconds, at the given BPM. */
export function barSeconds(bpm, beatsPerBar = BEATS_PER_BAR) {
  return (beatsPerBar * 60) / clampBpm(bpm);
}

/** Playback rate a pad needs to reach the project tempo by repitch. */
export function tempoRate(padBpm, projectBpm, mode) {
  if (mode === 'free') return 1;
  return clampBpm(projectBpm) / clampBpm(padBpm);
}

/** Frequency ratio for a pitch offset in semitones. */
export function semitonesToRatio(semitones) {
  return Math.pow(2, semitones / 12);
}

/**
 * Where the loop ends when a loop-length button is pressed: the loop locks
 * to that many bars from the start handle, measured at the pad's own BPM
 * (in sample time, before any repitch).
 */
export function loopEndFor(start, bars, padBpm, duration) {
  const end = start + bars * barSeconds(padBpm);
  return Math.min(duration, end);
}

/**
 * Guess a pad's BPM from the length of its selection, assuming the selection
 * is a whole number of 4/4 bars (or a half / quarter bar). Picks the bar count
 * whose tempo lands in a musical range and sits closest to ~110 BPM.
 */
export function guessBpm(durationSec, { min = 70, max = 180, centre = 110 } = {}) {
  if (!(durationSec > 0)) return 120;
  const barCounts = [0.25, 0.5, 1, 2, 3, 4, 6, 8, 12, 16, 32, 64];
  let best = null;
  for (const bars of barCounts) {
    const bpm = (bars * BEATS_PER_BAR * 60) / durationSec;
    if (bpm < min || bpm > max) continue;
    const score = Math.abs(Math.log(bpm / centre));
    if (!best || score < best.score) best = { bpm, score };
  }
  if (!best) {
    // Nothing fits: fall back to treating the whole thing as one bar.
    return Math.round(clampBpm((BEATS_PER_BAR * 60) / durationSec) * 10) / 10;
  }
  return Math.round(best.bpm * 10) / 10;
}

/**
 * Glide state: eases a pad's rate from `from` to `to`, starting at time `t0`
 * and lasting `dur` seconds (a few bars at the project tempo). Linear in rate,
 * matching the Web Audio linearRampToValueAtTime the engine schedules.
 */
export function glideRateAt(glide, t) {
  if (!glide) return 1;
  if (glide.dur <= 0 || t >= glide.t0 + glide.dur) return glide.to;
  if (t <= glide.t0) return glide.from;
  const k = (t - glide.t0) / glide.dur;
  return glide.from + (glide.to - glide.from) * k;
}

/** Tap tempo: call tap(timeInSeconds) on each tap; returns a BPM once there are two taps. */
export class TapTempo {
  constructor({ resetAfter = 2, keep = 5 } = {}) {
    this.resetAfter = resetAfter;
    this.keep = keep;
    this.times = [];
  }
  tap(t) {
    const last = this.times[this.times.length - 1];
    if (last !== undefined && t - last > this.resetAfter) this.times = [];
    this.times.push(t);
    if (this.times.length > this.keep) this.times.shift();
    if (this.times.length < 2) return null;
    const span = this.times[this.times.length - 1] - this.times[0];
    const beat = span / (this.times.length - 1);
    return Math.round(clampBpm(60 / beat) * 10) / 10;
  }
  reset() {
    this.times = [];
  }
}
