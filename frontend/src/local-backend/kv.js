// Minimal key-value layer used by the on-device backend. Two implementations with the
// same interface: IndexedDB in the Android WebView, plain Maps in Node tests.
//   get(store, key) -> value | undefined
//   getAll(store)   -> value[]
//   write(ops)      -> applies [{ store, key, value } | { store, key, delete: true }] atomically
export const STORES = ['state', 'episodes', 'revisions', 'classifications', 'reviews'];

export class MemoryKV {
  constructor() { this.data = new Map(STORES.map(name => [name, new Map()])); }
  async get(store, key) { return structuredClone(this.data.get(store).get(key)); }
  async getAll(store) { return [...this.data.get(store).values()].map(value => structuredClone(value)); }
  async write(ops) {
    for (const op of ops) {
      if (op.delete) this.data.get(op.store).delete(op.key);
      else this.data.get(op.store).set(op.key, structuredClone(op.value));
    }
  }
  async clear() { for (const store of this.data.values()) store.clear(); }
}

const request = req => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

export class IndexedDbKV {
  constructor(name = 'ted-local') { this.name = name; }
  open() {
    if (!this.database) this.database = new Promise((resolve, reject) => {
      const req = indexedDB.open(this.name, 1);
      req.onupgradeneeded = () => { for (const name of STORES) if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error('Stocarea locală a aplicației nu este disponibilă.'));
    });
    return this.database;
  }
  async get(store, key) { return request((await this.open()).transaction(store).objectStore(store).get(key)); }
  async getAll(store) { return request((await this.open()).transaction(store).objectStore(store).getAll()); }
  async write(ops) {
    const database = await this.open();
    const transaction = database.transaction([...new Set(ops.map(op => op.store))], 'readwrite');
    for (const op of ops) {
      const store = transaction.objectStore(op.store);
      if (op.delete) store.delete(op.key); else store.put(op.value, op.key);
    }
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = transaction.onabort = () => reject(new Error('Salvarea locală a eșuat.'));
    });
  }
  async clear() {
    const database = await this.open();
    const transaction = database.transaction(STORES, 'readwrite');
    for (const name of STORES) transaction.objectStore(name).clear();
    await new Promise((resolve, reject) => { transaction.oncomplete = resolve; transaction.onerror = () => reject(transaction.error); });
  }
}
