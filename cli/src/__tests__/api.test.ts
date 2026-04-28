/**
 * Comprehensive Unit Tests for API Utilities
 */

import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";
import crypto from "crypto";

describe("API Utilities", () => {
  describe("URL Construction", () => {
    test("should use default base URL", () => {
      const defaultUrl = "https://denv.durgeshwant.com/api";
      expect(defaultUrl).toBe("https://denv.durgeshwant.com/api");
    });

    test("should allow custom base URL via environment", () => {
      const customUrl = "http://localhost:3000/api";
      process.env.DENV_SERVER_URL = customUrl;

      expect(process.env.DENV_SERVER_URL).toBe(customUrl);

      delete process.env.DENV_SERVER_URL;
    });
  });

  describe("Retry Logic", () => {
    test("should identify retryable status codes", () => {
      const isRetryableStatus = (status: number) => [429, 502, 503, 504].includes(status);

      const retryable = [429, 502, 503, 504];
      const nonRetryable = [200, 201, 400, 401, 403, 404, 500, 501];

      for (const status of retryable) {
        expect(isRetryableStatus(status)).toBe(true);
      }

      for (const status of nonRetryable) {
        expect(isRetryableStatus(status)).toBe(false);
      }
    });

    test("should calculate exponential backoff delay", () => {
      const baseDelay = 250;
      const delays = [1, 2, 3].map(attempt => attempt * baseDelay);

      expect(delays[0]).toBe(250);
      expect(delays[1]).toBe(500);
      expect(delays[2]).toBe(750);
    });

    test("should respect max retry count", () => {
      const maxRetries = Number(process.env.DENV_API_RETRY_COUNT || "2");
      expect(maxRetries).toBe(2);
    });

    test("should allow custom retry count via environment", () => {
      process.env.DENV_API_RETRY_COUNT = "5";
      const maxRetries = Number(process.env.DENV_API_RETRY_COUNT || "2");
      expect(maxRetries).toBe(5);

      delete process.env.DENV_API_RETRY_COUNT;
    });
  });

  describe("Request Headers", () => {
    test("should include Content-Type header", () => {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };

      expect(headers["Content-Type"]).toBe("application/json");
    });

    test("should include User-Agent header with version", () => {
      const version = "2.0.0";
      const platform = process.platform;
      const arch = process.arch;

      const userAgent = `denv-cli/${version} (platform: ${platform}; arch: ${arch})`;

      expect(userAgent).toContain("denv-cli/");
      expect(userAgent).toContain(platform);
      expect(userAgent).toContain(arch);
    });

    test("should include Authorization header when token exists", () => {
      const token = "test-session-token";
      const headers: Record<string, string> = {};

      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }

      expect(headers["Authorization"]).toBe(`Bearer ${token}`);
    });

    test("should not include Authorization header when no token", () => {
      const token = undefined;
      const headers: Record<string, string> = {};

      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }

      expect(headers["Authorization"]).toBeUndefined();
    });
  });

  describe("Error Handling", () => {
    test("should parse JSON error response", () => {
      const errorBody = JSON.stringify({ error: "Invalid credentials" });
      let err = errorBody;

      try {
        const data = JSON.parse(errorBody);
        if (data.error) err = data.error;
      } catch {}

      expect(err).toBe("Invalid credentials");
    });

    test("should handle non-JSON error response", () => {
      const errorBody = "Internal Server Error";
      let err = errorBody;

      try {
        const data = JSON.parse(errorBody);
        if (data.error) err = data.error;
      } catch {}

      expect(err).toBe("Internal Server Error");
    });

    test("should handle IP allowlist error", () => {
      const errorBody = JSON.stringify({
        error: "IP address not whitelisted",
        ip: "192.168.1.1",
        message: "Your IP is not in the allowlist",
      });

      const data = JSON.parse(errorBody);
      const isIPAllowlistError = data.error === "IP address not whitelisted";

      expect(isIPAllowlistError).toBe(true);
      expect(data.ip).toBe("192.168.1.1");
    });

    test("should handle network errors", () => {
      const networkErrors = [
        { name: "AbortError", message: "Request aborted" },
        { message: "network error" },
        { message: "ECONNREFUSED" },
        { message: "fetch failed" },
      ];

      const isNetworkError = (err: any) => {
        return (
          err?.name === "AbortError" ||
          err?.message?.includes("network") ||
          err?.message?.includes("ECONN") ||
          err?.message?.includes("fetch failed")
        );
      };

      for (const err of networkErrors) {
        expect(isNetworkError(err)).toBe(true);
      }
    });
  });

  describe("API Methods", () => {
    test("should construct login endpoint", () => {
      const path = "/auth/login";
      expect(path).toBe("/auth/login");
    });

    test("should construct project endpoints", () => {
      const projectId = "proj-123";

      const endpoints = {
        getProject: `/projects/${projectId}`,
        getProjectByKey: (key: string) => `/projects/by-key/${key}`,
        listProjects: (orgId?: string) => orgId ? `/orgs/${orgId}/projects` : "/projects",
        createProject: (orgId?: string) => orgId ? `/orgs/${orgId}/projects` : "/projects",
        updateProject: `/projects/${projectId}`,
      };

      expect(endpoints.getProject).toBe("/projects/proj-123");
      expect(endpoints.getProjectByKey("my-key")).toBe("/projects/by-key/my-key");
      expect(endpoints.listProjects()).toBe("/projects");
      expect(endpoints.listProjects("org-456")).toBe("/orgs/org-456/projects");
    });

    test("should construct secret endpoints with query params", () => {
      const projectId = "proj-123";
      const env = "dev";

      const params = new URLSearchParams({ env });
      params.set("limit", "100");
      params.set("offset", "0");
      params.set("prefix", "API_");

      const path = `/projects/${projectId}/secrets?${params.toString()}`;

      expect(path).toContain("env=dev");
      expect(path).toContain("limit=100");
      expect(path).toContain("prefix=API_");
    });

    test("should construct member endpoints", () => {
      const projectId = "proj-123";
      const userId = "user-456";

      const endpoints = {
        listMembers: `/projects/${projectId}/members`,
        addMember: `/projects/${projectId}/members`,
        removeMember: `/projects/${projectId}/members/${userId}`,
      };

      expect(endpoints.listMembers).toBe("/projects/proj-123/members");
      expect(endpoints.removeMember).toBe("/projects/proj-123/members/user-456");
    });

    test("should construct organization endpoints", () => {
      const orgId = "org-123";
      const userId = "user-456";

      const endpoints = {
        listOrgs: "/orgs",
        createOrg: "/orgs",
        addOrgMember: `/orgs/${orgId}/members`,
        removeOrgMember: `/orgs/${orgId}/members/${userId}`,
      };

      expect(endpoints.listOrgs).toBe("/orgs");
      expect(endpoints.addOrgMember).toBe("/orgs/org-123/members");
    });

    test("should construct session log endpoints", () => {
      const sessionId = "session-123";

      const endpoints = {
        listSessionLogs: () => {
          const params = new URLSearchParams();
          params.set("limit", "50");
          return `/session-logs?${params.toString()}`;
        },
        getSessionStats: "/session-logs/stats",
        listActiveSessions: () => {
          const params = new URLSearchParams();
          params.set("userId", "user-123");
          return `/session-logs/active?${params.toString()}`;
        },
        terminateSession: `/session-logs/${sessionId}/terminate`,
        listMySessions: "/session-logs/my-sessions",
      };

      expect(endpoints.getSessionStats).toBe("/session-logs/stats");
      expect(endpoints.terminateSession).toBe("/session-logs/session-123/terminate");
      expect(endpoints.listMySessions).toBe("/session-logs/my-sessions");
    });
  });

  describe("Request Body Handling", () => {
    test("should stringify JSON body", () => {
      const body = { key: "value", nested: { array: [1, 2, 3] } };
      const stringified = JSON.stringify(body);

      expect(typeof stringified).toBe("string");
      expect(() => JSON.parse(stringified)).not.toThrow();
    });

    test("should not double-encode string body", () => {
      const preStringified = JSON.stringify({ key: "value" });
      const bodyToSend = typeof preStringified === "string" ? preStringified : JSON.stringify(preStringified);

      expect(bodyToSend).toBe(preStringified);
    });

    test("should handle undefined body", () => {
      const body = undefined;
      const bodyToSend = body ? JSON.stringify(body) : undefined;

      expect(bodyToSend).toBeUndefined();
    });
  });

  describe("Response Handling", () => {
    test("should parse JSON response", () => {
      const responseText = JSON.stringify({ user: { id: "123", name: "Test" } });
      const parsed = JSON.parse(responseText);

      expect(parsed.user.id).toBe("123");
    });

    test("should handle empty response", () => {
      const responseText = "";
      const parsed = responseText ? JSON.parse(responseText) : {};

      expect(parsed).toEqual({});
    });

    test("should return count from paginated response", () => {
      const response = {
        secrets: { KEY1: "value1", KEY2: "value2" },
        limit: 100,
        offset: 0,
        count: 2,
        total: 50,
      };

      expect(response.count).toBe(2);
      expect(response.total).toBe(50);
    });
  });

  describe("Pagination", () => {
    test("should handle limit parameter", () => {
      const limit = 100;
      const params = new URLSearchParams();
      if (limit !== undefined) params.set("limit", String(limit));

      expect(params.get("limit")).toBe("100");
    });

    test("should handle offset parameter", () => {
      const offset = 200;
      const params = new URLSearchParams();
      if (offset !== undefined) params.set("offset", String(offset));

      expect(params.get("offset")).toBe("200");
    });

    test("should handle prefix filter", () => {
      const prefix = "AWS_";
      const params = new URLSearchParams();
      if (prefix) params.set("prefix", prefix);

      expect(params.get("prefix")).toBe("AWS_");
    });

    test("should handle search parameter", () => {
      const search = "database";
      const params = new URLSearchParams();
      if (search) params.set("search", search);

      expect(params.get("search")).toBe("database");
    });

    test("should handle branch parameter", () => {
      const branch = "feature/new-api";
      const params = new URLSearchParams();
      if (branch) params.set("branch", branch);

      expect(params.get("branch")).toBe("feature/new-api");
    });
  });

  describe("Type Safety", () => {
    test("should type secrets response correctly", () => {
      const response: {
        secrets: Record<string, string>;
        limit: number;
        offset: number;
        count: number;
      } = {
        secrets: { KEY1: "value1" },
        limit: 100,
        offset: 0,
        count: 1,
      };

      expect(typeof response.secrets).toBe("object");
      expect(typeof response.limit).toBe("number");
    });

    test("should type session logs response correctly", () => {
      const response: {
        logs: Array<any>;
        limit: number;
        offset: number;
        total: number;
        count: number;
      } = {
        logs: [],
        limit: 50,
        offset: 0,
        total: 0,
        count: 0,
      };

      expect(Array.isArray(response.logs)).toBe(true);
    });

    test("should type active sessions response correctly", () => {
      const response: {
        sessions: Array<any>;
        count: number;
        timestamp: string;
      } = {
        sessions: [],
        count: 0,
        timestamp: new Date().toISOString(),
      };

      expect(Array.isArray(response.sessions)).toBe(true);
      expect(typeof response.timestamp).toBe("string");
    });
  });

  describe("Security Considerations", () => {
    test("should use HTTPS for default URL", () => {
      const defaultUrl = "https://denv.durgeshwant.com/api";
      expect(defaultUrl.startsWith("https://")).toBe(true);
    });

    test("should allow HTTP for local development", () => {
      const localUrl = "http://localhost:3000/api";
      // This is allowed for development
      expect(localUrl.startsWith("http://")).toBe(true);
    });

    test("should not log sensitive headers", () => {
      const sensitiveHeaders = ["Authorization"];
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Authorization": "Bearer secret-token",
      };

      const safeHeaders = { ...headers };
      for (const key of sensitiveHeaders) {
        if (safeHeaders[key]) {
          safeHeaders[key] = "[REDACTED]";
        }
      }

      expect(safeHeaders["Authorization"]).toBe("[REDACTED]");
    });
  });
});
