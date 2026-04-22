export const ALLOWED_ENVIRONMENTS = ["dev", "staging", "prod"] as const;

export type DenVEnvironment = (typeof ALLOWED_ENVIRONMENTS)[number];

export function assertEnvironment(value: string): asserts value is DenVEnvironment {
  if (!ALLOWED_ENVIRONMENTS.includes(value as DenVEnvironment)) {
    console.error(" Invalid environment. Use one of: dev, staging, prod");
    process.exit(1);
  }
}
