import { PostHog } from 'posthog-node';

let client: PostHog | null = null;

export function getPostHogClient(): PostHog | null {
  return client;
}

export function initPostHog(): void {
  const apiKey = process.env.POSTHOG_API_KEY;
  const host = process.env.POSTHOG_HOST;

  if (!apiKey) {
    return;
  }

  client = new PostHog(apiKey, {
    ...(host ? { host } : {}),
    flushAt: 20,
    flushInterval: 10000,
  });
}

export async function shutdownPostHog(): Promise<void> {
  if (client) {
    await client.shutdown();
    client = null;
  }
}

export function capture(
  distinctId: string,
  event: string,
  properties?: Record<string, unknown>
): void {
  if (!client) return;
  client.capture({ distinctId, event, properties });
}
