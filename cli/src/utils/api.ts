// Central wrapper for all server logic
const BASE_URL =
  process.env.SYNKRYPT_SERVER_URL || "https://synkrypt.abhilaksharora.com/api";

import { getSession } from "./config";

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
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const maxRetries = Number(process.env.SYNKRYPT_API_RETRY_COUNT || "2");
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
        } catch {}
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
    options: { limit?: number; offset?: number; prefix?: string; search?: string } = {},
  ) => {
    const params = new URLSearchParams({ env });
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    if (options.prefix) params.set("prefix", options.prefix);
    if (options.search) params.set("search", options.search);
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
    options: { limit?: number; offset?: number; prefix?: string; search?: string } = {},
  ) => {
    const params = new URLSearchParams({ env });
    if (options.limit !== undefined) params.set("limit", String(options.limit));
    if (options.offset !== undefined) params.set("offset", String(options.offset));
    if (options.prefix) params.set("prefix", options.prefix);
    if (options.search) params.set("search", options.search);
    return request("GET", `/projects/${projectId}/secrets/run?${params.toString()}`) as Promise<{
      secrets: Record<string, string>;
      restrictedValues?: string[];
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
};

export async function apiFetch<T = any>(path: string, options: any = {}): Promise<T> {
  let token;
  try {
    token = getSession();
  } catch {
    // some endpoints don't need auth (like login)
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...options.headers,
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  if (!res.ok) {
    const bodyText = await res.text();
    let err = bodyText || `HTTP ${res.status}`;
    try {
      const data = JSON.parse(bodyText);
      if (data.error) err = data.error;
    } catch {}
    throw new Error(err);
  }

  const text = await res.text();
  if (!text) return {} as T;
  return (JSON.parse(text) as T) || {} as T;
}
