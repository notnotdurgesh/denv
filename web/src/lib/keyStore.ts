export const keyStore = {
  db: null as IDBDatabase | null,
  async init() {
    if (this.db) return;
    return new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("DenVKeyStore", 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        // Only create if doesn't exist (handles upgrade from v1)
        if (!db.objectStoreNames.contains("keys")) {
          db.createObjectStore("keys");
        }
      };
      request.onsuccess = () => {
        this.db = request.result;
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
  },
  async set(key: string, value: CryptoKey) {
    await this.init();
    return new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction("keys", "readwrite");
      tx.objectStore("keys").put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
  async get(key: string): Promise<CryptoKey | undefined> {
    await this.init();
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction("keys", "readonly");
      const request = tx.objectStore("keys").get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  },
  async delete(key: string) {
    await this.init();
    return new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction("keys", "readwrite");
      tx.objectStore("keys").delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
  async clear() {
    await this.init();
    return new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction("keys", "readwrite");
      tx.objectStore("keys").clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
};
