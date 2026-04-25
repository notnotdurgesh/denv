// WebCrypto helpers for E2EE

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary_string = window.atob(base64);
  const len = binary_string.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary_string.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function generateRSAKeyPair() {
  // MIN-01 FIX: Reduced from 4096-bit to 2048-bit for better performance.
  // 2048-bit RSA with AES-256-GCM provides equivalent security (~128-bit).
  const keyPair = await window.crypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["encrypt", "decrypt"]
  );

  const publicKeyBuffer = await window.crypto.subtle.exportKey("spki", keyPair.publicKey);
  const privateKeyBuffer = await window.crypto.subtle.exportKey("pkcs8", keyPair.privateKey);

  const publicKeyB64 = arrayBufferToBase64(publicKeyBuffer);
  const privateKeyB64 = arrayBufferToBase64(privateKeyBuffer);

  const publicKeyPem = `-----BEGIN PUBLIC KEY-----\n${publicKeyB64.match(/.{1,64}/g)?.join('\n')}\n-----END PUBLIC KEY-----`;
  const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${privateKeyB64.match(/.{1,64}/g)?.join('\n')}\n-----END PRIVATE KEY-----`;

  return { publicKeyPem, privateKeyPem };
}

export async function importPublicKey(pem: string): Promise<CryptoKey> {
  const b64 = pem.replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\n|\r/g, "");
  const binaryDer = base64ToArrayBuffer(b64);
  return await window.crypto.subtle.importKey(
    "spki",
    binaryDer,
    { name: "RSA-OAEP", hash: "SHA-256" },
    true,
    ["encrypt"]
  );
}

export async function importPrivateKey(pem: string, extractable: boolean = false): Promise<CryptoKey> {
  // MIN-02 FIX: Default to non-extractable so stored CryptoKeys cannot have raw
  // key material exported even if IndexedDB is accessed by a malicious script.
  const b64 = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\n|\r/g, "");
  const binaryDer = base64ToArrayBuffer(b64);
  return await window.crypto.subtle.importKey(
    "pkcs8",
    binaryDer,
    { name: "RSA-OAEP", hash: "SHA-256" },
    extractable,
    ["decrypt"]
  );
}


export async function encryptAsymmetric(publicKeyPem: string, plaintext: string): Promise<string> {
  const key = await importPublicKey(publicKeyPem);
  const enc = new TextEncoder();
  const encryptedBuf = await window.crypto.subtle.encrypt(
    { name: "RSA-OAEP" },
    key,
    enc.encode(plaintext)
  );
  return arrayBufferToBase64(encryptedBuf);
}

export async function decryptAsymmetric(privateKeyPem: string, ciphertextB64: string): Promise<string> {
  const key = await importPrivateKey(privateKeyPem);
  return decryptAsymmetricWithKey(key, ciphertextB64);
}

export async function decryptAsymmetricWithKey(privateKey: CryptoKey, ciphertextB64: string): Promise<string> {
  const encryptedBuf = base64ToArrayBuffer(ciphertextB64);
  const decryptedBuf = await window.crypto.subtle.decrypt(
    { name: "RSA-OAEP" },
    privateKey,
    encryptedBuf
  );
  const dec = new TextDecoder();
  return dec.decode(decryptedBuf);
}

export async function deriveKeyFromPassword(password: string, saltHex: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const keyMaterial = await window.crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveBits", "deriveKey"]
  );
  
  // Create salt buffer from hex. If salt is arbitrary hex string:
  const salt = new Uint8Array(saltHex.match(/.{1,2}/g)!.map(byte => parseInt(byte, 16)));

  return await window.crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: salt,
      // WEB-TRUST-01 FIX: OWASP 2023 recommends 600,000 iterations for PBKDF2-SHA-256.
      // The previous value of 100,000 is no longer considered sufficient.
      iterations: 600000,
      hash: "SHA-256"
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    // WEB-TRUST-03 FIX: Must be non-extractable.
    // extractable:true allows any JS (including XSS payloads) to call exportKey('raw', key)
    // and exfiltrate the raw 256-bit AES key that protects the user's encrypted private key.
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptSymmetric(plaintext: string, key: string | CryptoKey): Promise<{ iv: string; content: string; tag: string }> {
  let cryptoKey: CryptoKey;
  if (typeof key === 'string') {
    const keyBuffer = new Uint8Array(key.match(/.{1,2}/g)!.map(b => parseInt(b, 16)));
    cryptoKey = await window.crypto.subtle.importKey(
      "raw",
      keyBuffer,
      { name: "AES-GCM", length: 256 },
      // WEB-TRUST-02 FIX: Non-extractable — no JS code (including XSS payloads) can
      // call exportKey() to steal the raw symmetric key bytes after creation.
      false,
      ["encrypt"]
    );
  } else {
    cryptoKey = key;
  }

  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const encryptedBuf = await window.crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    cryptoKey,
    enc.encode(plaintext)
  );

  // WebCrypto AES-GCM appends the 16-byte authentication tag to the end of the ciphertext
  const encryptedBytes = new Uint8Array(encryptedBuf);
  const contentBytes = encryptedBytes.slice(0, encryptedBytes.length - 16);
  const tagBytes = encryptedBytes.slice(encryptedBytes.length - 16);

  return {
    iv: Array.from(iv).map(b => b.toString(16).padStart(2, '0')).join(''),
    content: Array.from(contentBytes).map(b => b.toString(16).padStart(2, '0')).join(''),
    tag: Array.from(tagBytes).map(b => b.toString(16).padStart(2, '0')).join('')
  };
}

export async function decryptSymmetric(
  encryptedData: { iv: string; content: string; tag: string },
  key: string | CryptoKey
): Promise<string> {
  let cryptoKey: CryptoKey;
  if (typeof key === 'string') {
    const keyBuffer = new Uint8Array(key.match(/.{1,2}/g)!.map(b => parseInt(b, 16)));
    cryptoKey = await window.crypto.subtle.importKey(
      "raw",
      keyBuffer,
      { name: "AES-GCM", length: 256 },
      // WEB-TRUST-02 FIX: Non-extractable for decrypt path as well.
      false,
      ["decrypt"]
    );
  } else {
    cryptoKey = key;
  }

  const iv = new Uint8Array(encryptedData.iv.match(/.{1,2}/g)!.map(b => parseInt(b, 16)));
  const content = new Uint8Array(encryptedData.content.match(/.{1,2}/g)!.map(b => parseInt(b, 16)));
  const tag = new Uint8Array(encryptedData.tag.match(/.{1,2}/g)!.map(b => parseInt(b, 16)));

  const combined = new Uint8Array(content.length + tag.length);
  combined.set(content, 0);
  combined.set(tag, content.length);

  const decryptedBuf = await window.crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    cryptoKey,
    combined
  );

  const dec = new TextDecoder();
  return dec.decode(decryptedBuf);
}

export async function generateRandomHex(bytes: number = 32): Promise<string> {
  const buf = new Uint8Array(bytes);
  window.crypto.getRandomValues(buf);
  return Array.from(buf).map(b => b.toString(16).padStart(2, '0')).join('');
}
