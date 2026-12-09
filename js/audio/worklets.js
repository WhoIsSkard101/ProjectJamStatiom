// AudioWorklet processors. Loaded once with audioWorklet.addModule().

/**
 * Pitch shifter without a speed change, for the pad's pitch knob.
 *
 * Classic two-tap delay-line ("Doppler") shifter: two read heads sweep through
 * a short delay line at a rate set by the pitch ratio, crossfaded with
 * complementary Hann windows. Cheap, and it has the grainy artifacts the plan
 * accepts as part of the sound. At ratio 1 it is a straight pass-through.
 */
class PitchShifterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'ratio', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }];
  }

  constructor() {
    super();
    this.window = Math.round(sampleRate * 0.05); // 50 ms grain
    this.size = 1;
    while (this.size < this.window * 2 + 4) this.size <<= 1;
    this.mask = this.size - 1;
    this.buffers = [new Float32Array(this.size), new Float32Array(this.size)];
    this.write = 0;
    this.phase = 0;
  }

  read(buf, pos) {
    const i = Math.floor(pos);
    const frac = pos - i;
    const a = buf[i & this.mask];
    const b = buf[(i + 1) & this.mask];
    return a + (b - a) * frac;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    const frames = output[0].length;
    const ratio = parameters.ratio[0];
    const W = this.window;
    const step = (1 - ratio) / W;
    const channels = output.length;

    let phase = this.phase;
    let write = this.write;
    const bypass = Math.abs(ratio - 1) < 1e-4;

    for (let n = 0; n < frames; n++) {
      // Phase is per frame and shared by both channels so they stay aligned.
      const p1 = phase;
      const p2 = (phase + 0.5) % 1;
      const s1 = Math.sin(Math.PI * p1);
      const s2 = Math.sin(Math.PI * p2);
      const g1 = s1 * s1;
      const g2 = s2 * s2;
      for (let c = 0; c < channels; c++) {
        const inCh = input[c] || input[0];
        const x = inCh ? inCh[n] : 0;
        const buf = this.buffers[c] || this.buffers[0];
        buf[write] = x;
        if (bypass) {
          output[c][n] = x;
        } else {
          const y1 = this.read(buf, write - p1 * W - 1 + this.size);
          const y2 = this.read(buf, write - p2 * W - 1 + this.size);
          output[c][n] = y1 * g1 + y2 * g2;
        }
      }
      write = (write + 1) & this.mask;
      phase += step;
      phase -= Math.floor(phase);
    }
    this.phase = phase;
    this.write = write;
    return true;
  }
}

/**
 * Recorder tap. Captures its stereo input while switched on and posts it to
 * the main thread in small chunks, each stamped with the context frame it
 * started at, so the looper can line takes up sample-accurately.
 */
class RecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false;
    this.chunkFrames = 2048;
    this.reset();
    this.port.onmessage = (e) => {
      const { cmd } = e.data;
      if (cmd === 'start') {
        this.reset();
        this.on = true;
      } else if (cmd === 'stop') {
        this.flush();
        this.on = false;
        this.port.postMessage({ type: 'stopped' });
      }
    };
  }

  reset() {
    this.l = new Float32Array(this.chunkFrames);
    this.r = new Float32Array(this.chunkFrames);
    this.fill = 0;
    this.chunkStart = null;
  }

  flush() {
    if (this.fill > 0) {
      const l = this.l.slice(0, this.fill);
      const r = this.r.slice(0, this.fill);
      this.port.postMessage({ type: 'data', frame: this.chunkStart, l, r }, [l.buffer, r.buffer]);
    }
    this.reset();
  }

  process(inputs) {
    if (!this.on) return true;
    const input = inputs[0];
    const L = input[0];
    const R = input[1] || input[0];
    const frames = 128;
    for (let n = 0; n < frames; n++) {
      if (this.fill === 0) this.chunkStart = currentFrame + n;
      this.l[this.fill] = L ? L[n] : 0;
      this.r[this.fill] = R ? R[n] : 0;
      this.fill++;
      if (this.fill === this.chunkFrames) this.flush();
    }
    return true;
  }
}

registerProcessor('pjs-pitch-shifter', PitchShifterProcessor);
registerProcessor('pjs-recorder', RecorderProcessor);
