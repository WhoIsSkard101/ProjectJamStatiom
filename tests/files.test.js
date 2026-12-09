import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeWav } from '../js/wav.js';
import { packProject, unpackProject } from '../js/projectfile.js';
import { defaultProject, normaliseProject } from '../js/state.js';

test('WAV header and samples', () => {
  const l = new Float32Array([0, 1, -1, 0.5]);
  const r = new Float32Array([0, -1, 1, 2]); // 2 clips to 1
  const buf = encodeWav([l, r], 48000);
  const v = new DataView(buf);
  const str = (o) => String.fromCharCode(...new Uint8Array(buf, o, 4));
  assert.equal(str(0), 'RIFF');
  assert.equal(str(8), 'WAVE');
  assert.equal(v.getUint16(22, true), 2);
  assert.equal(v.getUint32(24, true), 48000);
  assert.equal(v.getUint32(40, true), 16);
  assert.equal(buf.byteLength, 44 + 16);
  assert.equal(v.getInt16(44 + 4, true), 32767); // L[1]
  assert.equal(v.getInt16(44 + 6, true), -32768); // R[1]
  assert.equal(v.getInt16(44 + 14, true), 32767); // R[3] clipped
});

test('project file round-trips the project and the original sample bytes', () => {
  const project = defaultProject();
  project.name = 'TEST';
  project.pads[0] = { ...project.pads[0], alive: true, sampleId: 'abc', bpm: 93.5, tempoMode: 'glide' };
  const a = new Uint8Array([1, 2, 3, 4, 5]).buffer;
  const b = new Uint8Array([9, 8, 7]).buffer;
  const packed = packProject(project, [
    { id: 'abc', name: 'kick.wav', type: 'audio/wav', bytes: a },
    { id: 'def', name: 'loop.mp3', type: 'audio/mpeg', bytes: b },
  ]);
  const out = unpackProject(packed);
  assert.deepEqual(out.project, project);
  assert.deepEqual([...new Uint8Array(out.samples[0].bytes)], [1, 2, 3, 4, 5]);
  assert.deepEqual([...new Uint8Array(out.samples[1].bytes)], [9, 8, 7]);
  assert.equal(out.samples[1].name, 'loop.mp3');
});

test('unpack rejects other files', () => {
  assert.throws(() => unpackProject(new Uint8Array([0, 1, 2, 3, 0, 0, 0, 0]).buffer));
});

test('normaliseProject fills in missing pads and knobs', () => {
  const p = normaliseProject({ name: 'OLD', layout: 5, pads: [{ alive: true, knobs: { pitch: 3 } }] });
  assert.equal(p.layout, 4);
  assert.equal(p.pads.length, 8);
  assert.equal(p.pads[0].knobs.pitch, 3);
  assert.equal(p.pads[0].knobs.level, 1);
  assert.equal(p.pads[7].alive, false);
});
