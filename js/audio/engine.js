// The audio engine: one channel per pad, a pad bus with plugin inserts,
// the mix bus the looper records from, and the master output.
//
//   pad voices -> pad channel (pitch shifter -> filter -> level [+ delay]) -> padBus
//   padBus -> plugin chain -> fxOut -> mixBus      (fxOut is tapped for overdubs)
//   looper playback -----------------> mixBus      (mixBus is tapped for Record)
//   mixBus -> masterGain -> analyser (VU) -> speakers

import { tempoRate, semitonesToRatio, glideRateAt, barSeconds } from '../tempo.js';

const workletUrl = new URL('./worklets.js', import.meta.url);

export class AudioEngine {
  constructor(settings) {
    this.settings = settings;
    this.native = false;
    this.ctx = null;
    this.channels = [];
    this.projectBpm = 120;
    this.onPadState = () => {};
  }

  async init() {
    const ctx = new AudioContext({ latencyHint: this.settings.latencyHint || 'interactive' });
    this.ctx = ctx;
    await ctx.audioWorklet.addModule(workletUrl);

    this.padBus = ctx.createGain();
    this.fxOut = ctx.createGain();
    this.mixBus = ctx.createGain();
    this.masterGain = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0;

    this.padBus.connect(this.fxOut); // plugin chain is spliced in between later
    this.fxOut.connect(this.mixBus);
    this.mixBus.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.masterGain.connect(ctx.destination);

    // Silent sink that keeps recorder taps processing.
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.sink.connect(ctx.destination);

    this.mixRecorder = this.createRecorder(this.mixBus);
    this.overdubRecorder = this.createRecorder(this.fxOut);
    return ctx;
  }

  createRecorder(source) {
    const node = new AudioWorkletNode(this.ctx, 'pjs-recorder', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
    });
    source.connect(node);
    node.connect(this.sink);
    return node;
  }

  async resume() {
    if (this.ctx && this.ctx.state !== 'running') await this.ctx.resume();
  }

  get sampleRate() {
    return this.ctx ? this.ctx.sampleRate : 48000;
  }

  /** Master output level for the VU meter: { rms, peak } as linear amplitudes. */
  levels() {
    if (!this.levelBuf) this.levelBuf = new Float32Array(this.analyser.fftSize);
    const d = this.levelBuf;
    this.analyser.getFloatTimeDomainData(d);
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < d.length; i++) {
      sum += d[i] * d[i];
      const a = Math.abs(d[i]);
      if (a > peak) peak = a;
    }
    return { rms: Math.sqrt(sum / d.length), peak };
  }

  /** One line for the Audio menu. */
  latencyText() {
    return `WEB AUDIO · ${this.latencyMs() ?? '—'} MS OUTPUT · ${this.sampleRate} HZ`;
  }

  /** Reported output latency in ms (what the phone adds between the app and the speaker). */
  latencyMs() {
    if (!this.ctx) return null;
    const base = this.ctx.baseLatency || 0;
    const out = this.ctx.outputLatency || 0;
    return Math.round((base + out) * 1000);
  }

  setMasterVolume(v) {
    if (!this.ctx) return;
    this.masterGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  setProjectBpm(bpm) {
    this.projectBpm = bpm;
    this.channels.forEach((ch) => ch?.onProjectTempoChange());
  }

  channel(index) {
    if (!this.channels[index]) this.channels[index] = new PadChannel(this, index);
    return this.channels[index];
  }

  async decode(bytes) {
    return this.ctx.decodeAudioData(bytes.slice(0));
  }

  stopAllPads() {
    this.channels.forEach((ch) => ch?.stop(0.03));
  }

  /** Replace the plugin chain between padBus and fxOut. */
  setInsertChain(nodes) {
    this.padBus.disconnect();
    let prev = this.padBus;
    for (const n of nodes) {
      prev.connect(n.input);
      prev = n.output;
    }
    prev.connect(this.fxOut);
  }
}

export class PadChannel {
  constructor(engine, index) {
    this.engine = engine;
    this.index = index;
    const ctx = engine.ctx;
    this.ctx = ctx;
    this.pad = null;
    this.buffer = null;
    this.voice = null;
    this.glide = null;

    this.input = ctx.createGain();
    this.shifter = new AudioWorkletNode(ctx, 'pjs-pitch-shifter', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    });
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 22000;
    this.filter.Q.value = 0.9;
    this.level = ctx.createGain();
    this.delaySend = ctx.createGain();
    this.delaySend.gain.value = 0;
    this.delay = ctx.createDelay(2);
    this.feedback = ctx.createGain();
    this.feedback.gain.value = 0;

    this.input.connect(this.shifter);
    this.shifter.connect(this.filter);
    this.filter.connect(this.level);
    this.level.connect(engine.padBus);
    this.level.connect(this.delaySend);
    this.delaySend.connect(this.delay);
    this.delay.connect(this.feedback);
    this.feedback.connect(this.delay);
    this.delay.connect(engine.padBus);
  }

  setPad(pad) {
    this.pad = pad;
    this.applyKnobs();
  }

  setBuffer(buffer) {
    this.stop(0.01);
    this.buffer = buffer;
  }

  get isLooping() {
    return !!this.voice?.loop;
  }

  /** Play position as 0..1 of the start-end selection, or null when silent. */
  progress() {
    const v = this.voice;
    const pos = this.position();
    if (!v || pos == null) return null;
    return Math.max(0, Math.min(1, (pos - v.start) / Math.max(0.001, v.end - v.start)));
  }

  /** The loop toggle was flipped while this pad may be playing. */
  setLoopLive(loop) {
    const v = this.voice;
    if (!v) return;
    if (loop) {
      // One-shot -> loop: carry on from where it is, now looping.
      this.trigger({ offset: this.position() ?? this.pad.start });
    } else {
      // Loop -> one-shot: let it play out to the end handle, then stop.
      v.src.loop = false;
      v.loop = false;
      const pos = this.position() ?? v.start;
      const rate = v.src.playbackRate.value || 1;
      try {
        v.src.stop(this.ctx.currentTime + Math.max(0, (v.end - pos) / rate));
      } catch {}
    }
  }

  get settings() {
    return this.engine.settings;
  }

  /** The rate this pad's tempo mode wants right now (before the vinyl pitch factor). */
  tempoTarget() {
    return tempoRate(this.pad.bpm, this.engine.projectBpm, this.pad.tempoMode);
  }

  tempoRateAt(t) {
    if (this.pad.tempoMode === 'glide') return this.glide ? glideRateAt(this.glide, t) : 1;
    return this.tempoTarget();
  }

  vinylFactor() {
    return this.settings.pitchMode === 'vinyl' ? semitonesToRatio(this.pad.knobs.pitch) : 1;
  }

  /** Start or retarget a glide from wherever the rate is now to the project tempo. */
  startGlide() {
    const t = this.ctx.currentTime;
    const from = this.glide ? glideRateAt(this.glide, t) : 1;
    this.glide = {
      from,
      to: this.tempoTarget(),
      t0: t,
      dur: (this.settings.glideBars || 4) * barSeconds(this.engine.projectBpm),
    };
  }

  onTempoModeChange() {
    if (this.pad.tempoMode === 'glide') this.startGlide();
    else this.glide = null;
    this.updateRate();
  }

  onProjectTempoChange() {
    if (!this.pad) return;
    if (this.pad.tempoMode === 'glide') this.startGlide();
    this.updateRate();
    this.updateDelayTime();
  }

  onPadBpmChange() {
    this.onProjectTempoChange();
  }

  /** Schedule the playback rate of the current voice. */
  scheduleRate(param, t, smooth) {
    const vinyl = this.vinylFactor();
    const now = this.tempoRateAt(t) * vinyl;
    param.cancelScheduledValues(t);
    if (smooth) param.setTargetAtTime(now, t, 0.015);
    else param.setValueAtTime(now, t);
    if (this.pad.tempoMode === 'glide' && this.glide && t < this.glide.t0 + this.glide.dur) {
      param.linearRampToValueAtTime(this.glide.to * vinyl, this.glide.t0 + this.glide.dur);
    }
  }

  updateRate() {
    if (this.voice) this.scheduleRate(this.voice.src.playbackRate, this.ctx.currentTime, true);
  }

  updateDelayTime() {
    // Dotted eighth at the project tempo.
    const t = Math.min(2, (60 / this.engine.projectBpm) * 0.75);
    this.delay.delayTime.setTargetAtTime(t, this.ctx.currentTime, 0.05);
  }

  applyKnobs() {
    if (!this.pad) return;
    const k = this.pad.knobs;
    const t = this.ctx.currentTime;
    const pitchRatio = this.settings.pitchMode === 'vinyl' ? 1 : semitonesToRatio(k.pitch);
    this.shifter.parameters.get('ratio').setValueAtTime(pitchRatio, t);
    applyFilter(this.filter, k.filter, t);
    this.level.gain.setTargetAtTime(k.level, t, 0.02);
    this.delaySend.gain.setTargetAtTime(k.delay * 0.8, t, 0.02);
    this.feedback.gain.setTargetAtTime(k.delay > 0 ? 0.2 + k.delay * 0.45 : 0, t, 0.02);
    this.updateDelayTime();
    this.updateRate();
  }

  get playing() {
    return !!this.voice;
  }

  /**
   * Play the pad. opts.offset starts from a given point in the sample
   * (used by tapping the waveform); opts.oneShot forces one-shot playback.
   */
  trigger(opts = {}) {
    const pad = this.pad;
    if (!this.buffer || !pad) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    this.choke(t);

    const duration = this.buffer.duration;
    const start = clamp(pad.start, 0, duration);
    let end = pad.end > start ? Math.min(pad.end, duration) : duration;
    if (end - start < 0.005) end = Math.min(duration, start + 0.005);
    const offset = clamp(opts.offset ?? start, 0, end - 0.001);
    const loop = pad.loop && !opts.oneShot;

    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    const env = ctx.createGain();
    src.connect(env);
    env.connect(this.input);

    const attack = Math.max(0.002, pad.knobs.attack);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(1, t + attack);

    this.scheduleRate(src.playbackRate, t, false);
    if (loop) {
      src.loop = true;
      src.loopStart = start;
      src.loopEnd = end;
      src.start(t, offset);
    } else {
      src.start(t, offset, end - offset);
    }

    const voice = { src, env, t0: t, offset, start, end, loop };
    src.onended = () => {
      if (this.voice === voice) {
        this.voice = null;
        this.engine.onPadState(this.index);
      }
      setTimeout(() => env.disconnect(), 50);
    };
    this.voice = voice;
    this.engine.onPadState(this.index);
  }

  /** Move the loop points of a looping voice live, without restarting it. */
  updateLoopPoints() {
    const v = this.voice;
    if (!v || !v.loop || !this.buffer) return;
    const d = this.buffer.duration;
    const start = clamp(this.pad.start, 0, d);
    const end = this.pad.end > start ? Math.min(this.pad.end, d) : d;
    v.src.loopStart = start;
    v.src.loopEnd = end;
    v.start = start;
    v.end = end;
  }

  /** Quick fade on the current voice so a retrigger doesn't click. */
  choke(t) {
    const v = this.voice;
    if (!v) return;
    this.voice = null;
    holdAndRamp(v.env.gain, t, 0.004);
    try {
      v.src.stop(t + 0.006);
    } catch {}
  }

  /** Release the current voice using the release knob (or a given time). */
  stop(releaseTime) {
    const v = this.voice;
    if (!v) return;
    const t = this.ctx.currentTime;
    const rel = Math.max(0.005, releaseTime ?? this.pad.knobs.release);
    this.voice = null;
    holdAndRamp(v.env.gain, t, rel);
    try {
      v.src.stop(t + rel + 0.01);
    } catch {}
    this.engine.onPadState(this.index);
  }

  /** Approximate play position in the sample (seconds), for the UI. */
  position() {
    const v = this.voice;
    if (!v) return null;
    const elapsed = this.ctx.currentTime - v.t0;
    const rate = v.src.playbackRate.value || 1;
    let pos = v.offset + elapsed * rate;
    if (v.loop && pos > v.end) {
      const len = v.end - v.start;
      pos = v.start + ((pos - v.start) % len);
    }
    return Math.min(pos, v.end);
  }
}

function holdAndRamp(param, t, time) {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(t);
  else {
    const v = param.value;
    param.cancelScheduledValues(t);
    param.setValueAtTime(v, t);
  }
  param.linearRampToValueAtTime(0, t + time);
}

/**
 * Bipolar filter knob: left of centre sweeps a low-pass down, right of centre
 * sweeps a high-pass up, centre is open.
 */
function applyFilter(filter, v, t) {
  if (Math.abs(v) < 0.02) {
    filter.type = 'lowpass';
    filter.frequency.setTargetAtTime(22000, t, 0.02);
    return;
  }
  if (v < 0) {
    filter.type = 'lowpass';
    const f = 20000 * Math.pow(60 / 20000, -v);
    filter.frequency.setTargetAtTime(f, t, 0.02);
  } else {
    filter.type = 'highpass';
    const f = 20 * Math.pow(6000 / 20, v);
    filter.frequency.setTargetAtTime(f, t, 0.02);
  }
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
