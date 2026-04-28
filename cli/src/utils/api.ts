// Central wrapper for all server logic
const BASE_URL =
  process.env.DENV_SERVER_URL || "https://denv.durgeshwant.com/api";

import { getSession } from "./config";
import { version } from "../../package.json";

async function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number) {
  return [429, 502, 503, 504].includes(status);
}

export async function request(method: string, path: string, body?: any) {
  let token;
  try {
    token = getSession();
  } catch {
    // some endpoints don't need auth (like login)
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": `denv-cli/${version} (platform: ${process.platform}; arch: ${process.arch})`,
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const maxRetries = Number(process.env.DENV_API_RETRY_COUNT || "2");
  let attempt = 0;
  let lastError: any;

  while (attempt <= maxRetries) {
    attempt += 1;
    try {
      const res = await fetch(`${BASE_URL}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });

      if (!res.ok) {
        const bodyText = await res.text();
        let err = bodyText || `HTTP ${res.status}`;
        try {
          const data = JSON.parse(bodyText);
          if (data.error) err = data.error;
          // Handle IP allowlist errors specifically
          if (res.status === 403 && data.error === 'IP address not whitelisted') {
            const ipError = new Error(data.error) as any;
            ipError.isIPAllowlistError = true;
            ipError.ip = data.ip;
            ipError.message = data.message;
            throw ipError;
          }
        } catch (e) {
          if ((e as any)?.isIPAllowlistError) {
            throw e;
          }
        }
        if (attempt <= maxRetries && isRetryableStatus(res.status)) {
          await delay(attempt * 250);
          continue;
        }
        throw new Error(err);
      }

      return res.json();
    } catch (err: any) {
      lastError = err;
      if (attempt > maxRetries) {
        break;
      }
      if (err?.name === "AbortError" || err?.message?.includes("network") || err?.message?.includes("ECONN")) {
        await delay(attempt * 250);
        continue;
      }
      throw err;
    }
  }

  throw new Error(lastError?.message || "Network request failed.");
}

export const api = {
  login: (body: any) => request("POST", "/auth/login", body),
  getProjectByKey: (key: string) => request("GET", `/projects/by-key/${key}`),
  getProject: (id: string) => request("GET", `/projects/${id}`),
  listProjects: (orgId?: string) =>
    request("GET", orgId ? `/orgs/${orgId}/projects` : "/projects"),
  createProject: (body: any, orgId?: string) =>
    request("POST", orgId ? `/orgs/${orgId}/projects` : "/projects", body),
  updateProject: (projectId: string, body: any) =>
    request("PUT", `/projects/${projectId}`, body),
  listSecrets: (
    projectId: string,
    env: string,
    options: { limit?: number; offset?: number; prefix?: string; search?: string } = {},
  ) => {
    const params = new URLSearchParams({ env });
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    if (options.prefix) params.set("prefix", options.prefix);
    if (options.search) params.set("search", options.search);
    return request("GET", `/projects/${projectId}/secrets?${params.toString()}`) as Promise<{
      secrets: Record<string, string>;
      limit: number;
      offset: number;
      count: number;
    }>;
  },
  pullSecrets: (
    projectId: string,
    env: string,
    options: { limit?: number; offset?: number; prefix?: string; search?: string; branch?: string } = {},
  ) => {
    const params = new URLSearchParams({ env });
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    if (options.prefix) params.set("prefix", options.prefix);
    if (options.search) params.set("search", options.search);
    if (options.branch) params.set("branch", options.branch);
    return request("GET", `/projects/${projectId}/secrets/pull?${params.toString()}`) as Promise<{
      secrets: Record<string, string>;
      limit: number;
      offset: number;
      count: number;
    }>;
  },
  runSecrets: (
    projectId: string,
    env: string,
    options: { limit?: number; offset?: number; prefix?: string; search?: string; branch?: string } = {},
  ) => {
    const params = new URLSearchParams({ env });
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    if (options.prefix) params.set("prefix", options.prefix);
    if (options.search) params.set("search", options.search);
    if (options.branch) params.set("branch", options.branch);
    return request("GET", `/projects/${projectId}/secrets/run?${params.toString()}`) as Promise<{
      secrets: Record<string, string>;
      limit: number;
      offset: number;
      count: number;
    }>;
  },
  bulkUpsertSecrets: (projectId: string, body: any) =>
    request("POST", `/projects/${projectId}/secrets/bulk`, body),
  getMe: () => request("GET", "/auth/me"),
  listOrgs: () => request("GET", "/orgs"),
  createOrg: (body: any) => request("POST", "/orgs", body),
  // Expose the generic request for one-off calls (e.g. logout) without extra imports
  request: (method: string, path: string, body?: any) => request(method, path, body),
  logout: () => request("POST", "/auth/logout"),

  // Session Logs & Active Session Management (Admin only)
  listSessionLogs: (options: { userId?: string; action?: string; search?: string; limit?: number; offset?: number } = {}) => {
    const params = new URLSearchParams();
    if (options.userId) params.set('userId', options.userId);
    if (options.action) params.set('action', options.action);
    if (options.search) params.set('search', options.search);
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.offset !== undefined) params.set('offset', String(options.offset));
    return request("GET", `/session-logs?${params.toString()}`) as Promise<{
      logs: Array<any>;
      limit: number;
      offset: number;
      total: number;
      count: number;
    }>;
  },
  getSessionStats: () => request("GET", "/session-logs/stats") as Promise<{ stats: any }>,
  listActiveSessions: (options: { userId?: string; orgId?: string } = {}) => {
    const params = new URLSearchParams();
    if (options.userId) params.set('userId', options.userId);
    if (options.orgId) params.set('orgId', options.orgId);
    return request("GET", `/session-logs/active?${params.toString()}`) as Promise<{
      sessions: Array<any>;
      count: number;
      timestamp: string;
    }>;
  },
  terminateSession: (sessionId: string) => 
    request("POST", `/session-logs/${sessionId}/terminate`) as Promise<{ success: boolean; message: string }>,
  listMySessions: () => request("GET", "/session-logs/my-sessions") as Promise<{
    sessions: Array<any>;
    count: number;
  }>,
};

export async function apiFetch<T = any>(path: string, options: any = {}): Promise<T> {
  const method = options.method || 'GET';

  // Normalize body: accept pre-stringified JSON or raw objects — never double-encode.
  let bodyToSend: string | undefined;
  if (options.body !== undefined) {
    bodyToSend = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }

  // Delegate to request() which has retry logic for 429/502/503/504 and
  // exponential backoff (CRIT-NEW-01 fix). Pass the already-serialized body
  // as a pre-parsed value by re-parsing it so request() can re-serialize;
  // OR bypass: call the underlying fetch path with retry directly.
  // For simplicity and correctness, share the retry loop from request():
  let token: string | undefined;
  try {
    token = getSession();
  } catch {
    // some endpoints don't need auth (e.g. login)
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': `denv-cli/${version} (platform: ${process.platform}; arch: ${process.arch})`,
    ...(options.headers || {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const maxRetries = Number(process.env.DENV_API_RETRY_COUNT || '2');
  let attempt = 0;
  let lastError: any;

  while (attempt <= maxRetries) {
    attempt += 1;
    try {
      const res = await fetch(`${BASE_URL}${path}`, {
        method,
        headers,
        body: bodyToSend,
      });

      if (!res.ok) {
        const bodyText = await res.text();
        let err = bodyText || `HTTP ${res.status}`;
        try {
          const data = JSON.parse(bodyText);
          if (data.error) err = data.error;
        } catch {}
        if (attempt <= maxRetries && [429, 502, 503, 504].includes(res.status)) {
          await new Promise((r) => setTimeout(r, attempt * 250));
          continue;
        }
        throw new Error(err);
      }

      const text = await res.text();
      if (!text) return {} as T;
      return (JSON.parse(text) as T) || ({} as T);
    } catch (err: any) {
      lastError = err;
      if (attempt > maxRetries) break;
      // Retry on network-level errors
      if (
        err?.name === 'AbortError' ||
        err?.message?.includes('network') ||
        err?.message?.includes('ECONN') ||
        err?.message?.includes('fetch failed')
      ) {
        await new Promise((r) => setTimeout(r, attempt * 250));
        continue;
      }
      throw err;
    }
  }

  throw new Error(lastError?.message || 'Network request failed.');
}
