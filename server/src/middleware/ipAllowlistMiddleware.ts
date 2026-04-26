import type { Request, Response, NextFunction } from 'express';
import { isIPAllowed } from '../controllers/ipAllowlistController';
import logger from '../utils/logger';

/**
 * Middleware to enforce IP allowlist for project-specific API requests
 * This should be applied to routes that access project resources
 */
export async function enforceIPAllowlist(req: Request, res: Response, next: NextFunction) {
  try {
    // Extract project ID from route params - handle both string and string[] types
    const rawProjectId = req.params.projectId;

    if (!rawProjectId) {
      // No project ID in request, skip IP check
      return next();
    }

    const projectId = Array.isArray(rawProjectId) ? rawProjectId[0] : rawProjectId;

    if (!projectId) {
      // Empty array case - skip IP check
      return next();
    }

    // Get client IP address
    const clientIP = req.ip || req.socket.remoteAddress || null;
    
    if (!clientIP) {
      logger.warn({ projectId }, 'Unable to determine client IP for allowlist check');
      // FAIL-CLOSED: Deny access when IP cannot be determined (zero-trust)
      return res.status(400).json({ 
        error: 'Unable to determine client IP',
        message: 'IP address verification required for this operation.'
      });
    }

    // Extract IP string - handle both string and string[] types from Express
    // Use explicit type assertion to handle Express's req.ip type
    const rawIP = String(Array.isArray(clientIP) ? clientIP[0] : clientIP);
    
    // Handle IPv6-mapped IPv4 addresses (e.g., ::ffff:192.168.1.1)
    const normalizedIP = rawIP.startsWith('::ffff:') ? rawIP.substring(7) : rawIP;

    // Check if IP is allowed
    const allowed = await isIPAllowed(projectId, normalizedIP);
    
    if (!allowed) {
      logger.warn({ 
        projectId, 
        clientIP: normalizedIP, 
        path: req.path,
        method: req.method,
        userId: (req as any).user?.id 
      }, 'IP allowlist check failed - access denied');
      
      return res.status(403).json({ 
        error: 'IP address not whitelisted',
        message: 'Your IP address is not in the project allowlist. Contact the project owner to add your IP.',
        ip: normalizedIP
      });
    }

    next();
  } catch (err: any) {
    logger.error({ err: err.message, projectId: req.params.projectId }, 'IP allowlist middleware error');
    // FAIL-CLOSED: On error, deny access for security (zero-trust)
    return res.status(500).json({ 
      error: 'IP allowlist check failed',
      message: 'Unable to verify IP address. Access denied for security.'
    });
  }
}
