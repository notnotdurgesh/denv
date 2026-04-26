import { query, logAudit } from '../db/db';
import logger from '../utils/logger';
import type { Response } from 'express';

// Pre-defined template definitions
const DEFAULT_TEMPLATES = [
  {
    name: 'AWS Credentials',
    description: 'AWS access key ID and secret access key',
    template_data: {
      fields: [
        { key: 'AWS_ACCESS_KEY_ID', type: 'text', required: true, description: 'AWS Access Key ID' },
        { key: 'AWS_SECRET_ACCESS_KEY', type: 'password', required: true, description: 'AWS Secret Access Key' },
        { key: 'AWS_REGION', type: 'text', required: false, description: 'AWS Region', default: 'us-east-1' }
      ]
    }
  },
  {
    name: 'Database Connection',
    description: 'Database connection string and credentials',
    template_data: {
      fields: [
        { key: 'DB_HOST', type: 'text', required: true, description: 'Database Host' },
        { key: 'DB_PORT', type: 'text', required: true, description: 'Database Port', default: '5432' },
        { key: 'DB_NAME', type: 'text', required: true, description: 'Database Name' },
        { key: 'DB_USER', type: 'text', required: true, description: 'Database Username' },
        { key: 'DB_PASSWORD', type: 'password', required: true, description: 'Database Password' }
      ]
    }
  },
  {
    name: 'API Key',
    description: 'Generic API key configuration',
    template_data: {
      fields: [
        { key: 'API_KEY', type: 'password', required: true, description: 'API Key' },
        { key: 'API_URL', type: 'text', required: false, description: 'API Base URL' },
        { key: 'API_SECRET', type: 'password', required: false, description: 'API Secret' }
      ]
    }
  },
  {
    name: 'OAuth Credentials',
    description: 'OAuth client ID and secret',
    template_data: {
      fields: [
        { key: 'OAUTH_CLIENT_ID', type: 'text', required: true, description: 'OAuth Client ID' },
        { key: 'OAUTH_CLIENT_SECRET', type: 'password', required: true, description: 'OAuth Client Secret' },
        { key: 'OAUTH_TOKEN_URL', type: 'text', required: true, description: 'Token Endpoint URL' },
        { key: 'OAUTH_SCOPE', type: 'text', required: false, description: 'OAuth Scope' }
      ]
    }
  },
  {
    name: 'JWT Secret',
    description: 'JWT signing secret and configuration',
    template_data: {
      fields: [
        { key: 'JWT_SECRET', type: 'password', required: true, description: 'JWT Signing Secret' },
        { key: 'JWT_ALGORITHM', type: 'text', required: false, description: 'Algorithm', default: 'HS256' },
        { key: 'JWT_EXPIRY', type: 'text', required: false, description: 'Token Expiry', default: '24h' }
      ]
    }
  },
  {
    name: 'Redis Connection',
    description: 'Redis connection configuration',
    template_data: {
      fields: [
        { key: 'REDIS_HOST', type: 'text', required: true, description: 'Redis Host' },
        { key: 'REDIS_PORT', type: 'text', required: true, description: 'Redis Port', default: '6379' },
        { key: 'REDIS_PASSWORD', type: 'password', required: false, description: 'Redis Password' },
        { key: 'REDIS_DB', type: 'text', required: false, description: 'Database Number', default: '0' }
      ]
    }
  },
  {
    name: 'SMTP Configuration',
    description: 'Email/SMTP server configuration',
    template_data: {
      fields: [
        { key: 'SMTP_HOST', type: 'text', required: true, description: 'SMTP Server Host' },
        { key: 'SMTP_PORT', type: 'text', required: true, description: 'SMTP Server Port', default: '587' },
        { key: 'SMTP_USER', type: 'text', required: true, description: 'SMTP Username' },
        { key: 'SMTP_PASSWORD', type: 'password', required: true, description: 'SMTP Password' },
        { key: 'SMTP_FROM', type: 'text', required: true, description: 'From Email Address' }
      ]
    }
  },
  {
    name: 'SSH Key',
    description: 'SSH private key and configuration',
    template_data: {
      fields: [
        { key: 'SSH_PRIVATE_KEY', type: 'textarea', required: true, description: 'SSH Private Key (PEM format)' },
        { key: 'SSH_PUBLIC_KEY', type: 'textarea', required: false, description: 'SSH Public Key' },
        { key: 'SSH_PASSPHRASE', type: 'password', required: false, description: 'Key Passphrase' }
      ]
    }
  }
];

// GET /projects/:projectId/secret-templates - List all templates for a project
export const listSecretTemplates = async (req: any, res: Response) => {
  const { projectId } = req.params;

  try {
    // Verify user has access to the project
    const projectCheck = await query(
      `SELECT p.id FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
       WHERE p.id = $1 AND (p.created_by = $2 OR pm.user_id = $2 OR $3 = true)`,
      [projectId, req.user.id, req.user.is_platform_admin || req.user.role === 'admin']
    );
    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found or access denied.' });
    }

    // Get custom templates for this project
    const customTemplates = await query(
      `SELECT id, name, description, template_data, created_at
       FROM secret_templates
       WHERE project_id = $1
       ORDER BY name ASC`,
      [projectId]
    );

    // Return both default templates and custom templates
    res.json({
      default_templates: DEFAULT_TEMPLATES,
      custom_templates: customTemplates.rows
    });
  } catch (err: any) {
    logger.error({ err: err.message, projectId }, 'Failed to list secret templates');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/secret-templates - Create a custom template
export const createSecretTemplate = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { name, description, template_data } = req.body;

  if (!name || !template_data) {
    return res.status(400).json({ error: 'name and template_data are required.' });
  }

  // Validate template_data structure
  if (!template_data.fields || !Array.isArray(template_data.fields)) {
    return res.status(400).json({ error: 'template_data must have a fields array.' });
  }

  // Validate each field has required properties
  for (const field of template_data.fields) {
    if (!field.key || !field.type) {
      return res.status(400).json({ error: 'Each field must have key and type.' });
    }
    if (!['text', 'password', 'textarea'].includes(field.type)) {
      return res.status(400).json({ error: 'Field type must be text, password, or textarea.' });
    }
  }

  try {
    // Verify user has access (owner or admin)
    const projectCheck = await query(
      `SELECT p.id FROM projects p
       WHERE p.id = $1 AND (p.created_by = $2 OR $3 = true)`,
      [projectId, req.user.id, req.user.is_platform_admin || req.user.role === 'admin']
    );
    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found or access denied.' });
    }

    const isOwner = projectCheck.rows[0].created_by === req.user.id;
    const isAdmin = req.user.is_platform_admin || req.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ error: 'Only project owners or admins can create templates.' });
    }

    // Check for duplicate name
    const existing = await query(
      'SELECT id FROM secret_templates WHERE project_id = $1 AND name = $2',
      [projectId, name]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'Template with this name already exists.' });
    }

    const result = await query(
      `INSERT INTO secret_templates (project_id, name, description, template_data, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, description, template_data, created_at`,
      [projectId, name, description || null, JSON.stringify(template_data), req.user.id]
    );

    logAudit(req.user.id, projectId, 'secret_template_create', { templateId: result.rows[0].id, name });
    logger.info({ userId: req.user.id, projectId, templateName: name }, 'Secret template created');

    res.status(201).json({ template: result.rows[0] });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, name }, 'Failed to create secret template');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// DELETE /projects/:projectId/secret-templates/:id - Delete a custom template
export const deleteSecretTemplate = async (req: any, res: Response) => {
  const { projectId, id } = req.params;

  try {
    // Verify user has access (owner or admin)
    const projectCheck = await query(
      `SELECT p.id FROM projects p
       WHERE p.id = $1 AND (p.created_by = $2 OR $3 = true)`,
      [projectId, req.user.id, req.user.is_platform_admin || req.user.role === 'admin']
    );
    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found or access denied.' });
    }

    const isOwner = projectCheck.rows[0].created_by === req.user.id;
    const isAdmin = req.user.is_platform_admin || req.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ error: 'Only project owners or admins can delete templates.' });
    }

    // Check template exists and belongs to project
    const template = await query(
      'SELECT id FROM secret_templates WHERE id = $1 AND project_id = $2',
      [id, projectId]
    );
    if (!template.rows.length) {
      return res.status(404).json({ error: 'Template not found.' });
    }

    await query('DELETE FROM secret_templates WHERE id = $1 AND project_id = $2', [id, projectId]);

    logAudit(req.user.id, projectId, 'secret_template_delete', { templateId: id });
    logger.info({ userId: req.user.id, projectId, templateId: id }, 'Secret template deleted');

    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, id }, 'Failed to delete secret template');
    res.status(500).json({ error: 'Internal server error.' });
  }
};
