export const ALLOWED_ENVIRONMENTS = ['dev', 'staging', 'prod'] as const;

export type DenVEnvironment = typeof ALLOWED_ENVIRONMENTS[number];

export function isValidEnvironment(value: unknown): value is DenVEnvironment {
  return typeof value === 'string' && ALLOWED_ENVIRONMENTS.includes(value as DenVEnvironment);
}
