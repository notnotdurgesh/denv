import type { Request, Response } from 'express';
import { query, withTransaction, logAudit } from '../db/db';
import logger from '../utils/logger';

// GET /access-presets — any authenticated user may read presets
export const listPresets = async (req: any, res: Response) => {
  try {
    const result = await query('SELECT * FROM access_presets ORDER BY name ASC');
    res.json({ presets: result.rows });
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to list access presets');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /access-presets — admin only (enforced in route via requireAdmin)
export const createPreset = async (req: any, res: Response) => {
  const { name, environments, description } = req.body;
  if (!name || !Array.isArray(environments)) {
    return res.status(400).json({ error: 'name and environments[] are required.' });
  }

  // Validate each environment value against allowlist
  const VALID_ENVS = ['dev', 'staging', 'prod'];
  const invalidEnvs = environments.filter((e: any) => !VALID_ENVS.includes(e));
  if (invalidEnvs.length > 0) {
    return res.status(400).json({ error: `Invalid environments: ${invalidEnvs.join(', ')}. Must be one of: ${VALID_ENVS.join(', ')}.` });
  }

  try {
    const result = await query(
      'INSERT INTO access_presets (name, environments, description) VALUES ($1, $2, $3) RETURNING *',
      [name, environments, description || null]
    );
    logAudit(req.user.id, null, 'access_preset_create', { presetId: result.rows[0].id, name, environments });
    logger.info({ userId: req.user?.id, presetName: name }, 'Access preset created');
    res.status(201).json({ preset: result.rows[0] });
  } catch (err: any) {
    if (err.code === '23505') return res.status(409).json({ error: 'Preset name already exists.' });
    logger.error({ err: err.message }, 'Failed to create access preset');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// DELETE /access-presets/:id — admin only (enforced in route via requireAdmin)
export const deletePreset = async (req: any, res: Response) => {
  const { id } = req.params;
  try {
    const result = await query('DELETE FROM access_presets WHERE id = $1 RETURNING name', [id]);
    if (result.rowCount === 0) return res.status(404).json({ error: 'Preset not found.' });
    logAudit(req.user.id, null, 'access_preset_delete', { presetId: id, name: result.rows[0].name });
    logger.info({ userId: req.user?.id, presetId: id, presetName: result.rows[0].name }, 'Access preset deleted');
    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, presetId: id }, 'Failed to delete access preset');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// Initialize default presets (Helper for setup)
export const seedDefaultPresets = async () => {
  const defaults = [
    { name: 'Senior Developer', envs: ['dev', 'staging', 'prod'], desc: 'Full architectural authority across all clusters.' },
    { name: 'Developer', envs: ['dev', 'staging'], desc: 'Standard access for feature development and integration testing.' },
    { name: 'Product Manager', envs: ['dev'], desc: 'Limited visibility for environment tracking and feature validation.' },
    { name: 'Contractor (Temporary)', envs: ['dev'], desc: 'Restricted dev-only access with defined expiration protocols.' }
  ];

  // Use transaction for atomicity
  await withTransaction(async () => {
    for (const d of defaults) {
      await query(
        'INSERT INTO access_presets (name, environments, description) VALUES ($1, $2, $3) ON CONFLICT (name) DO NOTHING',
        [d.name, d.envs, d.desc]
      );
    }
  });
};
