// Waveform and scrubber: two orange handles (start / end) choose the part of
// the sample to play without cutting the file. Tap anywhere else to hear from
// that point.

const HANDLE_HIT = 30; // css px either side of a handle

export function createWaveform(canvas, { onRangeChange, onAudition }) {
  const ctx = canvas.getContext('2d');
  let buffer = null;
  let peaks = null;
  let start = 0;
  let end = 0;
  let playhead = null;
  let drag = null;

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    computePeaks();
    draw();
  }

  function computePeaks() {
    peaks = null;
    if (!buffer) return;
    const cols = canvas.width;
    const chans = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c));
    const len = buffer.length;
    const per = len / cols;
    peaks = new Float32Array(cols * 2);
    for (let x = 0; x < cols; x++) {
      let lo = 0;
      let hi = 0;
      const i0 = Math.floor(x * per);
      const i1 = Math.min(len, Math.floor((x + 1) * per));
      const stride = Math.max(1, Math.floor((i1 - i0) / 64));
      for (let i = i0; i < i1; i += stride) {
        for (const ch of chans) {
          const s = ch[i];
          if (s < lo) lo = s;
          if (s > hi) hi = s;
        }
      }
      peaks[x * 2] = lo;
      peaks[x * 2 + 1] = hi;
    }
  }

  const css = (name, fallback) => getComputedStyle(canvas).getPropertyValue(name).trim() || fallback;

  function draw() {
    const w = canvas.width;
    const h = canvas.height;
    const dpr = window.devicePixelRatio || 1;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = css('--wave-bg', '#0b0b0b');
    ctx.fillRect(0, 0, w, h);

    // Grid
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 8; i++) {
      const x = Math.round((w * i) / 8) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    if (!buffer || !peaks) {
      ctx.fillStyle = css('--ink-dim', '#666');
      ctx.font = `${12 * dpr}px Orbitron, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('NO SAMPLE — TAP EJECT TO LOAD', w / 2, h / 2);
      return;
    }

    const dur = buffer.duration;
    const xs = (start / dur) * w;
    const xe = (end / dur) * w;
    const mid = h / 2;
    const accent = css('--accent', '#ff7a12');
    const wave = css('--wave', '#d9cfbd');

    // Selected region
    ctx.fillStyle = 'rgba(255,122,18,0.10)';
    ctx.fillRect(xs, 0, xe - xs, h);

    for (let x = 0; x < w; x++) {
      const lo = peaks[x * 2];
      const hi = peaks[x * 2 + 1];
      const inside = x >= xs && x <= xe;
      ctx.fillStyle = inside ? wave : 'rgba(217,207,189,0.25)';
      const y0 = mid - hi * mid * 0.92;
      const y1 = mid - lo * mid * 0.92;
      ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
    }

    // Handles
    for (const [x, label] of [
      [xs, 'S'],
      [xe, 'E'],
    ]) {
      ctx.fillStyle = accent;
      ctx.fillRect(x - 1 * dpr, 0, 2 * dpr, h);
      const gw = 18 * dpr;
      const gh = 22 * dpr;
      const gx = label === 'S' ? x : x - gw;
      ctx.fillRect(gx, 0, gw, gh);
      ctx.fillRect(gx, h - gh, gw, gh);
      ctx.fillStyle = '#000';
      ctx.font = `bold ${11 * dpr}px Orbitron, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, gx + gw / 2, gh / 2 + 1);
      ctx.fillText(label, gx + gw / 2, h - gh / 2 + 1);
    }

    // Playhead
    if (playhead != null) {
      const xp = (playhead / dur) * w;
      ctx.fillStyle = '#fff';
      ctx.fillRect(xp, 0, 1.5 * dpr, h);
    }
  }

  function timeAt(clientX) {
    const r = canvas.getBoundingClientRect();
    const n = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return n * (buffer ? buffer.duration : 0);
  }

  function xOf(t) {
    const r = canvas.getBoundingClientRect();
    return r.left + (t / buffer.duration) * r.width;
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (!buffer) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const ds = Math.abs(e.clientX - xOf(start));
    const de = Math.abs(e.clientX - xOf(end));
    let handle = null;
    if (Math.min(ds, de) <= HANDLE_HIT) handle = ds <= de ? 'start' : 'end';
    drag = { id: e.pointerId, handle, x: e.clientX, moved: false };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    if (Math.abs(e.clientX - drag.x) > 6) drag.moved = true;
    if (!drag.handle) return;
    const t = timeAt(e.clientX);
    const minGap = 0.01;
    if (drag.handle === 'start') start = Math.min(t, end - minGap);
    else end = Math.max(t, start + minGap);
    start = Math.max(0, start);
    end = Math.min(buffer.duration, end);
    draw();
    onRangeChange?.(start, end, false);
  });
  const up = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    if (drag.handle && drag.moved) onRangeChange?.(start, end, true);
    else if (!drag.moved) onAudition?.(timeAt(e.clientX));
    drag = null;
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', () => (drag = null));

  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  return {
    setBuffer(b) {
      buffer = b;
      computePeaks();
      draw();
    },
    setRange(s, e2) {
      start = s;
      end = e2;
      draw();
    },
    setPlayhead(p) {
      if (p === playhead) return;
      playhead = p;
      draw();
    },
    redraw: resize,
  };
}
