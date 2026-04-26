import bcrypt from "bcryptjs";
import type { Request, Response } from "express";
import { query, logAudit } from "../db/db";
import logger from "../utils/logger";
import { deleteAllUserSessions } from "../utils/sessionManager";

// GET /users — list all users with their project memberships (admin only)
export const listUsers = async (req: any, res: Response) => {
  try {
    const usersResult = await query(
      "SELECT id, email, name, is_platform_admin as \"isAdmin\", public_key as \"publicKey\", created_at FROM users ORDER BY created_at ASC",
    );

    const membershipsResult = await query(
      `SELECT pm.user_id, p.id as project_id, p.name as project_name, pm.environments, pm.preset_name, pm.expires_at
       FROM project_members pm
       JOIN projects p ON p.id = pm.project_id`,
    );

    const membershipsByUser: Record<string, any[]> = {};
    for (const m of membershipsResult.rows) {
      if (req.user && !membershipsByUser[m.user_id])
        membershipsByUser[m.user_id] = [];
      membershipsByUser[m.user_id]?.push({
        id: m.project_id,
        name: m.project_name,
        environments: m.environments,
        preset: m.preset_name,
        expires_at: m.expires_at,
      });
    }

    const users = usersResult.rows.map((u) => ({
      ...u,
      projects: membershipsByUser[u.id] || [],
    }));

    logger.debug(
      { userId: req.user.id, count: users.length },
      "Users and memberships listed",
    );
    res.json({ users });
  } catch (err: any) {
    logger.error(
      { err: err.message, userId: req.user.id },
      "Failed to list users",
    );
    res.status(500).json({ error: "Internal server error." });
  }
};

// POST /users — admin creates (invites) a user account
export const createUser = async (req: any, res: Response) => {
  const { email, name, password, isAdmin, publicKey, encryptedPrivateKey } = req.body;
  if (!email || !name || !password || !publicKey || !encryptedPrivateKey) {
    return res
      .status(400)
      .json({ error: "email, name, password, publicKey, and encryptedPrivateKey are required." });
  }

  logger.info(
    { adminId: req.user.id, isAdmin },
    "Admin creating new user",
  );

  try {
    const password_hash = await bcrypt.hash(password, 12);
    const result = await query(
      `INSERT INTO users (email, name, password_hash, is_platform_admin, public_key, encrypted_private_key)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, email, name, is_platform_admin as "isAdmin", public_key as "publicKey", created_at`,
      [email, name, password_hash, isAdmin || false, publicKey, encryptedPrivateKey],
    );
    const user = result.rows[0];
    logAudit(req.user.id, null, 'user_create', { targetUserId: user.id, email, isAdmin: isAdmin || false });
    logger.info(
      { adminId: req.user.id, userId: user.id },
      "User created successfully",
    );

    res.status(201).json({ user });
  } catch (err: any) {
    if (err.code === "23505") {
      logger.warn(
        { adminId: req.user.id },
        "User creation failed: Email already exists",
      );
      return res.status(409).json({ error: "Email already registered." });
    }
    logger.error(
      { err: err.message, adminId: req.user.id },
      "User creation process failed",
    );
    res.status(500).json({ error: "Internal server error." });
  }
};

// DELETE /users/:id — global wipe (Deletes user + memberships)
export const deleteUser = async (req: any, res: Response) => {
  const { id } = req.params;
  if (id === req.user.id)
    return res.status(400).json({ error: "Cannot delete yourself." });

  try {
    // Invalidate all active sessions for this user before deleting their record.
    // Without this, a deleted user's stolen token remains valid for up to 14 days.
    await query("DELETE FROM user_sessions WHERE user_id = $1", [id]);

    const result = await query("DELETE FROM users WHERE id = $1 RETURNING id", [id]);
    if (result.rowCount === 0) {
      return res.status(404).json({ error: "User not found." });
    }
    logAudit(req.user.id, null, "user_delete", { targetUserId: id });
    logger.info(
      { adminId: req.user.id, targetUserId: id },
      "User deleted permanently",
    );
    res.json({ success: true });
  } catch (err: any) {
    logger.error(
      { err: err.message, adminId: req.user.id, targetUserId: id },
      "User deletion failed",
    );
    res.status(500).json({ error: "Internal server error." });
  }
};

// POST /users/:id/revoke — One-click Revoke All Access (Keeps user identity)
export const revokeAllAccess = async (req: any, res: Response) => {
  const { id } = req.params;
  try {
    const result = await query(
      "DELETE FROM project_members WHERE user_id = $1 RETURNING *",
      [id],
    );
    await query("DELETE FROM secret_grants WHERE user_id = $1", [id]);
    // SILENT-06 FIX: Invalidate ALL sessions (memory + Redis + DB) so the revoked
    // user cannot continue using cached access. Previously only the DB row was deleted,
    // leaving in-memory and Redis entries valid for up to 14 days.
    await deleteAllUserSessions(id);
    logAudit(req.user.id, null, "user_global_revoke", {
      targetUserId: id,
      revokedCount: result.rowCount,
    });
    logger.info(
      { adminId: req.user.id, targetUserId: id, revokedCount: result.rowCount },
      "Global access revocation triggered — sessions also invalidated",
    );
    res.json({ success: true, count: result.rowCount });
  } catch (err: any) {
    logger.error(
      { err: err.message, adminId: req.user.id, targetUserId: id },
      "Revocation process failed",
    );
    res.status(500).json({ error: "Internal server error." });
  }
};

// PUT /users/:id/password — user changes their own password
export const changePassword = async (req: any, res: Response) => {
  const { id } = req.params;
  if (id !== req.user.id)
    return res
      .status(403)
      .json({ error: "Cannot change another user's password." });

  const { currentPassword, newPassword, encryptedPrivateKey } = req.body;
  if (!currentPassword || !newPassword || !encryptedPrivateKey) {
    return res
      .status(400)
      .json({ error: "currentPassword, newPassword, and encryptedPrivateKey are required." });
  }

  try {
    const result = await query(
      "SELECT password_hash FROM users WHERE id = $1",
      [id],
    );
    if (!result.rows.length)
      return res.status(404).json({ error: "User not found." });

    const valid = await bcrypt.compare(
      currentPassword,
      result.rows[0].password_hash,
    );
    if (!valid) {
      logger.warn(
        { userId: id },
        "Password change failed: Incorrect current password",
      );
      return res.status(401).json({ error: "Current password is incorrect." });
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    await query("UPDATE users SET password_hash = $1, encrypted_private_key = $2 WHERE id = $3", [
      newHash,
      encryptedPrivateKey,
      id,
    ]);

    // SILENT-07 FIX: Invalidate ALL sessions (memory + Redis + DB) on password change.
    // A compromised session token on another device must not remain valid.
    // Previously only the DB row was deleted, leaving in-memory and Redis entries
    // valid for up to 14 days — an attacker with a stolen token retained access.
    await deleteAllUserSessions(id);

    logAudit(id, null, "password_change", { userId: id });
    logger.info({ userId: id }, "User changed their own password — all sessions invalidated");
    res.json({ success: true });
  } catch (err: any) {
    logger.error(
      { err: err.message, userId: id },
      "Password change failed internally",
    );
    res.status(500).json({ error: "Internal server error." });
  }
};

// GET /users/search?query=... — search by email or name (any authenticated user)
export const searchUsers = async (req: any, res: Response) => {
  const { query: searchQuery } = req.query;
  if (!searchQuery || typeof searchQuery !== "string") {
    return res.status(400).json({ error: "query parameter is required." });
  }
  // Minimum 2 chars — 1-char searches can enumerate all users with 26 requests.
  // Maximum 100 chars — prevents extremely long ILIKE patterns.
  if (searchQuery.length < 2 || searchQuery.length > 100) {
    return res.status(400).json({ error: "query must be between 2 and 100 characters." });
  }

  try {
    // PII-02 FIX: Only return email addresses to platform admins. Regular members
    // can see id, name, and publicKey (needed for E2EE key wrapping). This prevents
    // user enumeration and PII exposure to non-admins.
    const result = await query(
      `SELECT id, CASE WHEN $2 = true THEN email ELSE NULL END as email, name, public_key as "publicKey" FROM users
       WHERE (email ILIKE $1 OR name ILIKE $1)
       LIMIT 10`,
      [`%${searchQuery}%`, req.user.is_platform_admin],
    );
    res.json({ users: result.rows });

  } catch (err: any) {
    logger.error({ err: err.message, searchQuery }, "User search failed");
    res.status(500).json({ error: "Internal server error." });
  }
};

// POST /users/:id/reset-password — admin resets a user's password and keys
export const resetPassword = async (req: any, res: Response) => {
  const { id } = req.params;
  const { newPassword, newPublicKey, newEncryptedPrivateKey } = req.body;

  if (!newPassword || !newPublicKey || !newEncryptedPrivateKey) {
    return res.status(400).json({ error: "newPassword, newPublicKey, and newEncryptedPrivateKey are required." });
  }

  try {
    const newHash = await bcrypt.hash(newPassword, 12);
    const result = await query(
      "UPDATE users SET password_hash = $1, public_key = $2, encrypted_private_key = $3 WHERE id = $4 RETURNING id",
      [newHash, newPublicKey, newEncryptedPrivateKey, id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "User not found." });
    }

    // SILENT-06 FIX: Invalidate ALL sessions (memory + Redis + DB) on admin password reset.
    await deleteAllUserSessions(id);
    
    // Revoke all access because the keys changed
    await query("DELETE FROM project_members WHERE user_id = $1", [id]);
    await query("DELETE FROM secret_grants WHERE user_id = $1", [id]);

    logAudit(req.user.id, null, "admin_password_reset", { targetUserId: id });
    logger.info({ adminId: req.user.id, targetUserId: id }, "Admin reset user password and keys");

    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, adminId: req.user.id, targetUserId: id }, "Admin password reset failed");
    res.status(500).json({ error: "Internal server error." });
  }
};
