import { query } from '../db/db';
import logger from '../utils/logger';

// MED-05 FIX: Allowlist of safe URL schemes and SSRF protection.
// Reject any webhook URL that points to private IP ranges, localhost, or non-HTTPS.
const PRIVATE_IP_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^::1$/,
  /^fd[0-9a-f]{2}:/i,  // IPv6 ULA
  /^169\.254\./,        // Link-local
];

function isSafeWebhookUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  // Only HTTPS webhooks allowed in production
  if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }
  const hostname = parsed.hostname;
  for (const pattern of PRIVATE_IP_PATTERNS) {
    if (pattern.test(hostname)) {
      logger.warn({ url: rawUrl, hostname }, 'Webhook blocked: targets private/internal address (SSRF prevention)');
      return false;
    }
  }
  return true;
}

/**
 * Notify configured webhooks of a restricted secret access event.
 * ALWAYS fire-and-forget — this function MUST NOT block the request path.
 */
export async function notifyRestrictedAccess(
  projectId: string,
  userId: string,
  secretKey: string,
  env: string,
): Promise<void> {
  // Kick off notifications asynchronously — caller must not await this
  setImmediate(async () => {
    try {
      const webhooksRes = await query(
        'SELECT url FROM webhooks WHERE project_id = $1 AND is_active = true',
        [projectId],
      );
      if (!webhooksRes.rows.length) return;

      const userRes = await query('SELECT name, email FROM users WHERE id = $1', [userId]);
      const user = userRes.rows[0];
      if (!user) return;

      const message = {
        text: `*Synkrypt Security Alert: Restricted Secret Access*`,
        blocks: [
          {
            type: 'section',
            text: { type: 'mrkdwn', text: `*Synkrypt Governance: Restricted Access Detected*` },
          },
          {
            type: 'section',
            fields: [
              { type: 'mrkdwn', text: `*Actor:* ${user.name}\n${user.email}` },
              // LOW-05 FIX: Do not leak actual secret keys in webhook payloads.
              // Webhooks are external integrations, and revealing the key name (e.g., STRIPE_LIVE_SECRET)
              // violates zero-knowledge principles. We only state that a restricted secret was accessed.
              { type: 'mrkdwn', text: `*Secret:* [Redacted for Security]` },
              { type: 'mrkdwn', text: `*Environment:* \`${env.toUpperCase()}\`` },
              { type: 'mrkdwn', text: `*Status:* Access attempted on restricted secret` },
            ],
          },
          {
            type: 'context',
            elements: [
              { type: 'mrkdwn', text: `This secret is marked *Restricted*. Audit trail updated.` },
            ],
          },
        ],
      };

      for (const webhook of webhooksRes.rows) {
        const url: string = webhook.url;

        // MED-05: SSRF protection — skip unsafe URLs
        if (!isSafeWebhookUrl(url)) {
          logger.warn({ url, projectId }, 'Webhook skipped: unsafe URL');
          continue;
        }

        // MED-05: 5-second per-webhook timeout; never blocks caller
        const ac = new AbortController();
        const timeout = setTimeout(() => ac.abort(), 5000);

        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(message),
          signal: ac.signal,
        })
          .then((r) => {
            if (!r.ok) logger.warn({ url, status: r.status }, 'Webhook delivery returned non-2xx');
          })
          .catch((err: any) => {
            logger.warn({ err: err.message, url }, 'Webhook delivery failed');
          })
          .finally(() => clearTimeout(timeout));
      }
    } catch (err: any) {
      logger.error({ err: err.message, projectId }, 'Notifier background task failed');
    }
  });
}
