// Pocket Jam Station plugin — see PLUGINS.md for the format.
// Warm tape-style saturation on the pad bus.

export default {
  format: 'pjs-plugin/1',
  id: 'tape-saturator',
  name: 'TAPE SAT',
  author: 'Pocket Jam Station',
  version: '1.0.0',
  params: [
    { id: 'drive', label: 'DRIVE', min: 0, max: 1, default: 0.35 },
    { id: 'tone', label: 'TONE', min: 0, max: 1, default: 0.7 },
    { id: 'output', label: 'OUTPUT', min: 0, max: 1.5, default: 0.9 },
  ],
  create(ctx) {
    const input = ctx.createGain();
    const pre = ctx.createGain();
    const shaper = ctx.createWaveShaper();
    shaper.oversample = '2x';
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    const output = ctx.createGain();
    input.connect(pre).connect(shaper).connect(tone).connect(output);

    function curve(drive) {
      const k = 1 + drive * 12;
      const n = 2048;
      const c = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * 2 - 1;
        c[i] = Math.tanh(k * x) / Math.tanh(k);
      }
      return c;
    }

    return {
      input,
      output,
      setParam(id, v) {
        const t = ctx.currentTime;
        if (id === 'drive') {
          shaper.curve = curve(v);
          pre.gain.setTargetAtTime(1 + v, t, 0.02);
        } else if (id === 'tone') {
          tone.frequency.setTargetAtTime(1500 * Math.pow(20000 / 1500, v), t, 0.02);
        } else if (id === 'output') {
          output.gain.setTargetAtTime(v, t, 0.02);
        }
      },
      dispose() {
        input.disconnect();
        output.disconnect();
      },
    };
  },
};
