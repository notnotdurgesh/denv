export const keyStore = {
  db: null as IDBDatabase | null,
  async init() {
    if (this.db) return;
    return new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("SynkryptKeyStore", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("keys");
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
