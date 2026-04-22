import crypto from "crypto";

export function encryptSymmetric(plaintext: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, "base64");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  let encrypted = cipher.update(plaintext, "utf8", "base64");
  encrypted += cipher.final("base64");
  const authTag = cipher.getAuthTag().toString("base64");
  return `${iv.toString("base64")}:${authTag}:${encrypted}`;
}

export function decryptSymmetric(ciphertext: string | { encrypted: string; iv: string; authTag: string } | any, keyBase64: string): string {
  const key = Buffer.from(keyBase64, "base64");
  
  let ivBase64: string | undefined, authTagBase64: string | undefined, encBase64: string | undefined;
  if (typeof ciphertext === "string") {
    const parts = ciphertext.split(":");
    ivBase64 = parts[0];
    authTagBase64 = parts[1];
    encBase64 = parts[2];
  } else if (ciphertext && typeof ciphertext === "object") {
    ivBase64 = ciphertext.iv;
    authTagBase64 = ciphertext.authTag;
    encBase64 = ciphertext.encrypted || ciphertext.ciphertext || ciphertext.value;
  } else {
      throw new Error(`Invalid ciphertext format: ${JSON.stringify(ciphertext)}`);
  }

  if (!ivBase64 || !authTagBase64 || !encBase64) {
    throw new Error(`Invalid ciphertext parts: iv=${ivBase64}, authTag=${authTagBase64}, enc=${encBase64}`);
  }

  const iv = Buffer.from(ivBase64, "base64");
  const authTag = Buffer.from(authTagBase64, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  let decrypted: string = decipher.update(encBase64, "base64", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

export function encryptAsymmetric(plaintext: string, publicKeyBase64: string): string {
  const publicKey = crypto.createPublicKey({
    key: Buffer.from(publicKeyBase64, "base64"),
    format: "der",
    type: "spki",
  });
  const encrypted = crypto.publicEncrypt(
    {
      key: publicKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha256",
    },
    Buffer.from(plaintext, "utf8")
  );
  return encrypted.toString("base64");
}

export function decryptAsymmetric(privateKeyPem: string, ciphertextBase64: string): string {
  const privateKey = crypto.createPrivateKey({
    key: privateKeyPem,
    format: "pem",
    type: "pkcs8",
  });
  const decrypted = crypto.privateDecrypt(
    {
      key: privateKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha256",
    },
    Buffer.from(ciphertextBase64, "base64")
  );
  return decrypted.toString("utf8");
}
