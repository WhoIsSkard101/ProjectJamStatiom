// Pocket Jam Station — app controller. Wires the audio engine, looper,
// plugins, storage and the UI together.

import { AudioEngine } from './audio/engine.js';
import { Looper } from './audio/looper.js';
import { NativeEngine, NativeLooper, nativeSave } from './audio/native-engine.js';
import { PluginManager } from './plugins.js';
import { storage, sampleIdFor, AUTOSAVE_KEY } from './storage.js';
import { packProject, unpackProject } from './projectfile.js';
import { defaultProject, defaultPad, normaliseProject, loadSettings, saveSettings, PAD_COUNT } from './state.js';
import { clampBpm, guessBpm } from './tempo.js';
import { PadGrid, renderMiniMap } from './ui/pads.js';
import { PadControls } from './ui/pad-controls.js';
import { MasterPanel } from './ui/master-panel.js';
import { Menu } from './ui/menu.js';

const AUDIO_ACCEPT = 'audio/*,.wav,.mp3,.aac,.m4a,.flac,.ogg,.oga,.opus';
const $ = (id) => document.getElementById(id);
// Inside the Android app the C++ engine is exposed as window.PJSNative.
const NATIVE = typeof window.PJSNative === 'object' && window.PJSNative !== null;

class App {
  constructor() {
    this.settings = loadSettings();
    document.body.dataset.theme = this.settings.theme;
    this.project = defaultProject();
    this.buffers = new Map(); // sampleId -> AudioBuffer
    this.decoding = new Map(); // sampleId -> Promise<AudioBuffer>
    this.saveTimer = null;
    this.pendingPickPad = null;
  }

  async start() {
    this.engine = NATIVE ? new NativeEngine(this.settings, window.PJSNative) : new AudioEngine(this.settings);
    await this.engine.init();
    if (NATIVE) {
      document.body.classList.add('native');
      $('startOverlay').classList.add('hidden'); // no audio unlock needed; the app is already full screen
    }
    this.engine.onPadState = (i) => this.grid?.setPlaying(i, !!this.engine.channels[i]?.playing);
    for (let i = 0; i < PAD_COUNT; i++) this.engine.channel(i).setPad(this.project.pads[i]);

    this.looper = this.engine.native ? new NativeLooper(this.engine) : new Looper(this.engine);
    this.looper.onChange = () => {
      this.master.updateLooper();
      this.updateTopLooper();
    };

    this.plugins = new PluginManager(this.engine);
    try {
      await this.plugins.init();
    } catch (err) {
      console.warn('Plugins failed to initialise', err);
    }

    this.grid = new PadGrid(this, $('padGrid'));
    this.controls = new PadControls(this, $('padSheet'), $('sheetScrim'));
    this.master = new MasterPanel(this);
    this.menu = new Menu(this);

    this.bindChrome();
    await this.restoreAutosave();
    this.renderAll();
    this.loop();
  }

  // ---- Rendering -----------------------------------------------------------

  renderAll() {
    this.grid.render();
    this.updateLayoutButton();
    $('projectName').textContent = this.project.name;
    $('topBpm').textContent = this.project.projectBpm.toFixed(1);
    this.master.syncFromProject();
    this.master.updateLooper();
    this.updateTopLooper();
  }

  updateLayoutButton() {
    const n = this.project.layout;
    renderMiniMap($('layoutBtn').querySelector('.mini-map'), n);
    $('layoutBtn').querySelector('.layout-num').textContent = n;
    $('layoutPicker')
      .querySelectorAll('button')
      .forEach((b) => b.classList.toggle('active', Number(b.dataset.layout) === n));
  }

  updateTopLooper() {
    const l = this.looper;
    const el = $('topLooper');
    el.classList.toggle('recording', l.state === 'recording');
    el.classList.toggle('playing', l.state === 'playing');
    const text = {
      empty: 'LOOPER EMPTY',
      recording: 'RECORDING',
      stopped: 'TAKE READY',
      playing: l.overdub ? 'OVERDUB' : 'LOOPING',
    }[l.state];
    $('topLooperText').textContent = text;
  }

  loop() {
    const frame = () => {
      this.engine.poll?.();
      this.grid.tick();
      this.controls.tick();
      this.master.tick();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  // ---- Chrome: layout picker, fullscreen, start overlay, file inputs -------

  bindChrome() {
    const picker = $('layoutPicker');
    picker.querySelectorAll('.mini-map').forEach((m) => renderMiniMap(m, Number(m.dataset.layout)));
    $('layoutBtn').onclick = (e) => {
      e.stopPropagation();
      picker.hidden = !picker.hidden;
    };
    picker.querySelectorAll('button').forEach(
      (b) =>
        (b.onclick = () => {
          this.setLayout(Number(b.dataset.layout));
          setTimeout(() => (picker.hidden = true), 120); // let the highlight show
        })
    );
    document.addEventListener('pointerdown', (e) => {
      if (!picker.hidden && !picker.contains(e.target) && !$('layoutBtn').contains(e.target)) picker.hidden = true;
    });

    $('startBtn').onclick = async () => {
      await this.engine.resume();
      $('startOverlay').classList.add('hidden');
      this.enterFullscreen();
    };
    $('fullscreenBtn').onclick = () => {
      if (document.fullscreenElement) document.exitFullscreen?.();
      else this.enterFullscreen();
    };

    $('fileInput').onchange = (e) => this.onFilesPicked(e);
    $('projectFileInput').onchange = async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) await this.importProject(file);
    };
    $('pluginFileInput').onchange = async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const def = await this.plugins.loadUserPlugin(file);
        this.toast(`PLUGIN ADDED: ${def.name}`);
        this.menu.refresh();
      } catch (err) {
        this.toast(`NOT A VALID PLUGIN: ${err.message}`);
      }
    };

    // Keyboard (for testing on a computer): 1–8 play pads, space = stop all.
    const keyPress = new Map();
    window.addEventListener('keydown', (e) => {
      if (e.target.matches('input, select, textarea') || e.repeat) return;
      if (e.code === 'Space') {
        e.preventDefault();
        this.stopAll();
        return;
      }
      const i = Number(e.key) - 1;
      if (!(i >= 0 && i < this.project.layout)) return;
      const ch = this.engine.channels[i];
      const pad = this.project.pads[i];
      if (!this.bufferFor(pad)) return;
      this.engine.resume();
      if (pad.loop && ch.playing) {
        ch.stop();
        keyPress.set(i, { t: performance.now(), kind: 'stop' });
      } else {
        ch.trigger();
        keyPress.set(i, { t: performance.now(), kind: 'start' });
      }
    });
    window.addEventListener('keyup', (e) => {
      const i = Number(e.key) - 1;
      const p = keyPress.get(i);
      if (!p) return;
      keyPress.delete(i);
      if (p.kind === 'start' && performance.now() - p.t > this.settings.holdMs) this.engine.channels[i]?.stop();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flushAutosave();
    });
    window.addEventListener('pagehide', () => this.flushAutosave());
  }

  async enterFullscreen() {
    try {
      await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' });
      await screen.orientation?.lock?.('landscape');
    } catch {
      // Not supported (e.g. desktop) — fine.
    }
  }

  // ---- Pads ----------------------------------------------------------------

  bufferFor(pad) {
    return pad?.sampleId ? this.buffers.get(pad.sampleId) || null : null;
  }

  async getBuffer(sampleId) {
    if (this.buffers.has(sampleId)) return this.buffers.get(sampleId);
    if (!this.decoding.has(sampleId)) {
      const p = (async () => {
        const rec = await storage.getSample(sampleId);
        if (!rec) throw new Error('Sample missing from library');
        const buf = await this.engine.decode(rec.bytes);
        this.buffers.set(sampleId, buf);
        return buf;
      })();
      this.decoding.set(sampleId, p);
      p.finally(() => this.decoding.delete(sampleId));
    }
    return this.decoding.get(sampleId);
  }

  wakePad(i) {
    this.project.pads[i].alive = true;
    this.padChanged(i);
    this.openEject(i);
  }

  openEject(i) {
    if (this.settings.sampleSource === 'library') this.menu.open('samples', i);
    else this.pickFile(i);
  }

  pickFile(padIndex) {
    const input = $('fileInput');
    input.accept = this.settings.acceptAnyFile ? '' : AUDIO_ACCEPT;
    input.multiple = padIndex == null;
    this.pendingPickPad = padIndex;
    input.click();
  }

  async onFilesPicked(e) {
    const files = [...e.target.files];
    e.target.value = '';
    const target = this.pendingPickPad;
    this.pendingPickPad = null;
    if (!files.length) return;
    if (target == null) {
      for (const f of files) await this.addFileToLibrary(f).catch((err) => this.toast(`COULD NOT ADD ${f.name}: ${err.message}`));
      this.toast(`ADDED ${files.length} FILE${files.length > 1 ? 'S' : ''} TO THE LIBRARY`);
      this.menu.refresh();
      return;
    }
    await this.loadFileToPad(target, files[0]);
    this.menu.refresh();
  }

  async addFileToLibrary(file) {
    const bytes = await file.arrayBuffer();
    const id = await sampleIdFor(bytes);
    if (!(await storage.getSample(id))) {
      // Decode once first so files Android can't read are rejected up front.
      const buf = await this.engine.decode(bytes);
      this.buffers.set(id, buf);
      await storage.putSample({ id, name: file.name, type: file.type, bytes });
    }
    return id;
  }

  async loadFileToPad(i, file) {
    this.toast(`LOADING ${file.name}…`);
    try {
      const id = await this.addFileToLibrary(file);
      await this.loadSampleIdToPad(i, id, file.name);
    } catch (err) {
      console.error(err);
      this.toast(`COULD NOT READ ${file.name} — IS IT AN AUDIO FILE?`);
    }
  }

  async loadSampleIdToPad(i, id, fileName) {
    const buf = await this.getBuffer(id);
    if (!fileName) fileName = (await storage.getSample(id))?.name || 'SAMPLE';
    const pad = this.project.pads[i];
    pad.alive = true;
    pad.sampleId = id;
    pad.name = prettyName(fileName);
    pad.start = 0;
    pad.end = buf.duration;
    pad.loopBars = null;
    pad.bpm = guessBpm(buf.duration);
    const ch = this.engine.channel(i);
    ch.setPad(pad);
    ch.setBuffer(buf, id);
    ch.onPadBpmChange();
    this.padChanged(i);
    if (this.controls.index === i) this.controls.build();
    this.toast(`PAD ${i + 1}: ${pad.name} · ${pad.bpm} BPM (GUESSED)`);
  }

  clearPad(i) {
    const ch = this.engine.channels[i];
    ch?.stop(0.02);
    this.project.pads[i] = defaultPad(i);
    ch?.setPad(this.project.pads[i]);
    ch?.setBuffer(null);
    if (this.controls.index === i) this.controls.close();
    this.padChanged(i);
  }

  toggleLoop(i) {
    const pad = this.project.pads[i];
    const ch = this.engine.channels[i];
    pad.loop = !pad.loop;
    if (!pad.loop) pad.loopBars = null;
    ch?.setLoopLive(pad.loop);
    this.padChanged(i);
    this.controls.refresh();
  }

  openControls(i) {
    this.controls.open(i);
  }

  padChanged(i, { quiet = false } = {}) {
    if (!quiet && i < this.project.layout) this.grid.renderPad(i);
    this.markDirty();
  }

  setLayout(n) {
    this.project.layout = n;
    this.grid.render();
    this.updateLayoutButton();
    this.markDirty();
  }

  setProjectBpm(bpm) {
    this.project.projectBpm = Math.round(clampBpm(bpm) * 10) / 10;
    this.engine.setProjectBpm(this.project.projectBpm);
    $('topBpm').textContent = this.project.projectBpm.toFixed(1);
    this.master.syncFromProject();
    this.controls.refresh();
    this.markDirty();
  }

  stopAll() {
    this.engine.stopAllPads();
    this.looper.stopAll();
  }

  // ---- Settings ------------------------------------------------------------

  updateSettings(patch) {
    const before = { ...this.settings };
    Object.assign(this.settings, patch);
    saveSettings(this.settings);
    if (patch.theme) document.body.dataset.theme = patch.theme;
    if ('pitchMode' in patch && patch.pitchMode !== before.pitchMode) {
      this.engine.channels.forEach((ch) => ch?.applyKnobs());
      this.controls.refresh();
    }
    if ('latencyHint' in patch && patch.latencyHint !== before.latencyHint && this.engine.native) {
      this.engine.setLatencyHint(patch.latencyHint);
    } else if ('latencyHint' in patch && patch.latencyHint !== before.latencyHint) {
      this.toast('RESTARTING AUDIO…');
      this.flushAutosave().then(() => location.reload());
    }
  }

  // ---- Projects --------------------------------------------------------------

  serialize() {
    return JSON.parse(JSON.stringify(this.project));
  }

  markDirty() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushAutosave(), 700);
  }

  async flushAutosave() {
    clearTimeout(this.saveTimer);
    try {
      await storage.putProject(AUTOSAVE_KEY, this.serialize());
    } catch (err) {
      console.warn('Autosave failed', err);
    }
  }

  async restoreAutosave() {
    try {
      const rec = await storage.getProject(AUTOSAVE_KEY);
      if (rec) await this.applyProject(rec.project, { quiet: true });
    } catch (err) {
      console.warn('Could not restore the last session', err);
    }
  }

  async applyProject(data, { quiet = false } = {}) {
    this.stopAll();
    this.controls?.close();
    this.project = normaliseProject(data);
    this.engine.setProjectBpm(this.project.projectBpm);
    this.engine.setMasterVolume(this.project.masterVolume);
    const missing = [];
    await Promise.all(
      this.project.pads.map(async (pad, i) => {
        const ch = this.engine.channel(i);
        ch.glide = null;
        ch.setPad(pad);
        ch.setBuffer(null);
        if (!pad.sampleId) return;
        try {
          ch.setBuffer(await this.getBuffer(pad.sampleId), pad.sampleId);
          ch.onTempoModeChange();
        } catch {
          missing.push(pad.name || `pad ${i + 1}`);
        }
      })
    );
    this.renderAll();
    if (missing.length) this.toast(`MISSING SAMPLES: ${missing.join(', ')}`);
    else if (!quiet) this.toast(`LOADED ${this.project.name}`);
  }

  renameProject(name) {
    name = (name || '').trim().slice(0, 40) || 'UNTITLED JAM';
    this.project.name = name;
    $('projectName').textContent = name;
    this.markDirty();
  }

  async saveProject() {
    await storage.putProject(this.project.name, this.serialize());
    await this.flushAutosave();
    this.toast(`SAVED ${this.project.name}`);
  }

  async loadProject(name) {
    const rec = await storage.getProject(name);
    if (!rec) return this.toast('PROJECT NOT FOUND');
    await this.applyProject(rec.project);
    await this.flushAutosave();
  }

  async newProject() {
    await this.applyProject(defaultProject(), { quiet: true });
    await this.flushAutosave();
    this.toast('NEW PROJECT');
  }

  async exportProject() {
    const ids = [...new Set(this.project.pads.map((p) => p.sampleId).filter(Boolean))];
    const samples = [];
    for (const id of ids) {
      const rec = await storage.getSample(id);
      if (rec) samples.push(rec);
    }
    const buf = packProject(this.serialize(), samples);
    const name = `${this.project.name.replace(/[^\w-]+/g, '_')}.pjs`;
    this.download(new Blob([buf], { type: 'application/octet-stream' }), name);
    this.toast(`EXPORTED ${name}`);
  }

  async importProject(file) {
    try {
      const { project, samples } = unpackProject(await file.arrayBuffer());
      for (const s of samples) {
        if (!(await storage.getSample(s.id))) await storage.putSample(s);
      }
      await this.applyProject(project);
      await this.flushAutosave();
      this.menu.close();
    } catch (err) {
      console.error(err);
      this.toast(`COULD NOT OPEN ${file.name}: ${err.message}`);
    }
  }

  // ---- Utilities -----------------------------------------------------------

  download(blob, name) {
    if (this.engine.native) {
      nativeSave(window.PJSNative, blob, name);
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }
}

function prettyName(fileName) {
  return fileName
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[_]+/g, ' ')
    .trim()
    .toUpperCase()
    .slice(0, 40);
}

const app = new App();
window.pjs = app; // handy for debugging from the console

// Android back button: close the top-most panel. Returns false when there's nothing to close.
window.pjsBack = () => {
  const picker = $('layoutPicker');
  if (!picker.hidden) return (picker.hidden = true);
  if (app.controls?.isOpen) return app.controls.close(), true;
  if (app.menu?.isOpen) return app.menu.close(), true;
  if (app.master?.isOpen) return app.master.toggle(false), true;
  return false;
};

// Events from the Android app (file saved, etc.).
window.pjsNativeEvent = ({ type, detail }) => {
  if (type === 'saved') app.toast(`SAVED ${detail}`);
  else if (type === 'saveFailed') app.toast(`COULD NOT SAVE ${detail}`);
};
app.start().catch((err) => {
  console.error(err);
  const sub = document.getElementById('startSub');
  if (sub) sub.textContent = `Audio could not start: ${err.message}`;
});

if (!NATIVE && 'serviceWorker' in navigator && window.isSecureContext && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service worker not registered', err));
}
