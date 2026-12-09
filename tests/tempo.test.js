import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barSeconds, tempoRate, semitonesToRatio, loopEndFor, guessBpm, glideRateAt, TapTempo } from '../js/tempo.js';

test('bar length at 120 BPM is 2 seconds', () => {
  assert.equal(barSeconds(120), 2);
  assert.equal(barSeconds(60), 4);
});

test('tempo rate: free ignores project tempo, sync/glide repitch to it', () => {
  assert.equal(tempoRate(100, 120, 'free'), 1);
  assert.equal(tempoRate(100, 120, 'sync'), 1.2);
  assert.equal(tempoRate(120, 90, 'glide'), 0.75);
});

test('semitones to ratio', () => {
  assert.equal(semitonesToRatio(12), 2);
  assert.equal(semitonesToRatio(-12), 0.5);
  assert.equal(semitonesToRatio(0), 1);
});

test('loop length locks from the start handle at the pad BPM', () => {
  assert.equal(loopEndFor(1, 1, 120, 30), 3); // 1 bar at 120 = 2s
  assert.equal(loopEndFor(0, 0.25, 120, 30), 0.5);
  assert.equal(loopEndFor(0, 4, 120, 5), 5); // clamped to sample length
});

test('guessBpm finds whole-bar tempos', () => {
  assert.equal(guessBpm(2), 120); // 1 bar at 120
  assert.equal(guessBpm(8), 120); // 4 bars at 120
  assert.equal(guessBpm(60 / 90 * 4 * 2), 90); // 2 bars at 90
  assert.equal(guessBpm(0), 120);
});

test('glide eases linearly from its own tempo to the project tempo', () => {
  const g = { from: 1, to: 1.2, t0: 10, dur: 4 };
  assert.equal(glideRateAt(g, 5), 1);
  assert.ok(Math.abs(glideRateAt(g, 12) - 1.1) < 1e-9);
  assert.equal(glideRateAt(g, 20), 1.2);
});

test('tap tempo averages taps and resets after a pause', () => {
  const t = new TapTempo();
  assert.equal(t.tap(0), null);
  assert.equal(t.tap(0.5), 120);
  assert.equal(t.tap(1.0), 120);
  assert.equal(t.tap(10), null); // long gap resets
  assert.equal(t.tap(11), 60);
});
