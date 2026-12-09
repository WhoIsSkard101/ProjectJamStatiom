// Master panel: brought up by dragging the grab tab above the bottom edge.
// A looper of the whole mix plus Stop All, master volume, project BPM and the VU meter.

import { createKnob } from './knob.js';
import { createVuMeter } from './vu-meter.js';
import { TapTempo } from '../tempo.js';
import { encodeWav } from '../wav.js';

export class MasterPanel {
  constructor(app) {
    this.app = app;
    this.panel = document.getElementById('masterPanel');
    this.tab = document.getElementById('grabTab');
    this.handle = document.getElementById('masterHandle');
    this.isOpen = false;
    this.tap = new TapTempo();

    this.bindDrag(this.tab, true);
    this.bindDrag(this.handle, false);

    const $ = (id) => document.getElementById(id);
    this.recBtn = $('recBtn');
    this.playBtn = $('playBtn');
    this.odBtn = $('odBtn');
    this.takeProgress = $('takeProgress');
    this.takeText = $('takeText');
    this.bpmInput = $('projectBpm');

    const looper = () => this.app.looper;
    this.recBtn.onclick = () => looper().toggleRecord();
    this.playBtn.onclick = () => looper().togglePlay();
    this.odBtn.onclick = () => looper().toggleOverdub();
    $('stopAllBtn').onclick = () => this.app.stopAll();
    $('saveTakeBtn').onclick = () => this.saveTake();
    $('loadTakeBtn').onclick = () => $('takeFileInput').click();
    $('clearTakeBtn').onclick = () => {
      if (looper().take && confirm('Clear the recorded take?')) looper().clear();
    };
    $('takeFileInput').onchange = async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        await looper().loadTake(await file.arrayBuffer());
        this.app.toast(`LOADED TAKE: ${file.name}`);
      } catch (err) {
        this.app.toast(`COULD NOT LOAD ${file.name}`);
        console.error(err);
      }
    };

    this.volume = createKnob({
      label: 'MASTER',
      min: 0,
      max: 1.2,
      value: app.project.masterVolume,
      def: 0.8,
      size: 'lg',
      format: (v) => (v < 0.001 ? '-∞' : `${(20 * Math.log10(v)).toFixed(1)}DB`),
      onChange: (v) => {
        this.app.project.masterVolume = v;
        this.app.engine.setMasterVolume(v);
        this.app.markDirty();
      },
    });
    $('masterVolumeSlot').appendChild(this.volume.el);

    this.panel.querySelectorAll('[data-bpm]').forEach(
      (b) => (b.onclick = () => this.app.setProjectBpm(this.app.project.projectBpm + Number(b.dataset.bpm)))
    );
    this.bpmInput.onchange = () => this.app.setProjectBpm(Number(this.bpmInput.value));
    $('projectTapBtn').onpointerdown = (e) => {
      e.preventDefault();
      const bpm = this.tap.tap(performance.now() / 1000);
      if (bpm) this.app.setProjectBpm(bpm);
    };

    this.vu = createVuMeter($('vuMeter'), () => app.engine.levels());
  }

  bindDrag(el, fromTab) {
    let drag = null;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, y: e.clientY, moved: false, h: this.panel.getBoundingClientRect().height };
      this.panel.classList.add('dragging');
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dy = e.clientY - drag.y;
      if (Math.abs(dy) > 5) drag.moved = true;
      const base = this.isOpen ? 0 : drag.h;
      const y = Math.min(drag.h, Math.max(0, base + dy));
      this.panel.style.transform = `translateY(${y}px)`;
    });
    const end = (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dy = e.clientY - drag.y;
      this.panel.classList.remove('dragging');
      this.panel.style.transform = '';
      if (!drag.moved) this.toggle(fromTab ? true : !this.isOpen);
      else if (this.isOpen) this.toggle(dy < drag.h * 0.3);
      else this.toggle(-dy > drag.h * 0.2);
      drag = null;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  toggle(open = !this.isOpen) {
    this.isOpen = open;
    this.panel.classList.toggle('open', open);
    this.panel.setAttribute('aria-hidden', String(!open));
    if (open) this.vu.start();
    else this.vu.stop();
  }

  syncFromProject() {
    this.volume.setValue(this.app.project.masterVolume);
    this.bpmInput.value = this.app.project.projectBpm;
  }

  updateLooper() {
    const l = this.app.looper;
    this.recBtn.classList.toggle('on', l.state === 'recording');
    this.recBtn.classList.toggle('blink', l.state === 'recording');
    this.playBtn.classList.toggle('on', l.state === 'playing');
    this.odBtn.classList.toggle('on', l.overdub);
    this.odBtn.classList.toggle('blink', l.overdub && l.state === 'playing');
  }

  tick() {
    const l = this.app.looper;
    if (l.state === 'recording') {
      this.takeText.textContent = `RECORDING ${l.recordingSeconds().toFixed(1)}S — PRESS REC OR PLAY TO CLOSE THE LOOP`;
      this.takeProgress.style.width = '100%';
    } else if (l.take) {
      const p = l.progress();
      this.takeProgress.style.width = `${(p || 0) * 100}%`;
      const layers = l.layers > 1 ? ` · ${l.layers} LAYERS` : '';
      const state = l.state === 'playing' ? (l.overdub ? 'OVERDUBBING' : 'LOOPING') : 'STOPPED';
      this.takeText.textContent = `TAKE ${l.duration.toFixed(2)}S${layers} · ${state}`;
    } else {
      this.takeProgress.style.width = '0%';
      this.takeText.textContent = l.overdub ? 'NO TAKE · OVERDUB ARMED' : 'NO TAKE — PRESS REC TO START';
    }
  }

  saveTake() {
    const name = `${this.app.project.name.replace(/[^\w-]+/g, '_')}_master_${stamp()}.wav`;
    if (this.app.engine.native) {
      if (!this.app.engine.exportTakeWav(name)) this.app.toast('NOTHING RECORDED YET');
      return;
    }
    const ch = this.app.looper.takeChannels();
    if (!ch) {
      this.app.toast('NOTHING RECORDED YET');
      return;
    }
    const wav = encodeWav(ch, this.app.engine.sampleRate);
    this.app.download(new Blob([wav], { type: 'audio/wav' }), name);
    this.app.toast(`SAVED ${name}`);
  }
}

export function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
