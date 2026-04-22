import app from "./src/app";
import { seedDefaultPresets } from "./src/controllers/accessPresetController";
import { startSessionCleanup } from "./src/utils/sessionManager";
import { connectRedis } from "./src/utils/redisClient";
import { runMigrations } from "./src/db/migrate";
import logger from "./src/utils/logger";

const PORT = process.env.PORT || 4000;

export async function bootstrap() {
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

  startSessionCleanup();

  app.listen(PORT, () => {
    logger.info({ port: PORT }, "DenV Server started");
  });
}

if (import.meta.main && process.env.BUN_SKIP_STARTUP !== '1') {
  bootstrap();
}
