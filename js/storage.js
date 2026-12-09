// On-phone storage (IndexedDB): the sample library, saved projects, the
// autosaved session and user plugins. Samples are stored as the original
// file bytes; the original file is never changed.

const DB_NAME = 'pocket-jam-station';
const DB_VERSION = 1;
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('samples')) db.createObjectStore('samples', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'name' });
      if (!db.objectStoreNames.contains('plugins')) db.createObjectStore('plugins', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then((r) => (result = r));
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function sampleIdFor(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash).subarray(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

export const storage = {
  async putSample(sample) {
    return tx('samples', 'readwrite', (s) => reqP(s.put({ ...sample, addedAt: sample.addedAt || Date.now() })));
  },
  async getSample(id) {
    return tx('samples', 'readonly', (s) => reqP(s.get(id)));
  },
  async listSamples() {
    // Metadata only would be nicer, but IndexedDB returns whole records; samples are small enough.
    const all = await tx('samples', 'readonly', (s) => reqP(s.getAll()));
    return all.map(({ id, name, type, addedAt, bytes }) => ({ id, name, type, addedAt, size: bytes.byteLength }));
  },
  async deleteSample(id) {
    return tx('samples', 'readwrite', (s) => reqP(s.delete(id)));
  },

  async putProject(name, project) {
    return tx('projects', 'readwrite', (s) => reqP(s.put({ name, savedAt: Date.now(), project })));
  },
  async getProject(name) {
    return tx('projects', 'readonly', (s) => reqP(s.get(name)));
  },
  async listProjects() {
    const all = await tx('projects', 'readonly', (s) => reqP(s.getAll()));
    return all
      .filter((p) => !p.name.startsWith('__'))
      .map(({ name, savedAt }) => ({ name, savedAt }))
      .sort((a, b) => b.savedAt - a.savedAt);
  },
  async deleteProject(name) {
    return tx('projects', 'readwrite', (s) => reqP(s.delete(name)));
  },

  async putPlugin(plugin) {
    return tx('plugins', 'readwrite', (s) => reqP(s.put(plugin)));
  },
  async listPlugins() {
    return tx('plugins', 'readonly', (s) => reqP(s.getAll()));
  },
  async deletePlugin(id) {
    return tx('plugins', 'readwrite', (s) => reqP(s.delete(id)));
  },
};

export const AUTOSAVE_KEY = '__autosave__';
