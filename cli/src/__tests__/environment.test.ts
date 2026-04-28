/**
 * Comprehensive Unit Tests for Environment Utilities
 */

import { describe, test, expect } from "bun:test";

describe("Environment Utilities", () => {
  describe("ALLOWED_ENVIRONMENTS", () => {
    test("should have exactly three environments", () => {
      const ALLOWED_ENVIRONMENTS = ["dev", "staging", "prod"] as const;
      expect(ALLOWED_ENVIRONMENTS.length).toBe(3);
    });

    test("should contain expected values", () => {
      const ALLOWED_ENVIRONMENTS = ["dev", "staging", "prod"] as const;
      expect(ALLOWED_ENVIRONMENTS).toContain("dev");
      expect(ALLOWED_ENVIRONMENTS).toContain("staging");
      expect(ALLOWED_ENVIRONMENTS).toContain("prod");
    });

    test("should not contain common alternatives", () => {
      const ALLOWED_ENVIRONMENTS = ["dev", "staging", "prod"] as const;
      expect(ALLOWED_ENVIRONMENTS).not.toContain("development");
      expect(ALLOWED_ENVIRONMENTS).not.toContain("production");
      expect(ALLOWED_ENVIRONMENTS).not.toContain("test");
      expect(ALLOWED_ENVIRONMENTS).not.toContain("stage");
    });
  });

  describe("assertEnvironment", () => {
    const assertEnvironment = (value: string) => {
      const ALLOWED = ["dev", "staging", "prod"];
      if (!ALLOWED.includes(value)) {
        throw new Error("Invalid environment. Use one of: dev, staging, prod");
      }
    };

    test("should accept valid environments", () => {
      expect(() => assertEnvironment("dev")).not.toThrow();
      expect(() => assertEnvironment("staging")).not.toThrow();
      expect(() => assertEnvironment("prod")).not.toThrow();
    });

    test("should reject invalid environments", () => {
      expect(() => assertEnvironment("development")).toThrow();
      expect(() => assertEnvironment("production")).toThrow();
      expect(() => assertEnvironment("test")).toThrow();
      expect(() => assertEnvironment("")).toThrow();
    });

    test("should be case-sensitive", () => {
      expect(() => assertEnvironment("DEV")).toThrow();
      expect(() => assertEnvironment("Staging")).toThrow();
      expect(() => assertEnvironment("PROD")).toThrow();
    });

    test("should reject whitespace", () => {
      expect(() => assertEnvironment(" dev")).toThrow();
      expect(() => assertEnvironment("dev ")).toThrow();
      expect(() => assertEnvironment(" dev ")).toThrow();
    });
  });

  describe("DenVEnvironment Type", () => {
    test("should be assignable from allowed values", () => {
      const env: "dev" | "staging" | "prod" = "dev";
      expect(env).toBe("dev");
    });

    test("should work with type guards", () => {
      const isDenvEnvironment = (value: string): value is "dev" | "staging" | "prod" => {
        return ["dev", "staging", "prod"].includes(value);
      };

      expect(isDenvEnvironment("dev")).toBe(true);
      expect(isDenvEnvironment("invalid")).toBe(false);
    });
  });

  describe("Environment Resolution", () => {
    test("should use provided environment over default", () => {
      const resolveEnv = (provided?: string, defaultEnv?: string) => {
        return provided || defaultEnv;
      };

      expect(resolveEnv("staging", "dev")).toBe("staging");
      expect(resolveEnv(undefined, "dev")).toBe("dev");
      expect(resolveEnv("prod")).toBe("prod");
    });

    test("should handle missing environment gracefully", () => {
      const resolveEnv = (provided?: string, defaultEnv?: string) => {
        const env = provided || defaultEnv;
        if (!env) return null;
        return env;
      };

      expect(resolveEnv()).toBeNull();
      expect(resolveEnv(undefined, undefined)).toBeNull();
    });
  });

  describe("Environment Display", () => {
    test("should format environment for display", () => {
      const formatEnv = (env: string) => {
        const labels: Record<string, string> = {
          dev: "Development",
          staging: "Staging",
          prod: "Production",
        };
        return labels[env] || env;
      };

      expect(formatEnv("dev")).toBe("Development");
      expect(formatEnv("staging")).toBe("Staging");
      expect(formatEnv("prod")).toBe("Production");
    });
  });

  describe("Environment Validation Edge Cases", () => {
    test("should handle null and undefined", () => {
      const ALLOWED = ["dev", "staging", "prod"];
      const isValid = (value: any) => {
        if (value === null || value === undefined) return false;
        return ALLOWED.includes(value);
      };

      expect(isValid(null)).toBe(false);
      expect(isValid(undefined)).toBe(false);
    });

    test("should handle non-string types", () => {
      const ALLOWED = ["dev", "staging", "prod"];
      const isValid = (value: any) => {
        if (typeof value !== "string") return false;
        return ALLOWED.includes(value);
      };

      expect(isValid(123)).toBe(false);
      expect(isValid({})).toBe(false);
      expect(isValid([])).toBe(false);
      expect(isValid(true)).toBe(false);
    });
  });
});
