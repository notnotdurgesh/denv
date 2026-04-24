/**
 * SERVER_SECRET Rotation Script
 *
 * Re-encrypts all user_assets encrypted_value fields from OLD_SERVER_SECRET
 * to NEW_SERVER_SECRET using AES-256-GCM.
 *
 * Usage:
 *   OLD_SERVER_SECRET=<64-char-hex> NEW_SERVER_SECRET=<64-char-hex> bun run server/scripts/rotate_server_secret.ts
 *
 * Safety guarantees:
 * - Runs inside a single DB transaction — all-or-nothing
 * - Validates both keys before touching any data
 * - Verifies decryption succeeds before writing new ciphertext
 * - Dry-run mode: set DRY_RUN=true to validate without writing
 * - Reports per-asset success/failure with asset IDs for manual recovery
 *
 * After running:
 * 1. Update SERVER_SECRET in your environment to NEW_SERVER_SECRET
 * 2. Restart the server
 * 3. Verify the server starts and assets are accessible
 */

import crypto from 'crypto';
import { Pool } from 'pg';
import logger from '../src/utils/logger';

// ─── Key helpers ─────────────────────────────────────────────────────────────

function parseKey(hexStr: string, name: string): Buffer {
  if (!hexStr || hexStr.length < 64) {
    throw new Error(`${name} must be at least a 64-character hex string. Got ${hexStr?.length ?? 0} chars.`);
  }
  const buf = Buffer.from(hexStr.slice(0, 64), 'hex');
  if (buf.length !== 32) {
    throw new Error(`${name} produced ${buf.length} bytes — expected 32. Ensure it is valid hex.`);
  }
  return buf;
}

function decryptWithKey(key: Buffer, data: { iv: string; content: string; tag: string }): string {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(data.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(data.tag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(data.content, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function encryptWithKey(key: Buffer, plaintext: string): { iv: string; content: string; tag: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    content: encrypted.toString('hex'),
    tag: tag.toString('hex'),
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function run() {
  const oldSecretHex = process.env.OLD_SERVER_SECRET;
  const newSecretHex = process.env.NEW_SERVER_SECRET;
  const dryRun = process.env.DRY_RUN === 'true';

  // Validate inputs before touching the database
  if (!oldSecretHex) {
    logger.error('OLD_SERVER_SECRET environment variable is required.');
    process.exit(1);
  }
  if (!newSecretHex) {
    logger.error('NEW_SERVER_SECRET environment variable is required.');
    process.exit(1);
  }
  if (oldSecretHex === newSecretHex) {
    logger.error('OLD_SERVER_SECRET and NEW_SERVER_SECRET must be different.');
    process.exit(1);
  }

  let oldKey: Buffer;
  let newKey: Buffer;
  try {
    oldKey = parseKey(oldSecretHex, 'OLD_SERVER_SECRET');
    newKey = parseKey(newSecretHex, 'NEW_SERVER_SECRET');
  } catch (err: any) {
    logger.error({ err: err.message }, 'Key validation failed');
    process.exit(1);
  }

  if (dryRun) {
    logger.info('DRY_RUN=true — will validate decryption but NOT write any changes.');
  }

  // Connect directly (not via the app pool which reads SERVER_SECRET from env)
  const pool = new Pool({
    connectionString:
      process.env.DATABASE_URL ||
      `postgresql://${process.env.DB_USER || process.env.POSTGRES_USER || 'synkrypt'}:${process.env.DB_PASSWORD || process.env.POSTGRES_PASSWORD || ''}@${process.env.DB_HOST || 'localhost'}:${process.env.DB_PORT || '5432'}/${process.env.DB_NAME || process.env.POSTGRES_DB || 'synkrypt'}`,
  });

  const client = await pool.connect();

  try {
    // Fetch all assets
    const { rows: assets } = await client.query(
      'SELECT id, name, encrypted_value FROM user_assets ORDER BY created_at ASC'
    );

    logger.info({ count: assets.length, dryRun }, 'Starting SERVER_SECRET rotation');

    if (assets.length === 0) {
      logger.info('No user_assets found — nothing to rotate.');
      return;
    }

    // Pre-validate: attempt to decrypt every asset with the old key before
    // starting the transaction. This catches key mismatches early without
    // any partial writes.
    const decryptedValues: Map<string, string> = new Map();
    const failedAssets: Array<{ id: string; name: string; error: string }> = [];

    logger.info('Phase 1: Validating decryption of all assets with OLD_SERVER_SECRET...');
    for (const asset of assets) {
      try {
        const plaintext = decryptWithKey(oldKey, asset.encrypted_value);
        decryptedValues.set(asset.id, plaintext);
      } catch (err: any) {
        failedAssets.push({ id: asset.id, name: asset.name, error: err.message });
      }
    }

    if (failedAssets.length > 0) {
      logger.error(
        { failedCount: failedAssets.length, failures: failedAssets },
        'Phase 1 FAILED: Some assets could not be decrypted with OLD_SERVER_SECRET. ' +
        'Aborting — no changes written. Check that OLD_SERVER_SECRET is correct.'
      );
      process.exit(1);
    }

    logger.info({ count: decryptedValues.size }, 'Phase 1 complete — all assets decrypted successfully.');

    if (dryRun) {
      logger.info('DRY_RUN complete — all assets validated. No changes written.');
      return;
    }

    // Phase 2: Re-encrypt all assets and write in a single transaction
    logger.info('Phase 2: Re-encrypting and writing all assets in a transaction...');
    await client.query('BEGIN');

    let successCount = 0;
    for (const asset of assets) {
      const plaintext = decryptedValues.get(asset.id)!;
      const newEncrypted = encryptWithKey(newKey, plaintext);

      await client.query(
        'UPDATE user_assets SET encrypted_value = $1, updated_at = now() WHERE id = $2',
        [newEncrypted, asset.id]
      );
      successCount++;
    }

    await client.query('COMMIT');

    logger.info(
      { successCount, totalAssets: assets.length },
      'Phase 2 complete — all assets re-encrypted and committed successfully. ' +
      'Now update SERVER_SECRET in your environment and restart the server.'
    );
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    logger.error({ err: err.message }, 'Rotation FAILED — transaction rolled back. No changes were written.');
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

// Entry point
run().catch((err) => {
  logger.error({ err: err.message }, 'Unexpected error during rotation');
  process.exit(1);
});
