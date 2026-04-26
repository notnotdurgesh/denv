import { query } from '../db/db';
import logger from '../utils/logger';
import type { Response } from 'express';

// Helper: Get user's admin orgs
async function getUserAdminOrgs(userId: string): Promise<string[]> {
  const result = await query(
    `SELECT org_id FROM organization_members WHERE user_id = $1 AND role IN ('admin', 'owner')`,
    [userId]
  );
  return result.rows.map(r => r.org_id);
}

// GET /projects/:projectId/audit-logs/export - Export audit logs in various formats
// RBAC: Only org admins/owners can export audit logs
export const exportAuditLogs = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { format = 'json', start_date, end_date, action, limit = '1000' } = req.query;

  try {
    // Get project details and check permissions
    const projectResult = await query(
      `SELECT p.id, p.org_id, p.name FROM projects p WHERE p.id = $1`,
      [projectId]
    );
    
    if (!projectResult.rows.length) {
      return res.status(404).json({ error: 'Project not found.' });
    }
    
    const project = projectResult.rows[0];
    
    // RBAC Check: Platform admins or org admins/owners only
    const adminOrgs = await getUserAdminOrgs(req.user.id);
    const canExport = req.user.is_platform_admin || adminOrgs.includes(project.org_id);
    
    if (!canExport) {
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'Only organization administrators can export audit logs'
      });
    }

    // Build query
    let sql = `
      SELECT al.id, al.user_id, al.project_id, al.action, al.metadata, al.ip_address, 
             al.user_agent, al.created_at,
             u.name as user_name, u.email as user_email
      FROM audit_logs al
      LEFT JOIN users u ON al.user_id = u.id
      WHERE al.project_id = $1
    `;
    const params: any[] = [projectId];
    let paramIndex = 2;

    if (start_date) {
      sql += ` AND al.created_at >= $${paramIndex}`;
      params.push(start_date);
      paramIndex++;
    }

    if (end_date) {
      sql += ` AND al.created_at <= $${paramIndex}`;
      params.push(end_date);
      paramIndex++;
    }

    if (action) {
      sql += ` AND al.action = $${paramIndex}`;
      params.push(action);
      paramIndex++;
    }

    sql += ` ORDER BY al.created_at DESC LIMIT $${paramIndex}`;
    params.push(Math.min(parseInt(limit as string, 10), 10000));

    const result = await query(sql, params);

    // Transform data based on format
    const logs = result.rows.map(row => ({
      id: row.id,
      timestamp: row.created_at,
      event_type: 'secret_manager_audit',
      project_id: row.project_id,
      user: {
        id: row.user_id,
        name: row.user_name,
        email: row.user_email
      },
      action: row.action,
      metadata: row.metadata,
      source: {
        ip: row.ip_address,
        user_agent: row.user_agent
      }
    }));

    // Set appropriate headers and response format
    const filename = `audit-logs-${projectId}-${new Date().toISOString().split('T')[0]}`;

    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
      
      // CSV header
      let csv = 'timestamp,event_type,project_id,user_id,user_name,user_email,action,ip_address,user_agent\n';
      
      // CSV rows
      for (const log of logs) {
        csv += [
          log.timestamp,
          log.event_type,
          log.project_id,
          log.user.id,
          log.user.name,
          log.user.email,
          log.action,
          log.source.ip || '',
          log.source.user_agent || ''
        ].map(field => `"${String(field).replace(/"/g, '""')}"`).join(',') + '\n';
      }
      
      return res.send(csv);
    }

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.json"`);
      
      return res.json({
        export_info: {
          project_id: projectId,
          generated_at: new Date().toISOString(),
          record_count: logs.length,
          date_range: {
            start: start_date,
            end: end_date
          }
        },
        logs
      });
    }

    if (format === 'syslog') {
      res.setHeader('Content-Type', 'text/plain');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.syslog"`);
      
      // Syslog format (RFC 5424 compatible)
      let syslog = '';
      const hostname = 'secret-manager';
      
      for (const log of logs) {
        const timestamp = new Date(log.timestamp).toISOString();
        const priority = `<134>`; // LOCAL0.INFO
        const header = `${priority}1 ${timestamp} ${hostname} secret-manager ${log.user.id || 'system'} - -`;
        const message = `project=${log.project_id} action=${log.action} user=${log.user.email || log.user.id} ip=${log.source.ip || '-'}`;
        syslog += `${header} [structured_data@32473 project="${log.project_id}" action="${log.action}" user_id="${log.user.id}"] ${message}\n`;
      }
      
      return res.send(syslog);
    }

    if (format === 'cef') {
      res.setHeader('Content-Type', 'text/plain');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.cef"`);
      
      // Common Event Format
      let cef = '';
      
      for (const log of logs) {
        const timestamp = new Date(log.timestamp).toISOString();
        const deviceVendor = 'SecretManager';
        const deviceProduct = 'Denv';
        const deviceVersion = '1.0';
        const severity = '5';
        const name = `Secret Manager: ${log.action}`;
        const extensions = `src=${log.source.ip || '0.0.0.0'} cs1=${log.project_id} cs1Label=ProjectID cs2=${log.user.email || ''} cs2Label=UserEmail`;
        
        cef += `CEF:${deviceVersion}|${deviceVendor}|${deviceProduct}|${deviceVersion}|${severity}|${name}|${extensions}\n`;
      }
      
      return res.send(cef);
    }

    return res.status(400).json({ error: 'Unsupported format. Use: json, csv, syslog, or cef.' });

  } catch (err: any) {
    logger.error({ err: err.message, projectId }, 'Failed to export audit logs');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /projects/:projectId/audit-logs/export/actions - Get available action types for filtering
// RBAC: Only org admins/owners can list audit actions
export const getAuditLogActions = async (req: any, res: Response) => {
  const { projectId } = req.params;

  try {
    // Get project details
    const projectResult = await query(
      `SELECT p.id, p.org_id FROM projects p WHERE p.id = $1`,
      [projectId]
    );
    
    if (!projectResult.rows.length) {
      return res.status(404).json({ error: 'Project not found.' });
    }
    
    const project = projectResult.rows[0];
    
    // RBAC Check
    const adminOrgs = await getUserAdminOrgs(req.user.id);
    const canView = req.user.is_platform_admin || adminOrgs.includes(project.org_id);
    
    if (!canView) {
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'Only organization administrators can view audit actions'
      });
    }

    // Get distinct action types for this project
    const result = await query(
      `SELECT DISTINCT action FROM audit_logs WHERE project_id = $1 ORDER BY action`,
      [projectId]
    );

    res.json({ actions: result.rows.map(r => r.action) });
  } catch (err: any) {
    logger.error({ err: err.message, projectId }, 'Failed to get audit log actions');
    res.status(500).json({ error: 'Internal server error.' });
  }
};
