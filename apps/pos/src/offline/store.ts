/**
 * Stockage local du poste (ADR-0023) : IndexedDB, qui survit à une coupure de courant et à un
 * redémarrage. Deux magasins : `kv` (catalogue, droits, caisse, identifiants hors-ligne) et
 * `outbox` (ventes en attente d'envoi). Sans IndexedDB (tests), une mémoire temporaire le remplace.
 */

const DB_NAME = 'pharvo-pos';
const DB_VERSION = 1;

export interface OutboxRecord {
  id: string;
  [key: string]: unknown;
}

interface Backend {
  get<T>(store: 'kv' | 'outbox', key: string): Promise<T | undefined>;
  put(store: 'kv' | 'outbox', key: string, value: unknown): Promise<void>;
  all<T>(store: 'outbox'): Promise<T[]>;
  remove(store: 'kv' | 'outbox', key: string): Promise<void>;
}

function memoryBackend(): Backend {
  const stores = { kv: new Map<string, unknown>(), outbox: new Map<string, unknown>() };
  const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
  return {
    get: async (s, k) => clone(stores[s].get(k)) as never,
    put: async (s, k, v) => void stores[s].set(k, clone(v)),
    all: async (s) => [...stores[s].values()].map(clone) as never,
    remove: async (s, k) => void stores[s].delete(k),
  };
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function indexedDbBackend(factory: IDBFactory): Backend {
  let opening: Promise<IDBDatabase> | null = null;
  const open = () =>
    (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const tx = async (store: 'kv' | 'outbox', mode: IDBTransactionMode) =>
    (await open()).transaction(store, mode).objectStore(store);
  return {
    get: async (s, k) => request((await tx(s, 'readonly')).get(k)),
    put: async (s, k, v) => {
      // L'écriture est confirmée seulement quand la transaction est validée sur le disque.
      const store = await tx(s, 'readwrite');
      store.put(v, k);
      await new Promise<void>((resolve, reject) => {
        store.transaction.oncomplete = () => resolve();
        store.transaction.onerror = () => reject(store.transaction.error);
        store.transaction.onabort = () => reject(store.transaction.error);
      });
    },
    all: async (s) => request((await tx(s, 'readonly')).getAll()),
    remove: async (s, k) => {
      await request((await tx(s, 'readwrite')).delete(k));
    },
  };
}

let backend: Backend =
  typeof indexedDB === 'undefined' ? memoryBackend() : indexedDbBackend(indexedDB);

/** Tests : repart d'un stockage vide. */
export function resetLocalStore(): void {
  backend = memoryBackend();
}

/**
 * Tests de coupure : branche le poste sur cette IndexedDB (simulée). Rappeler avec la même
 * fabrique, après avoir rechargé les modules, revient à redémarrer le poste sur le même disque.
 */
export function useIndexedDbForTests(factory: IDBFactory): void {
  backend = indexedDbBackend(factory);
}

export const kv = {
  get: <T>(key: string) => backend.get<T>('kv', key),
  set: (key: string, value: unknown) => backend.put('kv', key, value),
  remove: (key: string) => backend.remove('kv', key),
};

export const outboxStore = {
  get: <T extends OutboxRecord>(id: string) => backend.get<T>('outbox', id),
  put: <T extends OutboxRecord>(record: T) => backend.put('outbox', record.id, record),
  all: <T extends OutboxRecord>() => backend.all<T>('outbox'),
  remove: (id: string) => backend.remove('outbox', id),
};
