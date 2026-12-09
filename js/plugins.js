// Plugins: modules in the app's own format (see PLUGINS.md), inserted in a
// chain on the pad bus. Built-in plugins ship with the app; user plugins are
// loaded from a .js file and kept on the phone.

import { storage } from './storage.js';

export const PLUGIN_FORMAT = 'pjs-plugin/1';
const BUILTINS = ['../plugins/tape-saturator.js', '../plugins/lofi-crusher.js'];
const CHAIN_KEY = 'pjs.plugins.chain';

export function validatePlugin(def) {
  if (!def || typeof def !== 'object') throw new Error('Plugin must export a default object');
  if (def.format !== PLUGIN_FORMAT) throw new Error(`Plugin format must be "${PLUGIN_FORMAT}"`);
  if (!def.id || !def.name) throw new Error('Plugin needs an id and a name');
  if (typeof def.create !== 'function') throw new Error('Plugin needs a create(ctx) function');
  if (def.params && !Array.isArray(def.params)) throw new Error('params must be an array');
  return def;
}

export class PluginManager {
  constructor(engine) {
    this.engine = engine;
    this.available = new Map(); // id -> { def, builtin }
    this.chain = []; // { id, enabled, values, instance }
    this.onChange = () => {};
  }

  async init() {
    for (const path of BUILTINS) {
      try {
        const mod = await import(new URL(path, import.meta.url));
        const def = validatePlugin(mod.default);
        this.available.set(def.id, { def, builtin: true });
      } catch (err) {
        console.warn('Built-in plugin failed', path, err);
      }
    }
    for (const rec of await storage.listPlugins()) {
      try {
        const def = await importCode(rec.code);
        this.available.set(def.id, { def, builtin: false });
      } catch (err) {
        console.warn('User plugin failed', rec.id, err);
      }
    }
    let saved = [];
    try {
      saved = JSON.parse(localStorage.getItem(CHAIN_KEY) || '[]');
    } catch {}
    for (const s of saved) {
      if (!this.available.has(s.id)) continue;
      try {
        this.addToChain(s.id, s, false);
      } catch (err) {
        console.warn('Plugin skipped', s.id, err.message);
      }
    }
    this.rebuild();
  }

  async loadUserPlugin(file) {
    const code = await file.text();
    const def = await importCode(code);
    await storage.putPlugin({ id: def.id, name: def.name, code });
    this.available.set(def.id, { def, builtin: false });
    this.onChange();
    return def;
  }

  async removeUserPlugin(id) {
    this.chain.filter((c) => c.id === id).forEach((c) => this.removeFromChain(c));
    await storage.deletePlugin(id);
    this.available.delete(id);
    this.onChange();
  }

  addToChain(id, saved = {}, rebuild = true) {
    const { def, builtin } = this.available.get(id);
    let instance;
    if (this.engine.native) {
      if (!builtin) throw new Error('Plugins loaded from files run only in the browser version');
      instance = this.engine.createNativePlugin(def);
    } else {
      instance = def.create(this.engine.ctx);
    }
    const values = {};
    for (const p of def.params || []) {
      values[p.id] = saved.values?.[p.id] ?? p.default;
      instance.setParam?.(p.id, values[p.id]);
    }
    const slot = { id, def, enabled: saved.enabled ?? true, values, instance };
    this.chain.push(slot);
    if (rebuild) this.rebuild();
    return slot;
  }

  removeFromChain(slot) {
    this.chain = this.chain.filter((c) => c !== slot);
    this.rebuild();
    try {
      slot.instance.dispose?.();
    } catch {}
  }

  setEnabled(slot, on) {
    slot.enabled = on;
    this.rebuild();
  }

  setParam(slot, id, v) {
    slot.values[id] = v;
    slot.instance.setParam?.(id, v);
    this.persist();
  }

  rebuild() {
    // Disconnect every instance output, then re-splice the enabled ones.
    for (const c of this.chain) {
      try {
        c.instance.output?.disconnect();
      } catch {}
    }
    this.engine.setInsertChain(this.chain.filter((c) => c.enabled).map((c) => c.instance));
    this.persist();
    this.onChange();
  }

  persist() {
    localStorage.setItem(
      CHAIN_KEY,
      JSON.stringify(this.chain.map(({ id, enabled, values }) => ({ id, enabled, values })))
    );
  }
}

async function importCode(code) {
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  try {
    const mod = await import(url);
    return validatePlugin(mod.default);
  } finally {
    URL.revokeObjectURL(url);
  }
}
