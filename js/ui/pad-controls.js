// Pad controls pop-up: a black panel that slides up over most of the screen.
// Top: waveform + scrubber. Middle: loop lengths and mode switches. Bottom: knobs.

import { KNOBS } from '../state.js';
import { LOOP_LENGTHS, loopEndFor, guessBpm, TapTempo, clampBpm, tempoRate, semitonesToRatio } from '../tempo.js';
import { createKnob } from './knob.js';
import { createWaveform } from './waveform.js';
import { escapeHtml } from './pads.js';

export class PadControls {
  constructor(app, sheet, scrim) {
    this.app = app;
    this.sheet = sheet;
    this.scrim = scrim;
    this.index = null;
    this.tap = new TapTempo();
    scrim.addEventListener('click', () => this.close());
  }

  get pad() {
    return this.index == null ? null : this.app.project.pads[this.index];
  }

  open(i) {
    this.index = i;
    this.tap.reset();
    this.build();
    this.sheet.classList.add('open');
    this.sheet.setAttribute('aria-hidden', 'false');
    this.scrim.classList.add('show');
    requestAnimationFrame(() => this.wave?.redraw());
  }

  close() {
    this.sheet.classList.remove('open');
    this.sheet.setAttribute('aria-hidden', 'true');
    this.scrim.classList.remove('show');
    this.index = null;
  }

  get isOpen() {
    return this.index != null;
  }

  build() {
    const pad = this.pad;
    const i = this.index;
    const s = this.sheet;
    s.innerHTML = `
      <div class="sheet-head">
        <div class="sheet-title" data-rename title="Tap to rename"><small>PAD ${i + 1}</small>${escapeHtml(pad.name || 'NO SAMPLE')}</div>
        <div class="bpm-tools">
          <span>PAD BPM</span>
          <button class="mini-btn" data-bpm="-1">−</button>
          <input class="bpm-input" data-bpm-input type="number" inputmode="decimal" min="30" max="300" step="0.1" value="${pad.bpm}" />
          <button class="mini-btn" data-bpm="1">+</button>
          <button class="mini-btn" data-bpm-tap>TAP</button>
          <button class="mini-btn" data-bpm-guess>GUESS</button>
        </div>
        <button class="mini-btn" data-eject>LOAD</button>
        <button class="mini-btn" data-close aria-label="Close">✕</button>
      </div>
      <canvas class="wave" data-wave></canvas>
      <div class="sheet-mid">
        <div>
          <div class="group-label">LOOP LENGTH · BARS</div>
          <div class="ratio-row">
            ${LOOP_LENGTHS.map((l) => `<button class="ratio-btn" data-bars="${l.bars}">${l.label}</button>`).join('')}
          </div>
        </div>
        <div>
          <div class="group-label">PLAY</div>
          <div class="seg" data-seg="loop">
            <button data-v="oneshot">ONE-SHOT</button><button data-v="loop">LOOP</button>
          </div>
        </div>
        <div>
          <div class="group-label">TEMPO</div>
          <div class="seg" data-seg="tempo">
            <button data-v="free">FREE</button><button data-v="sync">SYNC</button><button data-v="glide">GLIDE</button>
          </div>
        </div>
        <div class="rate-readout" data-rate></div>
      </div>
      <div class="knob-row" data-knobs></div>`;

    s.querySelector('[data-close]').onclick = () => this.close();
    s.querySelector('[data-eject]').onclick = () => this.app.openEject(i);
    s.querySelector('[data-rename]').onclick = () => {
      const name = prompt('Pad name', pad.name || '');
      if (name != null) {
        pad.name = name.trim().slice(0, 40);
        this.app.padChanged(i);
        this.build();
      }
    };

    // BPM tools
    const bpmInput = s.querySelector('[data-bpm-input]');
    const setBpm = (bpm) => {
      pad.bpm = Math.round(clampBpm(bpm) * 10) / 10;
      bpmInput.value = pad.bpm;
      this.app.engine.channels[i]?.onPadBpmChange();
      if (pad.loopBars) this.applyLoopBars(pad.loopBars, false);
      this.app.padChanged(i);
      this.refresh();
    };
    s.querySelectorAll('[data-bpm]').forEach((b) => (b.onclick = () => setBpm(pad.bpm + Number(b.dataset.bpm))));
    bpmInput.onchange = () => setBpm(Number(bpmInput.value));
    s.querySelector('[data-bpm-tap]').onpointerdown = (e) => {
      e.preventDefault();
      const bpm = this.tap.tap(performance.now() / 1000);
      if (bpm) setBpm(bpm);
    };
    s.querySelector('[data-bpm-guess]').onclick = () => {
      const buf = this.app.bufferFor(pad);
      if (!buf) return;
      const end = pad.end > pad.start ? pad.end : buf.duration;
      setBpm(guessBpm(end - pad.start));
      this.app.toast(`GUESSED ${pad.bpm} BPM FROM THE SELECTION LENGTH`);
    };

    // Waveform
    const buf = this.app.bufferFor(pad);
    this.wave = createWaveform(s.querySelector('[data-wave]'), {
      onRangeChange: (start, end, done) => {
        pad.start = start;
        pad.end = end;
        pad.loopBars = null;
        this.app.engine.channels[i]?.updateLoopPoints?.();
        if (done) {
          this.app.padChanged(i);
          this.refresh();
        }
      },
      onAudition: (t) => {
        this.app.engine.resume();
        this.app.engine.channels[i]?.trigger({ offset: t, oneShot: !pad.loop });
      },
    });
    this.wave.setBuffer(buf || null);
    if (buf) this.wave.setRange(pad.start, pad.end > pad.start ? pad.end : buf.duration);

    // Loop lengths
    s.querySelectorAll('[data-bars]').forEach((b) => (b.onclick = () => this.applyLoopBars(Number(b.dataset.bars), true)));

    // Mode switches
    s.querySelectorAll('[data-seg="loop"] button').forEach(
      (b) =>
        (b.onclick = () => {
          const loop = b.dataset.v === 'loop';
          if (loop !== pad.loop) this.app.toggleLoop(i);
          this.refresh();
        })
    );
    s.querySelectorAll('[data-seg="tempo"] button').forEach(
      (b) =>
        (b.onclick = () => {
          pad.tempoMode = b.dataset.v;
          this.app.engine.channels[i]?.onTempoModeChange();
          this.app.padChanged(i);
          this.refresh();
        })
    );

    // Knobs
    const row = s.querySelector('[data-knobs]');
    this.knobs = {};
    for (const k of KNOBS) {
      const knob = createKnob({
        label: k.label,
        min: k.min,
        max: k.max,
        value: pad.knobs[k.id],
        def: k.def,
        curve: k.curve || 1,
        format: formatter(k),
        onChange: (v) => {
          pad.knobs[k.id] = v;
          this.app.engine.channels[i]?.applyKnobs();
          this.app.padChanged(i, { quiet: true });
          if (k.id === 'pitch') this.refresh();
        },
      });
      row.appendChild(knob.el);
      this.knobs[k.id] = knob;
    }
    this.refresh();
  }

  applyLoopBars(bars, retrigger) {
    const pad = this.pad;
    const i = this.index;
    const buf = this.app.bufferFor(pad);
    if (!buf) return;
    pad.end = loopEndFor(pad.start, bars, pad.bpm, buf.duration);
    pad.loopBars = bars;
    const ch = this.app.engine.channels[i];
    if (!pad.loop) {
      pad.loop = true;
      this.app.padChanged(i);
    }
    if (retrigger) {
      if (ch?.voice?.loop) ch.updateLoopPoints();
      else if (ch?.playing) ch.trigger();
    }
    this.wave.setRange(pad.start, pad.end);
    this.app.padChanged(i);
    this.refresh();
  }

  /** Update button highlights and readouts without rebuilding. */
  refresh() {
    if (!this.isOpen) return;
    const pad = this.pad;
    const s = this.sheet;
    s.querySelectorAll('[data-bars]').forEach((b) => b.classList.toggle('active', Number(b.dataset.bars) === pad.loopBars));
    s.querySelectorAll('[data-seg="loop"] button').forEach((b) =>
      b.classList.toggle('active', (b.dataset.v === 'loop') === pad.loop)
    );
    s.querySelectorAll('[data-seg="tempo"] button').forEach((b) => b.classList.toggle('active', b.dataset.v === pad.tempoMode));
    const rate = tempoRate(pad.bpm, this.app.project.projectBpm, pad.tempoMode);
    const vinyl = this.app.settings.pitchMode === 'vinyl' ? semitonesToRatio(pad.knobs.pitch) : 1;
    const total = rate * vinyl;
    const st = 12 * Math.log2(total);
    const glide = pad.tempoMode === 'glide' ? ` · ${this.app.settings.glideBars} BAR GLIDE` : '';
    s.querySelector('[data-rate]').innerHTML = `SPEED ×${total.toFixed(3)}<br>${st >= 0 ? '+' : ''}${st.toFixed(2)} ST BY REPITCH${glide}`;
    const input = s.querySelector('[data-bpm-input]');
    if (document.activeElement !== input) input.value = pad.bpm;
    const buf = this.app.bufferFor(pad);
    if (buf) this.wave.setRange(pad.start, pad.end > pad.start ? pad.end : buf.duration);
  }

  tick() {
    if (!this.isOpen || !this.wave) return;
    const ch = this.app.engine.channels[this.index];
    this.wave.setPlayhead(ch?.position() ?? null);
  }
}

function formatter(k) {
  switch (k.unit) {
    case 's':
      return (v) => (v < 1 ? `${Math.round(v * 1000)}MS` : `${v.toFixed(2)}S`);
    case 'st':
      return (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}ST`;
    case 'filter':
      return (v) => (Math.abs(v) < 0.02 ? 'OPEN' : v < 0 ? `LP ${Math.round(-v * 100)}` : `HP ${Math.round(v * 100)}`);
    case '%':
      return (v) => (v < 0.01 ? 'OFF' : `${Math.round(v * 100)}%`);
    case 'db':
      return (v) => (v < 0.001 ? '-∞' : `${(20 * Math.log10(v)).toFixed(1)}DB`);
    default:
      return (v) => v.toFixed(2);
  }
}
