import crypto from 'crypto';
import logger from './logger';

type EncryptedPayload = {
  iv: string;
  content: string;
  tag: string;
};

// HARD-04 FIX: Cache SYNKRYPT_SERVER_KEY at module load time. If unset or invalid,
// crash immediately. Reading from env on every call is a performance hit and
// creates inconsistency if the env var changes at runtime.
const SERVER_KEY_HEX = process.env.SYNKRYPT_SERVER_KEY;
if (!SERVER_KEY_HEX || SERVER_KEY_HEX.length !== 64) {
  logger.error('SYNKRYPT_SERVER_KEY must be set to a 64-character hex string for server-side crypto. Refusing to start.');
  throw new Error('SYNKRYPT_SERVER_KEY must be set to a 64-character hex string for server-side crypto.');
}
const CACHED_SERVER_KEY = Buffer.from(SERVER_KEY_HEX, 'hex');

function getServerKey() {
  return CACHED_SERVER_KEY;
}

export function randomHex(size = 32) {
  return crypto.randomBytes(size).toString('hex');
}

export function encryptForServer(plaintext: string): EncryptedPayload {
  try {
    const key = getServerKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    logger.debug('Data encrypted for server storage');
    return {
      iv: iv.toString('hex'),
      content: encrypted.toString('hex'),
      tag: tag.toString('hex'),
    };
  } catch (err: any) {
    logger.error({ err: err.message }, 'Encryption for server failed');
    throw err;
  }
}

export function decryptFromServer(payload: EncryptedPayload): string {
  try {
    const key = getServerKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(payload.content, 'hex')),
      decipher.final(),
    ]);
    logger.debug('Data decrypted from server storage');
    return decrypted.toString('utf8');
  } catch (err: any) {
    logger.error({ err: err.message }, 'Decryption from server failed');
    throw err;
  }
}

export function encryptSecretValue(plaintext: string, secretKeyHex: string): EncryptedPayload {
  try {
    const key = Buffer.from(secretKeyHex, 'hex');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    logger.debug('Secret value encrypted');
    return {
      iv: iv.toString('hex'),
      content: encrypted.toString('hex'),
      tag: tag.toString('hex'),
    };
  } catch (err: any) {
    logger.error({ err: err.message }, 'Secret encryption failed');
    throw err;
  }
}

export function wrapKeyForUser(publicKeyPem: string, plaintext: string): string {
  // CRITICAL FIX: Use RSA-OAEP-SHA256 (not default PKCS1v1.5) and base64 output.
  // The CLI's decryptAsymmetric expects:
  //   - Padding: RSA_PKCS1_OAEP_PADDING
  //   - oaepHash: sha256
  //   - Encoding: base64 (NOT hex)
  // Previous implementation used default (PKCS1v1.5) + hex — both wrong.
  try {
    const publicKey = crypto.createPublicKey({
      key: publicKeyPem,
      format: 'pem',
      type: 'spki',
    });
    const result = crypto.publicEncrypt(
      {
        key: publicKey,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      Buffer.from(plaintext, 'utf8'),
    ).toString('base64');
    logger.debug('Key wrapped for user via RSA-OAEP-SHA256');
    return result;
  } catch (err: any) {
    logger.error({ err: err.message }, 'Key wrapping failed');
    throw err;
  }
}
