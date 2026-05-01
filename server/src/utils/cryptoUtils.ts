/**
 * Crypto Utilities
 * 
 * Encryption/decryption utilities for secret rotation service.
 * Uses AES-256-GCM for authenticated encryption.
 */

import crypto from 'crypto';
import logger from './logger';

export interface EncryptedPayload {
  iv: string;
  content: string;
  tag: string;
}

/**
 * Encrypt data using AES-256-GCM
 */
export function encryptSymmetric(plaintext: string, key: string): EncryptedPayload {
  try {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
      iv: iv.toString('hex'),
      content: encrypted.toString('hex'),
      tag: tag.toString('hex'),
    };
  } catch (err: any) {
    logger.error({ err: err.message }, 'Symmetric encryption failed');
    throw err;
  }
}

/**
 * Decrypt data using AES-256-GCM
 */
export function decryptSymmetric(payload: EncryptedPayload, key: string): string {
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      Buffer.from(key, 'hex'),
      Buffer.from(payload.iv, 'hex')
    );
    decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(payload.content, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch (err: any) {
    logger.error({ err: err.message }, 'Symmetric decryption failed');
    throw err;
  }
}

/**
 * Generate a random key for encryption
 */
export function generateEncryptionKey(length: number = 32): string {
  return crypto.randomBytes(length).toString('hex');
}

/**
 * Hash a value using SHA-256
 */
export function hashValue(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export default {
  encryptSymmetric,
  decryptSymmetric,
  generateEncryptionKey,
  hashValue,
};
