// Orange-needle VU meter for the master output.
// 0 VU is aligned to -18 dBFS RMS; the needle has VU-style ~300 ms ballistics.

const MIN_VU = -20;
const MAX_VU = 3;
const ALIGN_DBFS = -18;

export function createVuMeter(canvas, analyser) {
  const ctx = canvas.getContext('2d');
  const data = new Float32Array(analyser.fftSize);
  let needle = MIN_VU;
  let peakHold = 0;
  let last = performance.now();

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
  }

  function vuToAngle(vu) {
    const n = (Math.min(MAX_VU, Math.max(MIN_VU, vu)) - MIN_VU) / (MAX_VU - MIN_VU);
    // Non-linear like a real VU scale: more room near 0 VU.
    const shaped = Math.pow(n, 1.7);
    return (-50 + 100 * shaped) * (Math.PI / 180);
  }

  function draw() {
    const now = performance.now();
    const dt = (now - last) / 1000;
    last = now;

    analyser.getFloatTimeDomainData(data);
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      const s = data[i];
      sum += s * s;
      const a = Math.abs(s);
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sum / data.length);
    const dbfs = rms > 1e-6 ? 20 * Math.log10(rms) : -120;
    const vu = dbfs - ALIGN_DBFS;
    const k = 1 - Math.exp(-dt / 0.065); // ~300 ms to settle
    needle += (Math.max(MIN_VU - 2, vu) - needle) * k;
    if (peak > 0.98) peakHold = 1;
    peakHold = Math.max(0, peakHold - dt);

    const w = canvas.width;
    const h = canvas.height;
    const css = getComputedStyle(canvas);
    const face = css.getPropertyValue('--vu-face').trim() || '#16120d';
    const ink = css.getPropertyValue('--vu-ink').trim() || '#e9dcc0';
    const accent = css.getPropertyValue('--accent').trim() || '#ff7a12';
    const red = '#ff3b1f';

    ctx.clearRect(0, 0, w, h);
    const grd = ctx.createRadialGradient(w / 2, h * 0.9, h * 0.1, w / 2, h * 0.9, h * 1.2);
    grd.addColorStop(0, face);
    grd.addColorStop(1, '#000');
    ctx.fillStyle = grd;
    ctx.fillRect(0, 0, w, h);

    const cx = w / 2;
    const R = Math.min(h * 0.78, w * 0.42);
    const cy = h * 0.94;

    // Scale
    ctx.lineCap = 'round';
    const marks = [-20, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3];
    ctx.font = `${Math.round(R * 0.13)}px Orbitron, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const m of marks) {
      const a = vuToAngle(m);
      const hot = m > 0;
      ctx.strokeStyle = hot ? red : ink;
      ctx.lineWidth = Math.max(1, h * 0.012);
      const r1 = R * 0.9;
      const r2 = R * (m === 0 || m === -20 || m === -10 || m === 3 ? 1.0 : 0.96);
      ctx.beginPath();
      ctx.moveTo(cx + r1 * Math.sin(a), cy - r1 * Math.cos(a));
      ctx.lineTo(cx + r2 * Math.sin(a), cy - r2 * Math.cos(a));
      ctx.stroke();
      if ([-20, -10, -5, -3, 0, 3].includes(m)) {
        ctx.fillStyle = hot ? red : ink;
        const rt = R * 1.1;
        ctx.fillText(String(Math.abs(m)), cx + rt * Math.sin(a), cy - rt * Math.cos(a));
      }
    }
    // Red zone arc
    ctx.strokeStyle = red;
    ctx.lineWidth = Math.max(2, h * 0.03);
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.93, -Math.PI / 2 + vuToAngle(0), -Math.PI / 2 + vuToAngle(3));
    ctx.stroke();

    ctx.fillStyle = ink;
    ctx.font = `${Math.round(R * 0.16)}px Orbitron, sans-serif`;
    ctx.fillText('VU', cx, cy - R * 0.42);

    // Needle
    const a = vuToAngle(needle);
    ctx.strokeStyle = accent;
    ctx.shadowColor = accent;
    ctx.shadowBlur = h * 0.06;
    ctx.lineWidth = Math.max(1.5, h * 0.018);
    ctx.beginPath();
    ctx.moveTo(cx + R * 0.2 * Math.sin(a), cy - R * 0.2 * Math.cos(a));
    ctx.lineTo(cx + R * 1.0 * Math.sin(a), cy - R * 1.0 * Math.cos(a));
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Peak lamp
    ctx.fillStyle = peakHold > 0 ? red : '#3a1a12';
    ctx.beginPath();
    ctx.arc(w - h * 0.1, h * 0.12, h * 0.045, 0, Math.PI * 2);
    ctx.fill();

    raf = requestAnimationFrame(draw);
  }

  let raf = null;
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  return {
    start() {
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(draw);
      }
    },
    stop() {
      cancelAnimationFrame(raf);
      raf = null;
    },
  };
}
