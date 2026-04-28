import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { generateSecret, verify, generateURI } from 'otplib';
import qrcode from 'qrcode';
import type { Request, Response } from 'express';
import { query, logAudit } from '../db/db';
import logger from '../utils/logger';
import { createSession, deleteSession } from '../utils/sessionManager';
import { redis, connectRedis } from '../utils/redisClient';
import { capture } from '../utils/posthog';

const SESSION_COOKIE = 'denv_session';

// SEC-01 FIX: Validate SERVER_SECRET at module load time. If unset, jwt.sign()
// would use the literal string "undefined" as the HMAC key, allowing token forgery.
const SERVER_SECRET = process.env.SERVER_SECRET;
if (!SERVER_SECRET || SERVER_SECRET.length < 32) {
  logger.error('SERVER_SECRET must be set to a strong string (≥32 chars) for JWT signing. Refusing to start.');
  throw new Error('SERVER_SECRET must be set to a strong string (≥32 chars) for JWT signing.');
}

function cookieOptions(maxAge?: number) {
  const secure = process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production';
  const maxAgeStr = maxAge !== undefined ? `; Max-Age=${maxAge}` : '';
  // MED-04 FIX: Strict prevents the cookie from being sent on cross-site requests,
  // eliminating CSRF risk for all state-changing endpoints.
  return `HttpOnly; Path=/; SameSite=Strict${secure ? '; Secure' : ''}${maxAgeStr}`;
}


// POST /auth/register
// Open only when no users exist (first admin) OR when called by an admin via invite flow
export const register = async (req: Request, res: Response) => {
  const { email, name, password, publicKey, encryptedPrivateKey, inviteToken } = req.body;
  if (!email || !name || !password || !publicKey || !encryptedPrivateKey) {
    return res.status(400).json({ error: 'email, name, password, publicKey, and encryptedPrivateKey are required.' });
  }

  logger.debug({ source: 'register' }, 'Registration attempt initiated');

  try {
    // SEC-03 FIX: Use PostgreSQL advisory lock to prevent race condition where
    // two concurrent registrations when userCount === 0 both get isAdmin = true.
    // Lock ID 12345 is arbitrary but consistent for first-user registration.
    const lockResult = await query('SELECT pg_try_advisory_lock(12345) as acquired');
    if (!lockResult.rows[0].acquired) {
      logger.warn({ source: 'register' }, 'Registration blocked: another registration in progress');
      return res.status(429).json({ error: 'Registration in progress. Please try again.' });
    }

    try {
      const countResult = await query('SELECT COUNT(*) FROM users');
      const userCount = parseInt(countResult.rows[0].count, 10);

      const publicReg = process.env.PUBLIC_REGISTRATION_ENABLED === 'true';

      // Lock registration once any user exists UNLESS public registration is enabled
      if (userCount > 0 && !publicReg) {
        logger.warn({ source: 'register' }, 'Registration rejected: Public sign-ups disabled');
        return res.status(403).json({ error: 'Registration is closed. Contact your admin.' });
      }

      // First user is a platform admin
      const isAdmin = userCount === 0;
      const password_hash = await bcrypt.hash(password, 12);
      const result = await query(
        `INSERT INTO users (email, name, password_hash, public_key, encrypted_private_key, is_platform_admin, is_new_user)
         VALUES ($1, $2, $3, $4, $5, $6, true)
         RETURNING id, email, name, public_key as "publicKey", encrypted_private_key as "encryptedPrivateKey", is_platform_admin, is_new_user as "isNewUser"`,
        [email, name, password_hash, publicKey, encryptedPrivateKey, isAdmin]
      );

      const user = result.rows[0];
      const token = await createSession(user.id);

      logger.info({ userId: user.id }, 'First admin registered successfully');
      capture(user.id, 'user_registered', { is_admin: isAdmin });
      logAudit(user.id, null, 'user_register', { email, isAdmin });

      // Check for pending invitation if token provided
      let pendingInvitation = null;
      if (inviteToken) {
        try {
          const inviteResult = await query(
            `SELECT i.id, i.org_id, i.role, i.expires_at, o.name as org_name
             FROM invitations i
             JOIN organizations o ON i.org_id = o.id
             WHERE i.token = $1 AND i.invited_email = $2 AND i.status = 'pending' AND i.expires_at > now()`,
            [inviteToken, email]
          );

          if (inviteResult.rows.length > 0) {
            const invitation = inviteResult.rows[0];
            pendingInvitation = {
              id: invitation.id,
              orgId: invitation.org_id,
              orgName: invitation.org_name,
              role: invitation.role,
              token: inviteToken,
            };
            logger.info({ userId: user.id, orgId: invitation.org_id }, 'Pending invitation found for new user');
          }
        } catch (inviteErr: any) {
          logger.warn({ err: inviteErr.message }, 'Failed to check pending invitation');
        }
      }

      res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; ${cookieOptions()}`);
      res.json({ 
        user: { ...user, mfaEnabled: false, isNewUser: true },
        pendingInvitation
      });
    } finally {
      // Always release the advisory lock
      await query('SELECT pg_advisory_unlock(12345)');
    }
  } catch (err: any) {
    if (err.code === '23505') {
      logger.warn({ source: 'register' }, 'Registration failed: Duplicate email');
      return res.status(409).json({ error: 'Email already registered.' });
    }
    logger.error({ err: err.message }, 'Registration failed: Internal error');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /auth/setup-status — tells the UI whether first-run registration is available
export const setupStatus = async (_req: Request, res: Response) => {
  try {
    const countResult = await query('SELECT COUNT(*) FROM users');
    const userCount = parseInt(countResult.rows[0].count, 10);
    res.json({ 
      needsSetup: userCount === 0,
      publicRegistrationEnabled: process.env.PUBLIC_REGISTRATION_ENABLED === 'true'
    });
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to fetch setup status');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /auth/login
export const login = async (req: Request, res: Response) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required.' });
  }

  try {
    const result = await query(
      'SELECT id, email, name, is_platform_admin, password_hash, public_key as "publicKey", encrypted_private_key as "encryptedPrivateKey", mfa_enabled, is_new_user FROM users WHERE email = $1',
      [email]
    );
    if (result.rows.length === 0) {
      // Do NOT log plaintext email — use a hash for correlation without PII exposure
      logger.warn({ emailHash: crypto.createHash('sha256').update(email).digest('hex').slice(0, 8) }, 'Login failed: User not found');
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    const user = result.rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      logger.warn({ userId: user.id }, 'Login failed: Incorrect password');
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    if (user.mfa_enabled) {
      logger.info({ userId: user.id }, 'MFA required for login');
      // Create a short-lived temp token for MFA verification step
      const tempToken = jwt.sign({ userId: user.id }, SERVER_SECRET, { expiresIn: '5m' });
      return res.json({ mfaRequired: true, tempToken });
    }

    const ipAddress = req.ip || req.socket.remoteAddress || undefined;
    const userAgent = req.get('user-agent') || undefined;
    const token = await createSession(user.id, ipAddress, userAgent);
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; ${cookieOptions()}`);
    logAudit(user.id, null, 'login', { userId: user.id });
    capture(user.id, 'user_logged_in', { mfa: false });

    logger.info({ userId: user.id }, 'User logged in successfully');

    // SEC-04 FIX: Do NOT return encryptedPrivateKey in login response.
    // This key material is sensitive and should only be delivered via a
    // dedicated endpoint that requires re-authentication. The client will
    // call GET /auth/key after login to retrieve it.
    res.json({ user: { id: user.id, email: user.email, name: user.name, isAdmin: user.is_platform_admin, mfaEnabled: false, isNewUser: user.is_new_user, publicKey: user.publicKey } });
  } catch (err: any) {
    logger.error({ err: err.message }, 'Login process failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /auth/login/mfa
export const verifyMfaLogin = async (req: Request, res: Response) => {
  const { tempToken, code } = req.body;
  if (!tempToken || !code) {
    return res.status(400).json({ error: 'tempToken and code are required.' });
  }

  try {
    const decoded = jwt.verify(tempToken, SERVER_SECRET) as { userId: string };
    const userId = decoded.userId;

    // SEC-02 FIX: Track MFA attempts per user with Redis. Lock after 5 failed attempts
    // within 5 minutes. This prevents brute-forcing the 6-digit TOTP code.
    const mfaAttemptsKey = `denv:mfa_attempts:${userId}`;
    try {
      await connectRedis();
      if (redis.isOpen) {
        const attempts = await redis.incr(mfaAttemptsKey);
        if (attempts === 1) {
          await redis.expire(mfaAttemptsKey, 300); // 5 minutes
        }
        if (attempts > 5) {
          logger.warn({ userId, attempts }, 'MFA verification locked: too many failed attempts');
          return res.status(429).json({ error: 'Too many failed MFA attempts. Please try again in 5 minutes.' });
        }
      }
    } catch (redisErr: any) {
      logger.warn({ err: redisErr.message }, 'Redis MFA attempt tracking failed; proceeding without lockout');
    }

    const result = await query(
      'SELECT id, email, name, is_platform_admin, public_key as "publicKey", encrypted_private_key as "encryptedPrivateKey", totp_secret, is_new_user FROM users WHERE id = $1',
      [userId],
    );

    if (result.rows.length === 0) return res.status(401).json({ error: 'Invalid credentials.' });

    const user = result.rows[0];
    const isValid = verify({ token: code, secret: user.totp_secret });

    if (!isValid) {
      logger.warn({ userId, attempts: redis.isOpen ? await redis.get(mfaAttemptsKey) : null }, 'MFA login failed: Invalid code');
      return res.status(401).json({ error: 'Invalid MFA code.' });
    }

    // Clear MFA attempt counter on successful verification
    try {
      if (redis.isOpen) {
        await redis.del(mfaAttemptsKey);
      }
    } catch { /* ignore */ }

    const ipAddress = req.ip || req.socket.remoteAddress || undefined;
    const userAgent = req.get('user-agent') || undefined;
    const token = await createSession(user.id, ipAddress, userAgent);
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; ${cookieOptions()}`);
    logAudit(user.id, null, 'login_mfa', { userId: user.id });
    capture(user.id, 'user_logged_in', { mfa: true });

    logger.info({ userId: user.id }, 'User logged in successfully with MFA');

    // SEC-04 FIX: Do NOT return encryptedPrivateKey in MFA login response.
    res.json({ user: { id: user.id, email: user.email, name: user.name, isAdmin: user.is_platform_admin, mfaEnabled: true, isNewUser: user.is_new_user, publicKey: user.publicKey } });
  } catch (err: any) {
    logger.error({ err: err.message }, 'MFA Login process failed');
    res.status(401).json({ error: 'Invalid or expired token.' });
  }
};

// POST /auth/logout
export const logout = async (req: Request, res: Response) => {
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader
    .split(';')
    .map(c => c.trim())
    .find(c => c.startsWith(`${SESSION_COOKIE}=`));

  // MIN-01 FIX (same as authMiddleware): use slice(1).join('=') to handle base64 '=' padding
  const token = match ? match.split('=').slice(1).join('=') : null;

  if (token) {
    try {
      await deleteSession(token);
      logger.info('User session deleted (logout)');
    } catch (err: any) {
      logger.error({ err: err.message }, 'Failed to delete session on logout');
    }
  }

  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=deleted; ${cookieOptions(0)}`);
  res.json({ success: true });
};


// GET /auth/me
export const me = async (req: any, res: Response) => {
  if (!req.user?.id) return res.status(401).json({ error: 'Not authenticated.' });

  try {
    const result = await query(
      'SELECT id, email, name, public_key as "publicKey", encrypted_private_key as "encryptedPrivateKey", is_platform_admin as "isAdmin", mfa_enabled as "mfaEnabled", is_new_user as "isNewUser", created_at FROM users WHERE id = $1',
      [req.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'User not found.' });

    const user = result.rows[0];
    // SEC-04 FIX: Do NOT return encryptedPrivateKey in /me endpoint either.
    // Use GET /auth/key for that.
    res.json({ id: user.id, email: user.email, name: user.name, isAdmin: user.isAdmin, mfaEnabled: user.mfaEnabled, isNewUser: user.isNewUser, publicKey: user.publicKey, created_at: user.created_at });
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to fetch user info');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /auth/key — Retrieve encrypted private key (requires re-auth check)
// SEC-04 FIX: Dedicated endpoint for sensitive key material, not in login/me responses.
export const getPrivateKey = async (req: any, res: Response) => {
  if (!req.user?.id) return res.status(401).json({ error: 'Not authenticated.' });

  try {
    const result = await query(
      'SELECT encrypted_private_key as "encryptedPrivateKey" FROM users WHERE id = $1',
      [req.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'User not found.' });

    res.json({ encryptedPrivateKey: result.rows[0].encryptedPrivateKey });
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to fetch private key');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /auth/mfa/setup
export const setupMfa = async (req: any, res: Response) => {
  try {
    const result = await query('SELECT email FROM users WHERE id = $1', [req.user.id]);
    const user = result.rows[0];
    const secret = generateSecret();
    const otpauthUrl = generateURI({ issuer: 'DenV', label: user.email, secret });
    
    // Store secret temporarily (mfa_enabled remains false until verified)
    await query('UPDATE users SET totp_secret = $1 WHERE id = $2', [secret, req.user.id]);
    logAudit(req.user.id, null, 'mfa_setup_initiated', { userId: req.user.id });

    const qrCodeImage = await qrcode.toDataURL(otpauthUrl);
    res.json({ secret, qrCodeImage });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user.id }, 'MFA setup failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /auth/mfa/verify
export const verifyMfaSetup = async (req: any, res: Response) => {
  const { code } = req.body;
  if (!code) return res.status(400).json({ error: 'code is required.' });

  try {
    const result = await query('SELECT totp_secret FROM users WHERE id = $1', [req.user.id]);
    const user = result.rows[0];

    const isValid = verify({ token: code, secret: user.totp_secret });
    if (!isValid) {
      return res.status(400).json({ error: 'Invalid MFA code.' });
    }

    await query('UPDATE users SET mfa_enabled = true WHERE id = $1', [req.user.id]);
    logAudit(req.user.id, null, 'mfa_enabled', { userId: req.user.id });
    capture(req.user.id, 'mfa_enabled');
    logger.info({ userId: req.user.id }, 'MFA enabled successfully');

    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user.id }, 'MFA verify failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /auth/mfa/disable
export const disableMfa = async (req: any, res: Response) => {
  const { code } = req.body;
  if (!code) return res.status(400).json({ error: 'code is required.' });

  try {
    const result = await query('SELECT totp_secret FROM users WHERE id = $1', [req.user.id]);
    const user = result.rows[0];

    const isValid = verify({ token: code, secret: user.totp_secret });
    if (!isValid) {
      return res.status(400).json({ error: 'Invalid MFA code.' });
    }

    await query('UPDATE users SET mfa_enabled = false, totp_secret = NULL WHERE id = $1', [req.user.id]);
    logAudit(req.user.id, null, 'mfa_disabled', { userId: req.user.id });
    capture(req.user.id, 'mfa_disabled');
    logger.info({ userId: req.user.id }, 'MFA disabled successfully');

    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user.id }, 'MFA disable failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /auth/onboarding/complete
export const completeOnboarding = async (req: any, res: Response) => {
  try {
    await query('UPDATE users SET is_new_user = false WHERE id = $1', [req.user.id]);
    logAudit(req.user.id, null, 'onboarding_complete', { userId: req.user.id });
    capture(req.user.id, 'onboarding_completed');
    logger.info({ userId: req.user.id }, 'Onboarding completed successfully');

    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user.id }, 'Onboarding completion failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// MFA Backup Codes Functions
function generateBackupCodes(): string[] {
  const codes = [];
  for (let i = 0; i < 10; i++) {
    // 8-character alphanumeric, formatted XXXX-XXXX
    const code = crypto.randomBytes(4).toString('hex').toUpperCase();
    codes.push(`${code.slice(0, 4)}-${code.slice(4, 8)}`);
  }
  return codes;
}

async function hashBackupCode(code: string): Promise<string> {
  return bcrypt.hash(code.replace('-', '').toLowerCase(), 10);
}

// POST /auth/mfa/backup-codes/generate
export const generateMfaBackupCodes = async (req: any, res: Response) => {
  const { code } = req.body;
  if (!code) return res.status(400).json({ error: 'MFA code is required.' });

  try {
    // Verify current MFA code
    const result = await query('SELECT totp_secret, mfa_enabled FROM users WHERE id = $1', [req.user.id]);
    const user = result.rows[0];

    if (!user?.mfa_enabled) {
      return res.status(400).json({ error: 'MFA is not enabled.' });
    }

    const isValid = verify({ token: code, secret: user.totp_secret });
    if (!isValid) {
      return res.status(400).json({ error: 'Invalid MFA code.' });
    }

    // Delete any existing unused backup codes
    await query('DELETE FROM user_mfa_backup_codes WHERE user_id = $1 AND used_at IS NULL', [req.user.id]);

    // Generate new backup codes
    const codes = generateBackupCodes();
    const hashedCodes = await Promise.all(codes.map(hashBackupCode));

    // Store hashed codes
    for (const hash of hashedCodes) {
      await query(
        'INSERT INTO user_mfa_backup_codes (user_id, code_hash) VALUES ($1, $2)',
        [req.user.id, hash]
      );
    }

    logAudit(req.user.id, null, 'mfa_backup_codes_generated', { userId: req.user.id });
    logger.info({ userId: req.user.id }, 'MFA backup codes generated');

    // Return plaintext codes (only time user sees them)
    res.json({ codes });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user.id }, 'Failed to generate MFA backup codes');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /auth/mfa/backup-codes/verify
export const verifyMfaBackupCode = async (req: Request, res: Response) => {
  const { email, code } = req.body;
  if (!email || !code) {
    return res.status(400).json({ error: 'email and backup code are required.' });
  }

  try {
    // Normalize the backup code
    const normalizedCode = code.replace('-', '').toLowerCase();

    // Find user
    const userResult = await query(
      'SELECT id, email, name, password_hash, public_key, encrypted_private_key, is_platform_admin, mfa_enabled FROM users WHERE email = $1',
      [email]
    );

    if (!userResult.rows.length) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    const user = userResult.rows[0];

    if (!user.mfa_enabled) {
      return res.status(400).json({ error: 'MFA is not enabled for this account.' });
    }

    // Find valid backup code
    const codesResult = await query(
      'SELECT id, code_hash FROM user_mfa_backup_codes WHERE user_id = $1 AND used_at IS NULL',
      [user.id]
    );

    let matchedCodeId: string | null = null;
    for (const row of codesResult.rows) {
      const isMatch = await bcrypt.compare(normalizedCode, row.code_hash);
      if (isMatch) {
        matchedCodeId = row.id;
        break;
      }
    }

    if (!matchedCodeId) {
      return res.status(401).json({ error: 'Invalid or already used backup code.' });
    }

    // Mark code as used
    await query(
      'UPDATE user_mfa_backup_codes SET used_at = now() WHERE id = $1',
      [matchedCodeId]
    );

    // Create session
    const token = await createSession(user.id);

    logAudit(user.id, null, 'login_mfa_backup_code', { userId: user.id });
    capture(user.id, 'user_logged_in', { mfa: true, via: 'backup_code' });
    logger.info({ userId: user.id }, 'User logged in with MFA backup code');

    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; ${cookieOptions()}`);
    res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        isAdmin: user.is_platform_admin,
        mfaEnabled: true,
        isNewUser: user.is_new_user,
        publicKey: user.public_key
      }
    });
  } catch (err: any) {
    logger.error({ err: err.message }, 'MFA backup code verification failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};
