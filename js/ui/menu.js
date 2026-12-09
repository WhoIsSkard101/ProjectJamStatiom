// Left menu bar: everything to do with the system — projects, sample
// sources and the sample browser, audio settings, themes and plugins.

import { storage } from '../storage.js';
import { createKnob } from './knob.js';
import { escapeHtml } from './pads.js';

const THEMES = [
  { id: 'black76', name: 'BLACK 76', chips: ['#141414', '#ff7a12', '#ece2cc'] },
  { id: 'silver76', name: 'SILVER 76', chips: ['#bfbfba', '#e5560a', '#141414'] },
  { id: 'console', name: 'GREY CONSOLE', chips: ['#9d9b97', '#5a4fd8', '#17171c'] },
];

export class Menu {
  constructor(app) {
    this.app = app;
    this.bar = document.getElementById('menuBar');
    this.scrim = document.getElementById('menuScrim');
    this.body = document.getElementById('menuBody');
    this.tab = 'project';
    this.targetPad = null;
    document.getElementById('menuBtn').onclick = () => this.open();
    document.getElementById('menuClose').onclick = () => this.close();
    this.scrim.onclick = () => this.close();
    this.bar.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => this.show(b.dataset.tab)));
  }

  open(tab = this.tab, targetPad = null) {
    this.targetPad = targetPad;
    this.bar.classList.add('open');
    this.bar.setAttribute('aria-hidden', 'false');
    this.scrim.classList.add('show');
    this.show(tab);
  }

  close() {
    this.bar.classList.remove('open');
    this.bar.setAttribute('aria-hidden', 'true');
    this.scrim.classList.remove('show');
    this.targetPad = null;
  }

  get isOpen() {
    return this.bar.classList.contains('open');
  }

  show(tab) {
    this.tab = tab;
    this.bar.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    this.body.innerHTML = '';
    this.body.scrollTop = 0;
    this[`render_${tab}`]();
  }

  refresh() {
    if (this.isOpen) this.show(this.tab);
  }

  // ---- Project -------------------------------------------------------------

  async render_project() {
    const app = this.app;
    this.body.innerHTML = `
      <h3>THIS PROJECT</h3>
      <div class="menu-row">
        <input class="menu-input" data-name style="flex:1" maxlength="40" value="${escapeHtml(app.project.name)}" />
        <button class="mini-btn" data-save>SAVE</button>
        <button class="mini-btn" data-new>NEW</button>
      </div>
      <p class="note">Projects are saved on the phone and hold everything: pads, samples, settings, per-pad BPMs and modes. The current jam is also autosaved, so reopening the app puts it back as you left it.</p>
      <h3>SAVED ON THIS PHONE</h3>
      <div class="list" data-list><div class="note">Loading…</div></div>
      <h3>PROJECT FILE</h3>
      <div class="menu-row">
        <button class="mini-btn" data-export>EXPORT .PJS FILE</button>
        <button class="mini-btn" data-import>IMPORT .PJS FILE</button>
      </div>
      <p class="note">A .pjs file is one file with the whole project and its original samples inside, for backups or moving to another phone.</p>`;
    const nameInput = this.body.querySelector('[data-name]');
    nameInput.onchange = () => app.renameProject(nameInput.value);
    this.body.querySelector('[data-save]').onclick = async () => {
      app.renameProject(nameInput.value);
      await app.saveProject();
      this.refresh();
    };
    this.body.querySelector('[data-new]').onclick = async () => {
      if (confirm('Start a new empty project? Save this one first if you want to keep it.')) {
        await app.newProject();
        this.close();
      }
    };
    this.body.querySelector('[data-export]').onclick = () => app.exportProject();
    this.body.querySelector('[data-import]').onclick = () => document.getElementById('projectFileInput').click();

    const list = this.body.querySelector('[data-list]');
    const projects = await storage.listProjects();
    list.innerHTML = projects.length ? '' : '<div class="note">No saved projects yet.</div>';
    for (const p of projects) {
      const row = document.createElement('div');
      row.className = 'list-item';
      row.innerHTML = `<div class="grow">${escapeHtml(p.name)}<div class="sub">${new Date(p.savedAt).toLocaleString()}</div></div>
        <button class="mini-btn" data-load>LOAD</button><button class="mini-btn danger" data-del>DELETE</button>`;
      row.querySelector('[data-load]').onclick = async () => {
        await app.loadProject(p.name);
        this.close();
      };
      row.querySelector('[data-del]').onclick = async () => {
        if (confirm(`Delete saved project "${p.name}"?`)) {
          await storage.deleteProject(p.name);
          this.refresh();
        }
      };
      list.appendChild(row);
    }
  }

  // ---- Samples -------------------------------------------------------------

  async render_samples() {
    const app = this.app;
    const s = app.settings;
    const target = this.targetPad;
    this.body.innerHTML = `
      ${target != null ? `<h3>CHOOSE A SAMPLE FOR PAD ${target + 1}</h3>` : ''}
      <h3>SAMPLE SOURCE</h3>
      <div class="menu-row"><label>Eject button opens</label>
        <div class="seg" data-source>
          <button data-v="files">PHONE FILES</button><button data-v="library">APP LIBRARY</button>
        </div>
      </div>
      <div class="menu-row"><label>Show every file type in the phone's file browser</label>
        <button class="switch ${s.acceptAnyFile ? 'on' : ''}" data-any>${s.acceptAnyFile ? 'ON' : 'OFF'}</button>
      </div>
      <p class="note">Android decodes MP3, WAV, AAC, FLAC and OGG itself. The original file is never changed; a copy is kept in the app library so projects can reopen it.</p>
      <div class="menu-row"><button class="mini-btn" data-browse>${target != null ? `LOAD A FILE ONTO PAD ${target + 1}` : 'ADD FILES TO LIBRARY'}</button></div>
      <h3>LOADED IN THIS PROJECT</h3>
      <div class="list" data-loaded></div>
      <h3>APP LIBRARY</h3>
      <div class="list" data-library><div class="note">Loading…</div></div>`;

    const seg = this.body.querySelector('[data-source]');
    seg.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', b.dataset.v === s.sampleSource);
      b.onclick = () => {
        app.updateSettings({ sampleSource: b.dataset.v });
        this.refresh();
      };
    });
    this.body.querySelector('[data-any]').onclick = () => {
      app.updateSettings({ acceptAnyFile: !s.acceptAnyFile });
      this.refresh();
    };
    this.body.querySelector('[data-browse]').onclick = () => {
      if (target != null) app.pickFile(target);
      else app.pickFile(null);
    };

    const loaded = this.body.querySelector('[data-loaded]');
    const pads = app.project.pads.filter((p) => p.sampleId);
    loaded.innerHTML = pads.length ? '' : '<div class="note">No samples loaded on pads yet.</div>';
    for (const pad of pads) {
      const buf = app.bufferFor(pad);
      const row = document.createElement('div');
      row.className = 'list-item';
      row.innerHTML = `<span class="pad-num">${pad.index + 1}</span>
        <div class="grow">${escapeHtml(pad.name)}<div class="sub">${buf ? buf.duration.toFixed(2) + 'S · ' : ''}${pad.bpm} BPM · ${pad.tempoMode.toUpperCase()} · ${pad.loop ? 'LOOP' : 'ONE-SHOT'}${pad.index >= app.project.layout ? ' · HIDDEN BY LAYOUT' : ''}</div></div>
        <button class="mini-btn" data-ctl>CONTROLS</button><button class="mini-btn danger" data-clear>CLEAR PAD</button>`;
      row.querySelector('[data-ctl]').onclick = () => {
        this.close();
        app.openControls(pad.index);
      };
      row.querySelector('[data-clear]').onclick = () => {
        app.clearPad(pad.index);
        this.refresh();
      };
      loaded.appendChild(row);
    }

    const lib = this.body.querySelector('[data-library]');
    const samples = (await storage.listSamples()).sort((a, b) => b.addedAt - a.addedAt);
    lib.innerHTML = samples.length ? '' : '<div class="note">The library is empty. Samples you load are kept here.</div>';
    for (const smp of samples) {
      const usedOn = app.project.pads.filter((p) => p.sampleId === smp.id).map((p) => p.index);
      const row = document.createElement('div');
      row.className = 'list-item';
      const picks = app.project.pads
        .map(
          (p) =>
            `<button data-pad="${p.index}" class="${usedOn.includes(p.index) ? 'used' : ''} ${target === p.index ? 'target' : ''}" title="Load onto pad ${p.index + 1}">${p.index + 1}</button>`
        )
        .join('');
      row.innerHTML = `<div class="grow">${escapeHtml(smp.name)}<div class="sub">${(smp.size / 1024).toFixed(0)} KB${usedOn.length ? ' · ON PAD ' + usedOn.map((i) => i + 1).join(', ') : ''}</div></div>
        <div class="pad-pick">${picks}</div>
        <button class="mini-btn danger" data-del ${usedOn.length ? 'disabled style="opacity:.3"' : ''}>✕</button>`;
      row.querySelectorAll('[data-pad]').forEach(
        (b) =>
          (b.onclick = async () => {
            const i = Number(b.dataset.pad);
            await app.loadSampleIdToPad(i, smp.id);
            if (target != null) this.close();
            else this.refresh();
          })
      );
      row.querySelector('[data-del]').onclick = async () => {
        if (usedOn.length) return;
        if (confirm(`Remove "${smp.name}" from the library? Saved projects that use it will no longer find it.`)) {
          await storage.deleteSample(smp.id);
          this.refresh();
        }
      };
      lib.appendChild(row);
    }
  }

  // ---- Audio ---------------------------------------------------------------

  render_audio() {
    const app = this.app;
    const s = app.settings;
    const seg = (key, options) =>
      `<div class="seg" data-key="${key}">${options
        .map(([v, label]) => `<button data-v="${v}" class="${String(s[key]) === String(v) ? 'active' : ''}">${label}</button>`)
        .join('')}</div>`;
    this.body.innerHTML = `
      <h3>STRETCH &amp; REPITCH</h3>
      <div class="menu-row"><label>Tempo matching</label><span class="note" style="flex:2">REPITCH — speed and pitch move together, like vinyl. Time-stretch is never used.</span></div>
      <div class="menu-row"><label>Pitch knob</label>${seg('pitchMode', [
        ['keep-speed', 'KEEP SPEED'],
        ['vinyl', 'VINYL'],
      ])}</div>
      <p class="note">KEEP SPEED shifts pitch without changing speed (a grainy delay-line shifter; its artifacts are part of the sound). VINYL makes the pitch knob change speed too.</p>
      <div class="menu-row"><label>Glide length</label>${seg('glideBars', [
        [1, '1 BAR'],
        [2, '2'],
        [4, '4'],
        [8, '8'],
      ])}</div>
      <h3>PLAYING</h3>
      <div class="menu-row"><label>Hold time (longer press = plays only while held)</label>${seg('holdMs', [
        [150, '150MS'],
        [220, '220MS'],
        [320, '320MS'],
      ])}</div>
      <h3>LATENCY</h3>
      <div class="menu-row"><label>Audio buffer</label>${seg('latencyHint', [
        ['interactive', 'LOWEST'],
        ['balanced', 'BALANCED'],
        ['playback', 'SAFE'],
      ])}</div>
      <p class="note">Lowest is best for playing live; if the sound crackles on an older phone, try Balanced.${app.engine.native ? '' : " Changing this restarts the app's audio."}</p>
      <div class="menu-row"><label>Audio engine</label><span class="note" style="flex:2" data-lat>${app.engine.latencyText()}</span></div>
      <div class="menu-row"><label>Overdub timing compensation</label>
        <button class="switch ${s.overdubCompAuto ? 'on' : ''}" data-comp-auto>${s.overdubCompAuto ? 'AUTO' : 'MANUAL'}</button>
        <input class="menu-input" data-comp-ms type="number" inputmode="numeric" style="width:80px" value="${s.overdubCompMs}" ${s.overdubCompAuto ? 'disabled' : ''} /> <span class="note">MS</span>
      </div>
      <p class="note">You hear the loop slightly late and play along with what you hear, so overdubs are moved earlier by this much to land in time.</p>`;

    this.body.querySelectorAll('.seg[data-key]').forEach((el) => {
      const key = el.dataset.key;
      el.querySelectorAll('button').forEach(
        (b) =>
          (b.onclick = () => {
            const raw = b.dataset.v;
            const value = typeof s[key] === 'number' ? Number(raw) : raw;
            app.updateSettings({ [key]: value });
            this.refresh();
          })
      );
    });
    this.body.querySelector('[data-comp-auto]').onclick = () => {
      app.updateSettings({ overdubCompAuto: !s.overdubCompAuto });
      this.refresh();
    };
    this.body.querySelector('[data-comp-ms]').onchange = (e) =>
      app.updateSettings({ overdubCompMs: Math.max(0, Math.min(500, Number(e.target.value) || 0)) });
  }

  // ---- Themes --------------------------------------------------------------

  render_themes() {
    const app = this.app;
    this.body.innerHTML = `<h3>THEMES</h3><div class="theme-swatches"></div>`;
    const wrap = this.body.querySelector('.theme-swatches');
    for (const t of THEMES) {
      const b = document.createElement('button');
      b.className = `theme-swatch ${app.settings.theme === t.id ? 'active' : ''}`;
      b.style.background = t.chips[0];
      b.style.color = t.chips[2];
      b.innerHTML = `${t.name}<div class="chips">${t.chips.map((c) => `<i style="background:${c};box-shadow:0 0 0 1px #000"></i>`).join('')}</div>`;
      b.onclick = () => {
        app.updateSettings({ theme: t.id });
        this.refresh();
      };
      wrap.appendChild(b);
    }
  }

  // ---- Plugins -------------------------------------------------------------

  render_plugins() {
    const app = this.app;
    const pm = app.plugins;
    this.body.innerHTML = `
      <h3>INSERT CHAIN · PAD BUS</h3>
      <div data-chain></div>
      <h3>AVAILABLE</h3>
      <div class="list" data-available></div>
      <div class="menu-row"><button class="mini-btn" data-load>LOAD PLUGIN FILE (.JS)</button></div>
      <p class="note">Plugins are modules in the app's own format ("pjs-plugin/1", see PLUGINS.md), added later by us or by anyone who follows it. Phones can't run desktop VSTs and Android has no shared plugin standard. Only load plugin files you trust: a plugin is code that runs inside the app.${app.engine.native ? ' In the Android app the built-in plugins run in the native engine; plugins loaded from files are Web Audio code and run only in the browser version.' : ''}</p>`;

    const chain = this.body.querySelector('[data-chain]');
    if (!pm.chain.length) chain.innerHTML = '<div class="note">No plugins in the chain. Add one below.</div>';
    pm.chain.forEach((slot, n) => {
      const el = document.createElement('div');
      el.className = 'plugin-slot';
      el.innerHTML = `<div class="menu-row"><span class="pad-num">${n + 1}</span><label>${escapeHtml(slot.def.name)}</label>
        <button class="switch ${slot.enabled ? 'on' : ''}" data-en>${slot.enabled ? 'ON' : 'BYPASS'}</button>
        <button class="mini-btn danger" data-rm>REMOVE</button></div><div class="knob-row"></div>`;
      el.querySelector('[data-en]').onclick = () => {
        pm.setEnabled(slot, !slot.enabled);
        this.refresh();
      };
      el.querySelector('[data-rm]').onclick = () => {
        pm.removeFromChain(slot);
        this.refresh();
      };
      const row = el.querySelector('.knob-row');
      for (const p of slot.def.params || []) {
        const k = createKnob({
          label: p.label || p.id.toUpperCase(),
          min: p.min,
          max: p.max,
          value: slot.values[p.id],
          def: p.default,
          size: 'sm',
          format: (v) => (Math.abs(p.max - p.min) > 4 ? v.toFixed(1) : v.toFixed(2)),
          onChange: (v) => pm.setParam(slot, p.id, v),
        });
        row.appendChild(k.el);
      }
      chain.appendChild(el);
    });

    const avail = this.body.querySelector('[data-available]');
    for (const [id, { def, builtin }] of pm.available) {
      const row = document.createElement('div');
      row.className = 'list-item';
      row.innerHTML = `<div class="grow">${escapeHtml(def.name)}<div class="sub">${builtin ? 'BUILT IN' : 'USER'} · ${escapeHtml(def.author || '')} ${escapeHtml(def.version || '')}</div></div>
        ${!builtin && app.engine.native ? '<span class="sub">BROWSER ONLY</span>' : '<button class="mini-btn" data-add>ADD</button>'}${builtin ? '' : '<button class="mini-btn danger" data-rm>✕</button>'}`;
      const add = row.querySelector('[data-add]');
      if (add) add.onclick = () => {
        pm.addToChain(id);
        this.refresh();
      };
      row.querySelector('[data-rm]')?.addEventListener('click', async () => {
        if (confirm(`Remove plugin "${def.name}"?`)) {
          await pm.removeUserPlugin(id);
          this.refresh();
        }
      });
      avail.appendChild(row);
    }
    this.body.querySelector('[data-load]').onclick = () => document.getElementById('pluginFileInput').click();
  }
}
