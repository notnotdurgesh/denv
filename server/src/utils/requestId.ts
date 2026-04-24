import { randomUUID } from 'crypto';
import type { Request, Response, NextFunction } from 'express';

/**
 * Request ID middleware for distributed tracing and log correlation.
 * Generates or extracts a request ID and attaches it to:
 * - req.id: The request ID string
 * - res.locals.requestId: For use in response headers
 * - All logs via logger's bindings
 */
export const requestIdMiddleware = (req: Request, res: Response, next: NextFunction) => {
  // Use existing X-Request-ID header if provided, otherwise generate new UUID
  const requestId = req.headers['x-request-id'] as string || randomUUID();
  
  req.id = requestId;
  res.locals.requestId = requestId;
  
  // Propagate request ID to response header for client correlation
  res.setHeader('X-Request-ID', requestId);
  
  next();
};

/**
 * Type augmentation for Express Request to include our custom id property
 */
declare global {
  namespace Express {
    interface Request {
      id?: string;
    }
  }
}