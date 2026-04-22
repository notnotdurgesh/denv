import { bootstrap } from './index.ts';

if (import.meta.main && process.env.BUN_SKIP_STARTUP !== '1') {
  bootstrap();
}
