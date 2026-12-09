// Pocket Jam Station plugin — see PLUGINS.md for the format.
// Bit-depth crusher with a dark low-pass, blended with the dry signal.

export default {
  format: 'pjs-plugin/1',
  id: 'lofi-crusher',
  name: 'LO-FI',
  author: 'Pocket Jam Station',
  version: '1.0.0',
  params: [
    { id: 'bits', label: 'BITS', min: 2, max: 12, default: 8 },
    { id: 'dark', label: 'DARK', min: 0, max: 1, default: 0.4 },
    { id: 'mix', label: 'MIX', min: 0, max: 1, default: 0.5 },
  ],
  create(ctx) {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const crush = ctx.createWaveShaper();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    const output = ctx.createGain();
    input.connect(dry).connect(output);
    input.connect(crush).connect(lp).connect(wet).connect(output);

    function steps(bits) {
      const levels = Math.pow(2, Math.round(bits));
      const n = 4096;
      const c = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * 2 - 1;
        c[i] = Math.round(x * (levels / 2)) / (levels / 2);
      }
      return c;
    }

    return {
      input,
      output,
      setParam(id, v) {
        const t = ctx.currentTime;
        if (id === 'bits') crush.curve = steps(v);
        else if (id === 'dark') lp.frequency.setTargetAtTime(18000 * Math.pow(800 / 18000, v), t, 0.02);
        else if (id === 'mix') {
          wet.gain.setTargetAtTime(v, t, 0.02);
          dry.gain.setTargetAtTime(1 - v, t, 0.02);
        }
      },
      dispose() {
        input.disconnect();
        output.disconnect();
      },
    };
  },
};
