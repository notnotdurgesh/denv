import pino from 'pino';
import path from 'path';

const transport = pino.transport({
  targets: [
    {
      target: 'pino-pretty',
      level: process.env.LOG_LEVEL || 'info',
      options: {
        colorize: true,
        translateTime: 'SYS:standard',
        ignore: 'pid,hostname',
      },
    },
    {
      target: 'pino-roll',
      level: process.env.LOG_LEVEL || 'info',
      options: {
        file: path.join(process.cwd(), '../logs/synkrypt.log'),
        frequency: 'daily',
        mkdir: true,
      },
    },
  ],
});

// Create logger with request ID binding support
const logger = pino(
  {
    level: process.env.LOG_LEVEL || 'info',
    // Add request ID to all logs when available
    serializers: {
      req: (req: any) => ({
        id: req.id,
        method: req.method,
        url: req.url,
      }),
    },
  },
  transport
);

// Helper to create a child logger with request ID
export function createRequestLogger(requestId: string) {
  return logger.child({ requestId });
}

export default logger;
