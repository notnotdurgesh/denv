import app from "./src/app";
import { seedDefaultPresets } from "./src/controllers/accessPresetController";
import { startSessionCleanup } from "./src/utils/sessionManager";
import { connectRedis, redis } from "./src/utils/redisClient";
import { runMigrations } from "./src/db/migrate";
import logger from "./src/utils/logger";
import { initTracing, shutdownTracing } from "./src/utils/tracing";
import { initializeEmailTransporter } from "./src/services/emailService";
import { initPostHog, shutdownPostHog } from "./src/utils/posthog";
import { cleanupExpiredSecrets } from "./src/jobs/cleanupExpiredSecrets";

const PORT = process.env.PORT || 4000;

// BUG-SEC-02 FIX: Refuse to start with a known-default or weak SERVER_SECRET.
// The docker-compose.yml hardcoded fallback is a well-known value — any deployment
// that forgets to override it can have all master keys decrypted by anyone who reads
// the public repo. We reject known defaults and short keys at startup.
function validateServerSecret() {
  const KNOWN_INSECURE_DEFAULTS = new Set([
    'REDACTED_SERVER_SECRET',
    'REDACTED_JWT_SECRET',
  ]);

  const secret = process.env.SERVER_SECRET;
  if (!secret || secret.length < 64) {
    logger.error('FATAL: SERVER_SECRET must be a 64-character hex string. Set it in your environment.');
    process.exit(1);
  }
  if (KNOWN_INSECURE_DEFAULTS.has(secret)) {
    logger.error('FATAL: SERVER_SECRET is set to the well-known docker-compose default. This is insecure. Generate a fresh secret: openssl rand -hex 32');
    process.exit(1);
  }
  // Verify it's valid hex
  if (!/^[0-9a-f]{64}$/i.test(secret)) {
    logger.error('FATAL: SERVER_SECRET must be a 64-character lowercase hexadecimal string.');
    process.exit(1);
  }

  // MIN-NEW-03 FIX: Also validate DENV_SERVER_KEY used by serverCrypto.ts.
  const serverKey = process.env.DENV_SERVER_KEY;
  if (!serverKey || serverKey.length < 64) {
    logger.error('FATAL: DENV_SERVER_KEY must be a 64-character hex string. Set it in your environment.');
    process.exit(1);
  }
  if (!/^[0-9a-f]{64}$/i.test(serverKey)) {
    logger.error('FATAL: DENV_SERVER_KEY must be a 64-character lowercase hexadecimal string.');
    process.exit(1);
  }
  if (serverKey === secret) {
    logger.error('FATAL: DENV_SERVER_KEY and SERVER_SECRET must be different values. Using the same key for both purposes reduces security.');
    process.exit(1);
  }
}


export async function bootstrap() {
  // Must validate secrets BEFORE accepting any traffic
  validateServerSecret();

  // Initialize distributed tracing
  initTracing();

  // Initialize PostHog analytics
  initPostHog();

  try {
    await runMigrations();
    logger.info("Database migrations completed");
  } catch (err: any) {
    logger.error({ err: err.message || err }, "Database migration failed");
    process.exit(1);
  }

  // Initialize System Defaults
  seedDefaultPresets()
    .then(() => {
      logger.info("Access protocols initialized");
    })
    .catch((err) => {
      logger.error({ err: err.message }, "Failed to initialize protocols");
    });

  connectRedis().catch((err) => {
    logger.warn({ err: err?.message || err }, "Redis connection failed during startup");
  });

  // Initialize email service
  initializeEmailTransporter();

  startSessionCleanup();

  // Start background job for expired secret cleanup (runs every hour)
  const CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
  setInterval(async () => {
    try {
      await cleanupExpiredSecrets();
      logger.info('Expired secrets cleanup completed');
    } catch (err: any) {
      logger.error({ err: err.message }, 'Expired secrets cleanup failed');
    }
  }, CLEANUP_INTERVAL_MS);
  
  // Run initial cleanup on startup
  cleanupExpiredSecrets()
    .then(() => logger.info('Initial expired secrets cleanup completed'))
    .catch((err: any) => logger.error({ err: err.message }, 'Initial expired secrets cleanup failed'));

  // Start HTTP server
  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, "DenV Server started");
  });

  // Graceful shutdown handling
  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down gracefully...');
    
    // Stop accepting new connections
    server.close(async () => {
      logger.info('HTTP server closed');
      
      try {
        // Shutdown tracing
        await shutdownTracing();

        // Flush PostHog events
        await shutdownPostHog();
        
        // Close Redis connection
        if (redis.isOpen) {
          await redis.quit();
        }
        
        // Close database pool
        // Note: pool.end() would be called here if we had access to it
        
        logger.info('All connections closed');
        process.exit(0);
      } catch (err: any) {
        logger.error({ err: err.message }, 'Error during shutdown');
        process.exit(1);
      }
    });

    // Force exit after 10 seconds if graceful shutdown fails
    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 10000);
  };

  // Register signal handlers
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (import.meta.main && process.env.BUN_SKIP_STARTUP !== '1') {
  bootstrap();
}
