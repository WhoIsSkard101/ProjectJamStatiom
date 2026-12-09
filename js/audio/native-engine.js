// Native audio engine adapter. When the app runs inside the Android app,
// `window.PJSNative` is the C++ Oboe/AAudio engine (android/app/src/main/cpp)
// and this file gives it the same interface as the Web Audio engine, so the
// rest of the UI doesn't care which one is playing.
//
// Samples are still decoded here (by the WebView, at the engine's sample rate)
// for the waveform display, and the PCM is handed to the native engine once.

import { tempoRate, semitonesToRatio, barSeconds } from '../tempo.js';

const CHUNK_FRAMES = 1 << 17; // 128k frames (512 KB) per bridge call
const TAKE_ID = '__take__';
const BURSTS = { interactive: 2, balanced: 4, playback: 8 };
const LOOPER_STATES = ['empty', 'recording', 'stopped', 'playing'];

export class NativeEngine {
  constructor(settings, bridge) {
    this.settings = settings;
    this.bridge = bridge;
    this.native = true;
    this.channels = [];
    this.projectBpm = 120;
    this.onPadState = () => {};
    this.uploaded = new Set();
    this.lastLevel = { rms: 0, peak: 0 };
    this.looper = null;
  }

  async init() {
    this.sampleRate = this.bridge.sampleRate() || 48000;
    // Decoding only (no audio output): an offline context at the engine's rate.
    this.decodeCtx = new OfflineAudioContext(2, 1, this.sampleRate);
    this.setLatencyHint(this.settings.latencyHint);
  }

  async resume() {}

  setLatencyHint(hint) {
    this.bridge.setBufferBursts(BURSTS[hint] || 2);
  }

  latencyInfo() {
    try {
      return JSON.parse(this.bridge.latencyInfo());
    } catch {
      return { running: false };
    }
  }

  latencyMs() {
    const i = this.latencyInfo();
    return i.running ? Math.round(i.latencyMs) : null;
  }

  latencyText() {
    const i = this.latencyInfo();
    if (!i.running) return 'NATIVE · AUDIO STOPPED';
    return `NATIVE ${i.api}${i.exclusive ? ' · EXCLUSIVE' : ''} · ${Math.round(i.latencyMs)} MS · ${i.buffer} FRAMES (${i.burst}/BURST) · ${i.sampleRate} HZ${i.xruns ? ` · ${i.xruns} GLITCHES` : ''}`;
  }

  setMasterVolume(v) {
    this.bridge.setMasterVolume(v);
  }

  setProjectBpm(bpm) {
    this.projectBpm = bpm;
    this.bridge.setProjectBpm(bpm);
    this.channels.forEach((ch) => ch?.onProjectTempoChange());
  }

  channel(index) {
    if (!this.channels[index]) this.channels[index] = new NativePadChannel(this, index);
    return this.channels[index];
  }

  async decode(bytes) {
    return this.decodeCtx.decodeAudioData(bytes.slice(0));
  }

  /** Hand a decoded sample to the native engine (once per sample id). */
  ensureSample(id, buffer) {
    if (!id || !buffer || this.uploaded.has(id)) return;
    if (!this.bridge.hasSample(id)) this.uploadPcm(id, buffer);
    this.uploaded.add(id);
  }

  uploadPcm(id, buffer) {
    const channels = Math.min(2, buffer.numberOfChannels);
    this.bridge.beginUpload(id, buffer.length, channels, buffer.sampleRate);
    for (let c = 0; c < channels; c++) {
      const data = buffer.getChannelData(c);
      for (let off = 0; off < data.length; off += CHUNK_FRAMES) {
        const n = Math.min(CHUNK_FRAMES, data.length - off);
        this.bridge.uploadChunk(id, c, off, floatsToBase64(data, off, n));
      }
    }
    this.bridge.endUpload(id);
  }

  stopAllPads() {
    this.channels.forEach((ch) => ch?.stop(0.03));
  }

  levels() {
    return this.lastLevel;
  }

  /** Plugins: built-ins are ported to C++; their JS definitions supply names and params. */
  createNativePlugin(def) {
    const handle = this.bridge.createPlugin(def.id);
    if (!handle) throw new Error(`${def.name} has no native version`);
    const bridge = this.bridge;
    const index = Object.fromEntries((def.params || []).map((p, i) => [p.id, i]));
    return {
      handle,
      setParam(id, v) {
        if (id in index) bridge.setPluginParam(handle, index[id], v);
      },
      dispose() {
        bridge.destroyPlugin(handle);
      },
    };
  }

  setInsertChain(instances) {
    this.bridge.setChain(instances.map((i) => i.handle).join(','));
  }

  exportTakeWav(name) {
    return this.bridge.exportTakeWav(name);
  }

  /** Read the engine's state; called once per animation frame. */
  poll() {
    let s;
    try {
      s = JSON.parse(this.bridge.state());
    } catch {
      return;
    }
    s.pads.forEach(([playing, pos], i) => this.channels[i]?.sync(!!playing, pos));
    this.lastLevel = { rms: s.level[0], peak: s.level[1] };
    this.looper?.sync(s.looper);
  }
}

export class NativePadChannel {
  constructor(engine, index) {
    this.engine = engine;
    this.bridge = engine.bridge;
    this.index = index;
    this.pad = null;
    this.buffer = null;
    this.glide = null; // kept for interface parity; glides run in the native engine
    this._playing = false;
    this._pos = -1;
    this._sentAt = 0;
  }

  get settings() {
    return this.engine.settings;
  }

  setPad(pad) {
    this.pad = pad;
    this.bridge.setPadRate(this.index, 1, 0);
    this.applyKnobs();
    this.sendRange();
    this.onTempoModeChange();
  }

  setBuffer(buffer, sampleId) {
    this.stop(0.01);
    this.buffer = buffer;
    if (buffer && sampleId) this.engine.ensureSample(sampleId, buffer);
    this.bridge.setPadSample(this.index, buffer && sampleId ? sampleId : '');
    this.sendRange();
  }

  sendRange() {
    if (!this.pad) return;
    const end = this.pad.end > this.pad.start ? this.pad.end : this.buffer ? this.buffer.duration : 0;
    this.bridge.setPadRange(this.index, this.pad.start, end, !!this.pad.loop);
  }

  // ---- Tempo: repitch toward the project tempo (the ramp runs natively) ----

  tempoTarget() {
    return tempoRate(this.pad.bpm, this.engine.projectBpm, this.pad.tempoMode);
  }

  sendRate() {
    if (!this.pad) return;
    const glide = this.pad.tempoMode === 'glide';
    const ramp = glide ? (this.settings.glideBars || 4) * barSeconds(this.engine.projectBpm) : 0.015;
    this.bridge.setPadRate(this.index, this.tempoTarget(), ramp);
  }

  onTempoModeChange() {
    this.sendRate();
  }

  onProjectTempoChange() {
    this.sendRate();
  }

  onPadBpmChange() {
    this.sendRate();
  }

  applyKnobs() {
    if (!this.pad) return;
    const k = this.pad.knobs;
    const vinyl = this.settings.pitchMode === 'vinyl';
    const ratio = semitonesToRatio(k.pitch);
    this.bridge.setPadKnobs(this.index, k.attack, k.release, vinyl ? 1 : ratio, k.filter, k.delay, k.level, vinyl ? ratio : 1);
  }

  // ---- Playing ----------------------------------------------------------------

  get playing() {
    return this._playing;
  }

  get isLooping() {
    return this._playing && !!this.pad?.loop;
  }

  trigger(opts = {}) {
    if (!this.buffer || !this.pad) return;
    this.sendRange();
    this.bridge.trigger(this.index, opts.offset ?? -1, !!opts.oneShot);
    this._sentAt = performance.now();
    this._pos = opts.offset ?? this.pad.start;
    this.setPlaying(true);
  }

  stop(releaseTime) {
    if (!this.pad) return;
    this.bridge.stopPad(this.index, Math.max(0.005, releaseTime ?? this.pad.knobs.release));
    this._sentAt = performance.now();
    this.setPlaying(false);
  }

  updateLoopPoints() {
    this.sendRange();
  }

  setLoopLive() {
    this.sendRange(); // the native engine changes a playing voice's loop flag in place
  }

  setPlaying(p) {
    if (p === this._playing) return;
    this._playing = p;
    this.engine.onPadState(this.index);
  }

  /** State from the engine. Ignored for a moment after a command so the UI doesn't flicker. */
  sync(playing, pos) {
    this._pos = pos;
    if (performance.now() - this._sentAt < 80) return;
    this.setPlaying(playing);
  }

  position() {
    return this._playing && this._pos >= 0 ? this._pos : null;
  }

  progress() {
    const pos = this.position();
    if (pos == null || !this.pad) return null;
    const start = this.pad.start;
    const end = this.pad.end > start ? this.pad.end : this.buffer?.duration || 0;
    return Math.max(0, Math.min(1, (pos - start) / Math.max(0.001, end - start)));
  }
}

export class NativeLooper {
  constructor(engine) {
    this.engine = engine;
    this.bridge = engine.bridge;
    engine.looper = this;
    this.state = 'empty';
    this.overdub = false;
    this.layers = 0;
    this.duration = 0;
    this.pos = 0;
    this.recSeconds = 0;
    this.onChange = () => {};
  }

  get take() {
    return this.duration > 0 ? true : null;
  }

  sync([state, overdub, pos, len, layers, rec]) {
    const next = LOOPER_STATES[state] || 'empty';
    const changed = next !== this.state || !!overdub !== this.overdub || layers !== this.layers || len !== this.duration;
    this.state = next;
    this.overdub = !!overdub;
    this.pos = pos;
    this.duration = len;
    this.layers = layers;
    this.recSeconds = rec;
    if (changed) this.onChange(this);
  }

  compensationFrames() {
    const s = this.engine.settings;
    const ms = s.overdubCompAuto ? this.engine.latencyMs() || 0 : s.overdubCompMs || 0;
    return Math.round((ms / 1000) * this.engine.sampleRate);
  }

  async toggleRecord() {
    this.bridge.looperRecordToggle();
  }

  async togglePlay() {
    this.bridge.looperPlayToggle();
  }

  async toggleOverdub() {
    await this.setOverdub(!this.overdub);
  }

  async setOverdub(on) {
    this.bridge.looperOverdub(on, this.compensationFrames());
  }

  async stopAll() {
    this.bridge.stopAll();
  }

  async clear() {
    this.bridge.looperClear();
  }

  async loadTake(bytes) {
    const buf = await this.engine.decode(bytes);
    this.engine.uploadPcm(TAKE_ID, buf);
  }

  progress() {
    if (this.state === 'recording') return null;
    if (this.state !== 'playing' || !this.duration) return 0;
    return this.pos / this.duration;
  }

  recordingSeconds() {
    return this.recSeconds;
  }
}

function floatsToBase64(f32, start, length) {
  const bytes = new Uint8Array(f32.buffer, f32.byteOffset + start * 4, length * 4);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** Stream a Blob to the native side, which asks where to save it. */
export async function nativeSave(bridge, blob, name) {
  const token = bridge.saveBegin(name, blob.type || 'application/octet-stream');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const step = 0x60000; // 384 KB per call
  for (let i = 0; i < bytes.length; i += step) {
    const part = bytes.subarray(i, i + step);
    let bin = '';
    for (let j = 0; j < part.length; j += 0x8000) bin += String.fromCharCode.apply(null, part.subarray(j, j + 0x8000));
    bridge.saveChunk(token, btoa(bin));
  }
  bridge.saveEnd(token);
}
