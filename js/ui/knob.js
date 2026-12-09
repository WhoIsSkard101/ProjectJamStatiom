// Chunky orange-marked knob. Drag a thumb up or down to turn; double-tap to reset.

const SWEEP = 270; // degrees
const START = -135;

export function createKnob({ label, min, max, value, def, curve = 1, format, onChange, size = 'md' }) {
  const el = document.createElement('div');
  el.className = `knob knob-${size}`;
  el.innerHTML = `
    <svg viewBox="0 0 100 100" class="knob-svg" aria-hidden="true">
      <g class="knob-ticks"></g>
      <path class="knob-arc-bg" />
      <path class="knob-arc" />
      <circle class="knob-skirt" cx="50" cy="50" r="33" />
      <circle class="knob-cap" cx="50" cy="50" r="26" />
      <line class="knob-pointer" x1="50" y1="50" x2="50" y2="27" />
    </svg>
    <div class="knob-value"></div>
    <div class="knob-label">${label}</div>`;
  el.setAttribute('role', 'slider');
  el.setAttribute('aria-label', label);
  el.tabIndex = 0;

  const ticks = el.querySelector('.knob-ticks');
  for (let i = 0; i <= 10; i++) {
    const a = ((START + (SWEEP * i) / 10) * Math.PI) / 180;
    const r1 = 41;
    const r2 = i % 5 === 0 ? 47 : 45;
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', 50 + r1 * Math.sin(a));
    line.setAttribute('y1', 50 - r1 * Math.cos(a));
    line.setAttribute('x2', 50 + r2 * Math.sin(a));
    line.setAttribute('y2', 50 - r2 * Math.cos(a));
    ticks.appendChild(line);
  }
  el.querySelector('.knob-arc-bg').setAttribute('d', arc(0, 1));

  // Map between value and knob position (0..1). curve > 1 gives finer control near min.
  const toNorm = (v) => Math.pow((v - min) / (max - min), 1 / curve);
  const fromNorm = (n) => min + (max - min) * Math.pow(n, curve);

  let norm = toNorm(value);
  const pointer = el.querySelector('.knob-pointer');
  const arcEl = el.querySelector('.knob-arc');
  const valueEl = el.querySelector('.knob-value');
  const bipolar = min < 0 && max > 0;

  function render() {
    const deg = START + SWEEP * norm;
    pointer.setAttribute('transform', `rotate(${deg} 50 50)`);
    if (bipolar) {
      const mid = toNorm(0);
      arcEl.setAttribute('d', arc(Math.min(mid, norm), Math.max(mid, norm)));
    } else {
      arcEl.setAttribute('d', arc(0, norm));
    }
    const v = fromNorm(norm);
    valueEl.textContent = format ? format(v) : v.toFixed(2);
    el.setAttribute('aria-valuenow', v.toFixed(3));
  }

  function set(n, emit = true) {
    norm = Math.min(1, Math.max(0, n));
    render();
    if (emit) onChange?.(fromNorm(norm));
  }

  let drag = null;
  let lastTap = 0;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const now = performance.now();
    if (now - lastTap < 300) {
      set(toNorm(def));
      lastTap = 0;
      return;
    }
    lastTap = now;
    el.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, y: e.clientY, norm };
    el.classList.add('active');
  });
  el.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = drag.y - e.clientY;
    const fine = e.shiftKey ? 0.25 : 1;
    set(drag.norm + (dy / 180) * fine);
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    el.classList.remove('active');
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') set(norm + 0.02);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') set(norm - 0.02);
    else return;
    e.preventDefault();
  });

  render();
  return {
    el,
    setValue(v) {
      if (drag) return;
      set(toNorm(v), false);
    },
  };
}

function arc(n0, n1) {
  const r = 41;
  const a0 = ((START + SWEEP * n0) * Math.PI) / 180;
  const a1 = ((START + SWEEP * n1) * Math.PI) / 180;
  const x0 = 50 + r * Math.sin(a0);
  const y0 = 50 - r * Math.cos(a0);
  const x1 = 50 + r * Math.sin(a1);
  const y1 = 50 - r * Math.cos(a1);
  const large = (n1 - n0) * SWEEP > 180 ? 1 : 0;
  if (n1 - n0 < 0.001) return `M ${x0} ${y0}`;
  return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}
