import { NodeSDK } from '@opentelemetry/sdk-node';
import type { Resource } from '@opentelemetry/resources';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { 
  BatchSpanProcessor,
  ConsoleSpanExporter,
} from '@opentelemetry/sdk-trace-base';
import { 
  HttpInstrumentation,
} from '@opentelemetry/instrumentation-http';
import { 
  ExpressInstrumentation,
} from '@opentelemetry/instrumentation-express';
import { 
  PgInstrumentation,
} from '@opentelemetry/instrumentation-pg';
import { 
  RedisInstrumentation,
} from '@opentelemetry/instrumentation-redis-4';
import { 
  JaegerExporter,
} from '@opentelemetry/exporter-jaeger';
import { 
  trace, 
  SpanStatusCode,
  context,
  SpanKind,
} from '@opentelemetry/api';
import type { Span } from '@opentelemetry/api';
import type { Request, Response, NextFunction } from 'express';
import logger from './logger';

// ─────────────────────────────────────────────────────────────────────────────
// Tracing Configuration
// ─────────────────────────────────────────────────────────────────────────────

export interface TracingConfig {
  serviceName: string;
  jaegerEndpoint?: string;
  prometheusPort?: number;
  sampleRate?: number; // 0-1, default 0.1 (10%)
  enabled?: boolean;
}

const defaultConfig: TracingConfig = {
  serviceName: process.env.OTEL_SERVICE_NAME || 'synkrypt-server',
  jaegerEndpoint: process.env.JAEGER_ENDPOINT,
  prometheusPort: parseInt(process.env.OTEL_PROMETHEUS_PORT || '9464'),
  sampleRate: parseFloat(process.env.OTEL_SAMPLE_RATE || '0.1'),
  enabled: process.env.OTEL_ENABLED !== 'false',
};

let sdk: NodeSDK | null = null;
let tracer: ReturnType<typeof trace.getTracer> | null = null;

/**
 * Initialize OpenTelemetry tracing
 */
export function initTracing(config: Partial<TracingConfig> = {}): void {
  const cfg = { ...defaultConfig, ...config };
  
  if (!cfg.enabled) {
    logger.info('Distributed tracing is disabled');
    return;
  }

  try {
    const resource = resourceFromAttributes({
      [ATTR_SERVICE_NAME]: cfg.serviceName,
      'deployment.environment': process.env.NODE_ENV || 'development',
    });

    const spanProcessors: any[] = [];

    // Add Jaeger exporter if endpoint configured
    if (cfg.jaegerEndpoint) {
      const jaegerExporter = new JaegerExporter({
        endpoint: cfg.jaegerEndpoint,
      });
      spanProcessors.push(new BatchSpanProcessor(jaegerExporter));
    }

    // Always add console exporter for development
    if (process.env.NODE_ENV !== 'production') {
      spanProcessors.push(new BatchSpanProcessor(new ConsoleSpanExporter()));
    }

    sdk = new NodeSDK({
      resource,
      spanProcessors,
      instrumentations: [
        new HttpInstrumentation(),
        new ExpressInstrumentation(),
        new PgInstrumentation(),
        new RedisInstrumentation(),
      ],
    });

    sdk.start();

    // Create tracer instance
    tracer = trace.getTracer(cfg.serviceName, '1.0.0');

    logger.info(
      { 
        serviceName: cfg.serviceName, 
        jaegerEndpoint: cfg.jaegerEndpoint,
        sampleRate: cfg.sampleRate,
      },
      'Distributed tracing initialized'
    );
  } catch (err: any) {
    logger.warn({ err: err.message }, 'Failed to initialize tracing, continuing without it');
  }
}

/**
 * Get the current tracer instance
 */
export function getTracer() {
  return tracer;
}

/**
 * Create a new span with automatic error handling
 */
export function createSpan(name: string, fn: (span: Span) => Promise<any>): Promise<any> {
  if (!tracer) {
    return fn({} as Span);
  }
  
  return tracer.startActiveSpan(name, async (span: Span) => {
    try {
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err: any) {
      span.setStatus({ 
        code: SpanStatusCode.ERROR, 
        message: err.message 
      });
      span.recordException(err);
      throw err;
    } finally {
      span.end();
    }
  });
}

/**
 * Add event to current span
 */
export function addSpanEvent(name: string, attributes?: Record<string, string>) {
  const currentSpan = trace.getSpan(context.active());
  if (currentSpan) {
    currentSpan.addEvent(name, attributes);
  }
}

/**
 * Set span attribute
 */
export function setSpanAttribute(key: string, value: string | number | boolean) {
  const currentSpan = trace.getSpan(context.active());
  if (currentSpan) {
    currentSpan.setAttribute(key, value);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Express Middleware for Tracing
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Middleware to create spans for HTTP requests
 * Should be applied early in the middleware chain
 */
export const tracingMiddleware = (req: Request, res: Response, next: NextFunction) => {
  if (!tracer) {
    return next();
  }

  const span = tracer.startSpan(`${req.method} ${req.path}`, {
    kind: SpanKind.SERVER,
    attributes: {
      'http.method': req.method,
      'http.url': req.originalUrl,
      'http.target': req.path,
      'http.host': req.headers.host || 'unknown',
      'http.scheme': req.protocol,
      'http.request_id': (req as any).id || 'unknown',
      'user_agent.original': req.headers['user-agent'] || 'unknown',
    },
  });

  // Store span in res.locals for later access
  res.locals.span = span;

  // End span when response finishes
  res.on('finish', () => {
    span.setAttribute('http.status_code', res.statusCode);
    
    if (res.statusCode >= 500) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${res.statusCode}` });
    } else {
      span.setStatus({ code: SpanStatusCode.OK });
    }
    
    span.end();
  });

  next();
};

/**
 * Wrap async route handler to capture errors in span
 */
export function withTracing<T extends Request, U extends Response, V extends NextFunction>(
  handler: (req: T, res: U, next: V) => Promise<any>
) {
  return async (req: T, res: U, next: V) => {
    const span = res.locals.span;
    
    try {
      await handler(req, res, next);
    } catch (err: any) {
      if (span) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
        span.recordException(err);
      }
      next(err);
    }
  };
}

/**
 * Shutdown tracing gracefully
 */
export async function shutdownTracing(): Promise<void> {
  if (sdk) {
    await sdk.shutdown();
    logger.info('Tracing SDK shutdown');
  }
}
