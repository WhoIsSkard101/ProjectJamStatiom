// The pad grid. Every pad plays and is controlled independently: each one
// tracks its own pointer, so several can be played at once with several fingers.

const EJECT_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 3 15h18z" fill="currentColor"/><rect x="3" y="17.5" width="18" height="3" fill="currentColor"/></svg>`;
const CONTROLS_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><g stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 4v16M12 4v16M18 4v16"/></g><g fill="currentColor"><rect x="3.5" y="13" width="5" height="3" rx="1"/><rect x="9.5" y="7" width="5" height="3" rx="1"/><rect x="15.5" y="15" width="5" height="3" rx="1"/></g></svg>`;

export function renderMiniMap(el, n) {
  el.dataset.layout = n;
  el.innerHTML = '<i></i>'.repeat(n);
}

export class PadGrid {
  constructor(app, root) {
    this.app = app;
    this.root = root;
    this.els = [];
  }

  render() {
    const { project } = this.app;
    this.root.dataset.layout = project.layout;
    this.root.innerHTML = '';
    this.els = [];
    for (let i = 0; i < project.layout; i++) {
      const el = document.createElement('div');
      this.root.appendChild(el);
      this.els[i] = el;
      this.renderPad(i);
    }
  }

  renderPad(i) {
    const el = this.els[i];
    if (!el) return;
    const pad = this.app.project.pads[i];
    el.className = 'pad';
    el.onclick = null;
    if (!pad.alive) {
      el.classList.add('ghost');
      el.innerHTML = `<span class="ghost-plus">+</span><span>PAD ${i + 1}</span>`;
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', `Empty pad ${i + 1}: tap to bring it to life`);
      el.onclick = () => this.app.wakePad(i);
      return;
    }
    el.removeAttribute('role');
    el.classList.add('alive');
    const loaded = !!this.app.bufferFor(pad);
    if (!loaded) el.classList.add('empty');
    const ch = this.app.engine.channels[i];
    if (ch?.playing) el.classList.add('playing');
    const modeLabel = { free: 'FREE', sync: 'SYNC', glide: 'GLIDE' }[pad.tempoMode];
    el.innerHTML = `
      <div class="pad-face" data-face>
        <div class="pad-top">
          <span class="pad-num">${i + 1}</span>
          ${loaded ? `<span class="pad-name">${escapeHtml(pad.name || 'SAMPLE')}</span>` : `<span class="pad-empty">${pad.sampleId ? 'LOADING…' : 'EMPTY — TAP EJECT'}</span>`}
        </div>
        <div class="pad-meta">
          <span class="tag">${pad.bpm.toFixed(1)} BPM</span>
          <span class="tag ${pad.tempoMode !== 'free' ? 'on' : ''}">${modeLabel}</span>
          <span class="tag ${pad.loop ? 'on' : ''}">${pad.loop ? 'LOOP' : 'ONE-SHOT'}</span>
        </div>
        <div class="pad-progress"><i></i></div>
      </div>
      <div class="pad-buttons">
        <button class="pad-btn loop ${pad.loop ? 'on' : ''}" data-act="loop" aria-pressed="${pad.loop}" aria-label="Loop">LOOP</button>
        <button class="pad-btn" data-act="controls" aria-label="Pad controls">${CONTROLS_SVG}</button>
        <button class="eject-btn" data-act="eject" aria-label="Load sample">${EJECT_SVG}</button>
      </div>`;
    el.querySelector('[data-act="loop"]').onclick = () => this.app.toggleLoop(i);
    el.querySelector('[data-act="controls"]').onclick = () => this.app.openControls(i);
    el.querySelector('[data-act="eject"]').onclick = () => this.app.openEject(i);
    this.bindFace(i, el.querySelector('[data-face]'));
  }

  bindFace(i, face) {
    let press = null;
    face.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (press) return;
      face.setPointerCapture(e.pointerId);
      this.app.engine.resume();
      const ch = this.app.engine.channels[i];
      const pad = this.app.project.pads[i];
      if (!ch || !this.app.bufferFor(pad)) {
        this.app.openEject(i);
        return;
      }
      let kind = 'start';
      if (pad.loop && ch.playing) {
        // Tapping a looping pad stops it.
        ch.stop();
        kind = 'stop';
      } else {
        ch.trigger();
      }
      press = { id: e.pointerId, t: performance.now(), kind };
      this.els[i]?.classList.add('pressed');
    });
    const up = (e) => {
      if (!press || press.id !== e.pointerId) return;
      const held = performance.now() - press.t;
      // Tap: one-shot plays out (or the loop keeps going). Hold: plays only while held.
      if (press.kind === 'start' && held > this.app.settings.holdMs) {
        this.app.engine.channels[i]?.stop();
      }
      press = null;
      this.els[i]?.classList.remove('pressed');
    };
    face.addEventListener('pointerup', up);
    face.addEventListener('pointercancel', up);
    face.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  setPlaying(i, playing) {
    this.els[i]?.classList.toggle('playing', playing);
  }

  /** Called every animation frame to move the progress bars. */
  tick() {
    const { engine } = this.app;
    for (let i = 0; i < this.els.length; i++) {
      const ch = engine.channels[i];
      const bar = this.els[i]?.querySelector('.pad-progress i');
      if (!bar) continue;
      const pos = ch?.position();
      if (pos == null || !ch.voice) {
        if (bar.style.width !== '0%') bar.style.width = '0%';
        continue;
      }
      const v = ch.voice;
      const n = (pos - v.start) / Math.max(0.001, v.end - v.start);
      bar.style.width = `${Math.max(0, Math.min(1, n)) * 100}%`;
    }
  }
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
